import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendPushToUser } from "@/lib/push";
import { daysBetween, md, reportSummary, type ReportLike } from "@/lib/tasks";

/**
 * 交辦事項的提醒（0047），掛在每分鐘的 reminders 排程裡。原則：排好了就不吵。
 *   09:00 被交辦的人：期限型還沒排、剩 2 天／今天截止 →「還沒排進行事曆」
 *         被交辦的人：排在今天的 →「今天要做」；排的日子過了還沒按完成 →「做完了嗎？」（一次）
 *         老闆：期限過了還沒完成 →「逾期」（每件一次）
 *   21:00 被交辦的人：每天要做的今天還沒回報
 *   21:30 老闆：今天的每日回報合併一則（還沒回報的也列）
 * 同一人同一時段多件合併成一則。0047 未套用 → 查詢失敗，略過。
 * spec：docs/specs/交辦事項-跟催與總表.md
 */

const MORNING = ["09:00", "12:00"] as const;
const EVENING = ["21:00", "23:00"] as const;
const DIGEST = ["21:30", "23:30"] as const;

interface TaskRow {
  id: string;
  owner_id: string;
  contact_id: string;
  assignee_id: string;
  kind: "daily" | "deadline" | "purchase";
  title: string;
  student_names: string[];
  start_date: string;
  end_date: string;
  status: "todo" | "scheduled" | "done" | "blocked";
  scheduled_at: string | null;
  stop_reminding: boolean;
  last_reminded_on: string | null;
  day_reminded_on: string | null;
  ask_done_sent_at: string | null;
  overdue_pushed_at: string | null;
}

function taipeiWall(iso: string): string {
  return new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Taipei" }).slice(0, 16);
}

function label(t: TaskRow): string {
  return `${t.title}${t.student_names.length ? `（${t.student_names.join("、")}）` : ""}`;
}

function group<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return m;
}

/** 老師帳號進 /teach，其他（員工帳號）進 /my-tasks */
async function urlsFor(sb: SupabaseClient, rows: TaskRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.contact_id))];
  const { data } = ids.length
    ? await sb.from("contacts").select("id, teacher_user_id").in("id", ids)
    : { data: [] as { id: string; teacher_user_id: string | null }[] };
  const teacherOf = new Map((data ?? []).map((c) => [c.id as string, c.teacher_user_id as string | null]));
  return new Map(
    rows.map((r) => [r.assignee_id, teacherOf.get(r.contact_id) === r.assignee_id ? "/teach?tab=tasks" : "/my-tasks"]),
  );
}

async function push(sb: SupabaseClient, uid: string, title: string, body: string, tag: string, url: string): Promise<number> {
  try {
    return await sendPushToUser(sb, uid, { title, body, tag, url });
  } catch (err) {
    console.error("[task push]", err);
    return 0;
  }
}

export async function pushTaskReminders(
  sb: SupabaseClient,
  now: Date,
  t: { date: string; hm: string },
): Promise<number> {
  const inMorning = t.hm >= MORNING[0] && t.hm <= MORNING[1];
  const inEvening = t.hm >= EVENING[0] && t.hm <= EVENING[1];
  const inDigest = t.hm >= DIGEST[0] && t.hm <= DIGEST[1];
  if (!inMorning && !inEvening && !inDigest) return 0;

  const { data, error } = await sb
    .from("tasks")
    .select(
      "id, owner_id, contact_id, assignee_id, kind, title, student_names, start_date, end_date, status, scheduled_at, stop_reminding, last_reminded_on, day_reminded_on, ask_done_sent_at, overdue_pushed_at",
    )
    .is("closed_at", null)
    .neq("status", "done")
    .limit(1000);
  if (error || !data?.length) return 0;
  const tasks = data as TaskRow[];
  const live = tasks.filter((x) => !x.stop_reminding);
  const urls = await urlsFor(sb, live);
  const nowIso = now.toISOString();
  let n = 0;

  if (inMorning) {
    // 1) 還沒排：剩 2 天、今天截止
    const notScheduled = live.filter(
      (x) =>
        x.kind !== "daily" &&
        x.status === "todo" &&
        x.last_reminded_on !== t.date &&
        [0, 2].includes(daysBetween(t.date, x.end_date)),
    );
    for (const [uid, list] of group(notScheduled, (x) => x.assignee_id)) {
      const body = list
        .map((x) => `${label(x)} ${daysBetween(t.date, x.end_date) === 0 ? "今天截止" : `剩 ${daysBetween(t.date, x.end_date)} 天`}`)
        .join("；");
      n += await push(sb, uid, `還沒排進行事曆的交辦 ${list.length} 件`, body, `task-unscheduled-${t.date}`, urls.get(uid) ?? "/my-tasks");
    }
    if (notScheduled.length) {
      await sb.from("tasks").update({ last_reminded_on: t.date }).in("id", notScheduled.map((x) => x.id));
    }

    // 2) 排在今天的 → 今天要做
    const todays = live.filter(
      (x) => x.status === "scheduled" && x.scheduled_at && taipeiWall(x.scheduled_at).slice(0, 10) === t.date && x.day_reminded_on !== t.date,
    );
    for (const [uid, list] of group(todays, (x) => x.assignee_id)) {
      const body = list.map((x) => `${taipeiWall(x.scheduled_at!).slice(11, 16)} ${label(x)}`).join("；");
      n += await push(sb, uid, "今天要做的交辦", body, `task-today-${t.date}`, urls.get(uid) ?? "/my-tasks");
    }
    if (todays.length) await sb.from("tasks").update({ day_reminded_on: t.date }).in("id", todays.map((x) => x.id));

    // 3) 排的日子過了還沒按完成 → 做完了嗎？（一次）
    const ask = live.filter(
      (x) => x.status === "scheduled" && x.scheduled_at && taipeiWall(x.scheduled_at).slice(0, 10) < t.date && !x.ask_done_sent_at,
    );
    for (const [uid, list] of group(ask, (x) => x.assignee_id)) {
      n += await push(
        sb,
        uid,
        "交辦做完了嗎？",
        `${list.map(label).join("；")}——做完了請按「做完了」，還沒的話改排時間`,
        `task-ask-${t.date}`,
        urls.get(uid) ?? "/my-tasks",
      );
    }
    if (ask.length) await sb.from("tasks").update({ ask_done_sent_at: nowIso }).in("id", ask.map((x) => x.id));

    // 4) 逾期 → 推給老闆（不一直推對方），每件一次
    const overdue = live.filter((x) => x.kind !== "daily" && x.end_date < t.date && !x.overdue_pushed_at);
    if (overdue.length) {
      const { data: cts } = await sb.from("contacts").select("id, name").in("id", [...new Set(overdue.map((x) => x.contact_id))]);
      const nameOf = new Map((cts ?? []).map((c) => [c.id as string, c.name as string]));
      for (const [uid, list] of group(overdue, (x) => x.owner_id)) {
        const body = list.map((x) => `${nameOf.get(x.contact_id) ?? ""}：${label(x)}（${md(x.end_date)} 截止）`).join("；");
        n += await push(sb, uid, `交辦逾期 ${list.length} 件`, body, `task-overdue-${t.date}`, "/tasks");
      }
      await sb.from("tasks").update({ overdue_pushed_at: nowIso }).in("id", overdue.map((x) => x.id));
    }
  }

  const dailyToday = tasks.filter((x) => x.kind === "daily" && x.start_date <= t.date && t.date <= x.end_date);
  if (!dailyToday.length) return n;
  const { data: reps } = await sb
    .from("task_reports")
    .select("id, task_id, report_date, did, skip_reason, total_q, correct_q, independent_q, hinted_q, shown_q, comment, photos, digest_pushed_at")
    .in("task_id", dailyToday.map((x) => x.id))
    .eq("report_date", t.date);
  const reports = (reps ?? []) as (ReportLike & { id: string; task_id: string; digest_pushed_at: string | null })[];
  const reported = new Set(reports.map((r) => r.task_id));

  // 5) 21:00 今天還沒回報 → 推被交辦的人
  if (inEvening) {
    const missing = dailyToday.filter((x) => !x.stop_reminding && !reported.has(x.id) && x.last_reminded_on !== t.date);
    for (const [uid, list] of group(missing, (x) => x.assignee_id)) {
      n += await push(sb, uid, "今天的交辦還沒回報", list.map(label).join("；"), `task-missing-${t.date}`, urls.get(uid) ?? "/my-tasks");
    }
    if (missing.length) await sb.from("tasks").update({ last_reminded_on: t.date }).in("id", missing.map((x) => x.id));
  }

  // 6) 21:30 今天的回報合併一則推老闆（之後才送的回報，下一分鐘補推）
  if (inDigest) {
    const fresh = reports.filter((r) => !r.digest_pushed_at);
    if (fresh.length) {
      const taskOf = new Map(dailyToday.map((x) => [x.id, x]));
      for (const [uid, list] of group(fresh, (r) => taskOf.get(r.task_id)!.owner_id)) {
        const missingFor = dailyToday.filter((x) => x.owner_id === uid && !reported.has(x.id));
        const body = [
          ...list.map((r) => `${label(taskOf.get(r.task_id)!)}：${reportSummary(r)}`),
          ...(missingFor.length ? [`還沒回報：${missingFor.map(label).join("、")}`] : []),
        ].join("；");
        n += await push(sb, uid, "今天的交辦回報", body, `task-digest-${t.date}`, "/tasks");
      }
      await sb.from("task_reports").update({ digest_pushed_at: nowIso }).in("id", fresh.map((r) => r.id));
    }
  }
  return n;
}
