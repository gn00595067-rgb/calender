"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPushToUser } from "@/lib/push";
import { taipeiTodayStr, taipeiWallToUtcISO } from "@/lib/date";
import { DEFAULT_REMINDER_MINUTES } from "@/lib/constants";
import {
  KIND_META,
  MAX_TASK_PHOTOS,
  UNDO_DONE_MS,
  mdw,
  type TaskKind,
} from "@/lib/tasks";
import { fail, getAuthed, type ActionResult } from "./helpers";

/**
 * 交辦事項（0047）。
 * - 老闆：新增／修改／刪除／結案，走一般 client（RLS 只讓擁有者寫）。
 * - 被交辦的人：回報、完成、卡住、排進行事曆，先用一般 client 讀到這件（RLS：看得到＝本人或老闆），
 *   確認 assignee_id 是自己，再用管理金鑰寫——對方改不到事項、期限、預算。
 * spec：docs/specs/交辦事項-跟催與總表.md
 */

const uuid = z.uuid();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hm = z.string().regex(/^\d{2}:\d{2}$/);
const photoPath = z.string().regex(/^t\/[0-9a-f-]{36}\/[\w.-]{1,80}$/);

type Admin = ReturnType<typeof createAdminClient>;

/** 推給被交辦的人：老師帳號（/teach）和員工帳號（/my-tasks）入口不同 */
async function assigneeUrl(admin: Admin, contactId: string, assigneeId: string): Promise<string> {
  const { data } = await admin.from("contacts").select("teacher_user_id").eq("id", contactId).maybeSingle();
  return (data as { teacher_user_id?: string | null } | null)?.teacher_user_id === assigneeId
    ? "/teach?tab=tasks"
    : "/my-tasks";
}

async function displayName(admin: Admin, userId: string): Promise<string> {
  const { data } = await admin.from("profiles").select("display_name").eq("id", userId).maybeSingle();
  return data?.display_name || "";
}

async function pushSafe(admin: Admin, userId: string, payload: Parameters<typeof sendPushToUser>[2]) {
  try {
    await sendPushToUser(admin, userId, payload);
  } catch (e) {
    console.error("[task push]", e);
  }
}

// ---------------- 老闆 ----------------

const taskSchema = z
  .object({
    id: uuid.optional(),
    kind: z.enum(["daily", "deadline", "purchase"]),
    contactId: uuid,
    studentIds: z.array(uuid).max(10),
    calendarId: uuid.nullable(),
    title: z.string().trim().min(1, { error: "請填事項" }).max(200),
    detail: z.string().trim().max(2000),
    startDate: ymd,
    endDate: ymd,
    reportTemplate: z.enum(["practice", "check"]),
    budget: z.number().int().min(0).max(100_000_000).nullable(),
  })
  .refine((d) => d.endDate >= d.startDate, { error: "結束日不能早於開始日" });

export type TaskInput = z.infer<typeof taskSchema>;

export async function saveTaskAction(input: TaskInput): Promise<ActionResult<{ id: string }>> {
  const parsed = taskSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "資料有誤" };
  const d = parsed.data;
  try {
    const { supabase, user } = await getAuthed();
    // 交給誰：自己的人物、而且有連登入帳號（老師帳號或員工帳號）
    const { data: c } = await supabase
      .from("contacts")
      .select("id, name, owner_id, teacher_user_id, staff_user_id")
      .eq("id", d.contactId)
      .maybeSingle();
    const ct = c as { name: string; owner_id: string; teacher_user_id?: string | null; staff_user_id?: string | null } | null;
    if (!ct || ct.owner_id !== user.id) return { ok: false, error: "找不到這位人物" };
    const assignee = ct.teacher_user_id || ct.staff_user_id;
    if (!assignee) return { ok: false, error: `${ct.name} 還沒有登入帳號，請先在人物管理建立帳號` };

    const { data: kids } = d.studentIds.length
      ? await supabase.from("contacts").select("id, name").in("id", d.studentIds).eq("owner_id", user.id)
      : { data: [] as { id: string; name: string }[] };
    const kidIds = d.studentIds.filter((id) => kids?.some((k) => k.id === id));

    const isDaily = d.kind === "daily";
    const row = {
      contact_id: d.contactId,
      assignee_id: assignee,
      student_contact_ids: kidIds,
      student_names: kidIds.map((id) => kids!.find((k) => k.id === id)!.name),
      calendar_id: isDaily ? null : d.calendarId,
      title: d.title,
      detail: d.detail,
      // 期限型只有截止日：開始日＝交辦當天（修改時保留原本的）
      start_date: isDaily ? d.startDate : d.id ? d.startDate : taipeiTodayStr(),
      end_date: d.endDate,
      report_template: isDaily ? d.reportTemplate : ("check" as const),
      budget: d.kind === "purchase" ? d.budget : null,
    };
    if (!isDaily && row.start_date > row.end_date) row.start_date = row.end_date;

    if (d.id) {
      const { error } = await supabase
        .from("tasks")
        .update({ ...row, updated_at: new Date().toISOString() })
        .eq("id", d.id);
      if (error) return fail(error.message);
      revalidatePath("/tasks");
      return { ok: true, data: { id: d.id } };
    }

    const { data: t, error } = await supabase
      .from("tasks")
      .insert({ ...row, owner_id: user.id, kind: d.kind })
      .select("id")
      .single();
    if (error || !t) return fail(error?.message ?? "存不進去");

    const admin = createAdminClient();
    const boss = (await displayName(admin, user.id)) || "老闆";
    const when = isDaily ? `${mdw(row.start_date)}～${mdw(row.end_date)} 每天` : `${mdw(row.end_date)} 前`;
    await pushSafe(admin, assignee, {
      title: `${boss}交辦：${d.title}`,
      body: `${KIND_META[d.kind as TaskKind].emoji} ${when}${isDaily ? "回報" : "完成，請先排進行事曆"}`,
      tag: `task-${t.id}`,
      url: await assigneeUrl(admin, d.contactId, assignee),
    });
    revalidatePath("/tasks");
    return { ok: true, data: { id: t.id } };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "存不進去");
  }
}

export async function deleteTaskAction(id: string): Promise<ActionResult> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "資料有誤" };
  try {
    const { supabase, user } = await getAuthed();
    const { data: t } = await supabase.from("tasks").select("id, owner_id, photos").eq("id", id).maybeSingle();
    if (!t || t.owner_id !== user.id) return { ok: false, error: "找不到這件交辦" };
    const { data: reps } = await supabase.from("task_reports").select("photos").eq("task_id", id);
    const { error } = await supabase.from("tasks").delete().eq("id", id);
    if (error) return fail(error.message);
    const files = [...(t.photos ?? []), ...(reps ?? []).flatMap((r) => r.photos ?? [])];
    if (files.length) await createAdminClient().storage.from("tutor-files").remove(files);
    revalidatePath("/tasks");
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "刪不掉");
  }
}

/** 老闆的操作：結案／重新打開／退回重做／不用再提醒／恢復提醒／看過了 */
export async function ownerTaskAction(
  id: string,
  op: "close" | "reopen" | "redo" | "stop" | "resume" | "seen",
  note?: string,
): Promise<ActionResult> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "資料有誤" };
  try {
    const { supabase, user } = await getAuthed();
    const { data: t } = await supabase
      .from("tasks")
      .select("id, owner_id, contact_id, assignee_id, title, scheduled_event_id")
      .eq("id", id)
      .maybeSingle();
    if (!t || t.owner_id !== user.id) return { ok: false, error: "找不到這件交辦" };
    const now = new Date().toISOString();
    const patch =
      op === "close"
        ? { closed_at: now, owner_seen_at: now }
        : op === "reopen"
          ? { closed_at: null }
          : op === "stop"
            ? { stop_reminding: true }
            : op === "resume"
              ? { stop_reminding: false }
              : op === "seen"
                ? { owner_seen_at: now }
                : {
                    status: (t.scheduled_event_id ? "scheduled" : "todo") as "scheduled" | "todo",
                    done_at: null,
                    done_by: null,
                    closed_at: null,
                    ask_done_sent_at: null,
                    overdue_pushed_at: null,
                    owner_seen_at: now,
                    reply: note?.trim() ? `退回：${note.trim().slice(0, 900)}` : "",
                  };
    const { error } = await supabase.from("tasks").update({ ...patch, updated_at: now }).eq("id", id);
    if (error) return fail(error.message);
    if (op === "seen") {
      await supabase.from("task_reports").update({ owner_seen_at: now }).eq("task_id", id).is("owner_seen_at", null);
    }
    if (op === "redo") {
      const admin = createAdminClient();
      await pushSafe(admin, t.assignee_id, {
        title: `交辦退回重做：${t.title}`,
        body: note?.trim() || "請再處理一次",
        tag: `task-${id}`,
        url: await assigneeUrl(admin, t.contact_id, t.assignee_id),
      });
    }
    revalidatePath("/tasks");
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失敗");
  }
}

// ---------------- 被交辦的人 ----------------

/** 讀到自己被交辦的這一件（RLS 先擋一次，這裡再確認是本人） */
async function myTask(id: string) {
  const { supabase, user } = await getAuthed();
  const { data: t } = await supabase.from("tasks").select("*").eq("id", id).maybeSingle();
  if (!t || t.assignee_id !== user.id) return null;
  return { t, user };
}

const reportSchema = z.object({
  taskId: uuid,
  date: ymd,
  did: z.boolean(),
  skipReason: z.string().trim().max(200),
  totalQ: z.number().int().min(0).max(200).nullable(),
  correctQ: z.number().int().min(0).max(200).nullable(),
  independentQ: z.number().int().min(0).max(200).nullable(),
  hintedQ: z.number().int().min(0).max(200).nullable(),
  shownQ: z.number().int().min(0).max(200).nullable(),
  comment: z.string().trim().max(1000),
  photos: z.array(photoPath).max(MAX_TASK_PHOTOS, { error: `照片最多 ${MAX_TASK_PHOTOS} 張` }),
});
export type ReportInput = z.infer<typeof reportSchema>;

/** 每天要做的交辦：回報某一天（同一天再送＝修改） */
export async function reportTaskAction(input: ReportInput): Promise<ActionResult> {
  const parsed = reportSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "資料有誤" };
  const d = parsed.data;
  try {
    const mine = await myTask(d.taskId);
    if (!mine) return { ok: false, error: "找不到這件交辦" };
    const { t, user } = mine;
    if (t.kind !== "daily") return { ok: false, error: "這件不是每天回報的交辦" };
    if (t.closed_at) return { ok: false, error: "這件已經結案" };
    if (d.date < t.start_date || d.date > t.end_date) return { ok: false, error: "日期不在交辦期間內" };
    if (d.date > taipeiTodayStr()) return { ok: false, error: "不能回報還沒到的日子" };
    if (!d.did && !d.skipReason) return { ok: false, error: "沒做的話請選原因" };
    const practice = d.did && t.report_template === "practice";
    if (practice) {
      if (d.totalQ == null) return { ok: false, error: "請填共幾題" };
      const ways = (d.independentQ ?? 0) + (d.hintedQ ?? 0) + (d.shownQ ?? 0);
      if ((d.correctQ ?? 0) > d.totalQ || ways > d.totalQ) return { ok: false, error: "答對的題數超過總題數" };
    }
    const admin = createAdminClient();
    const now = new Date().toISOString();
    const row = {
      did: d.did,
      skip_reason: d.did ? "" : d.skipReason,
      total_q: practice ? d.totalQ : null,
      correct_q: practice
        ? ((d.independentQ ?? 0) + (d.hintedQ ?? 0) + (d.shownQ ?? 0) || d.correctQ) ?? 0
        : null,
      independent_q: practice ? d.independentQ : null,
      hinted_q: practice ? d.hintedQ : null,
      shown_q: practice ? d.shownQ : null,
      comment: d.comment,
      photos: d.photos.filter((p) => p.startsWith(`t/${t.id}/`)),
      // 改了就算新的回報：老闆要再看一次、晚上再合併推
      owner_seen_at: null,
      digest_pushed_at: null,
      updated_at: now,
    };
    const { data: old } = await admin
      .from("task_reports")
      .select("id, photos")
      .eq("task_id", t.id)
      .eq("report_date", d.date)
      .maybeSingle();
    const { error } = old
      ? await admin.from("task_reports").update(row).eq("id", old.id)
      : await admin.from("task_reports").insert({ ...row, task_id: t.id, report_date: d.date, author_id: user.id });
    if (error) return fail(error.message);
    // 修改時拿掉的照片，存檔成功後才刪檔
    const removed = (old?.photos ?? []).filter((p) => !row.photos.includes(p));
    if (removed.length) await admin.storage.from("tutor-files").remove(removed);
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "存不進去");
  }
}

const statusSchema = z.object({
  taskId: uuid,
  status: z.enum(["done", "blocked", "undo"]),
  reply: z.string().trim().max(1000),
  blockedReason: z.string().trim().max(500),
  actualCost: z.number().int().min(0).max(100_000_000).nullable(),
  photos: z.array(photoPath).max(MAX_TASK_PHOTOS, { error: `照片最多 ${MAX_TASK_PHOTOS} 張` }),
});
export type StatusInput = z.infer<typeof statusSchema>;

/** 完成／卡住／復原；完成、卡住會推播給老闆 */
export async function setTaskStatusAction(input: StatusInput): Promise<ActionResult> {
  const parsed = statusSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "資料有誤" };
  const d = parsed.data;
  try {
    const mine = await myTask(d.taskId);
    if (!mine) return { ok: false, error: "找不到這件交辦" };
    const { t, user } = mine;
    if (t.closed_at) return { ok: false, error: "這件已經結案" };
    if (d.status === "blocked" && !d.blockedReason) return { ok: false, error: "請寫卡在哪裡" };
    const admin = createAdminClient();
    const now = new Date().toISOString();

    if (d.status === "undo") {
      if (t.status !== "done") return { ok: true, data: undefined };
      if (t.done_at && Date.now() - Date.parse(t.done_at) > UNDO_DONE_MS) {
        return { ok: false, error: "完成超過 24 小時，不能復原；請跟老闆說一聲" };
      }
      const { error } = await admin
        .from("tasks")
        .update({
          status: t.scheduled_event_id ? "scheduled" : "todo",
          done_at: null,
          done_by: null,
          status_changed_at: now,
          owner_seen_at: null,
          updated_at: now,
        })
        .eq("id", t.id);
      return error ? fail(error.message) : { ok: true, data: undefined };
    }

    const photos = d.photos.filter((p) => p.startsWith(`t/${t.id}/`));
    const { error } = await admin
      .from("tasks")
      .update({
        status: d.status,
        reply: d.reply,
        blocked_reason: d.status === "blocked" ? d.blockedReason : "",
        actual_cost: t.kind === "purchase" ? d.actualCost : null,
        photos,
        done_at: d.status === "done" ? now : null,
        done_by: d.status === "done" ? user.id : null,
        status_changed_at: now,
        owner_seen_at: null,
        updated_at: now,
      })
      .eq("id", t.id);
    if (error) return fail(error.message);
    const removed = (t.photos ?? []).filter((p) => !photos.includes(p));
    if (removed.length) await admin.storage.from("tutor-files").remove(removed);

    const who = (await displayName(admin, user.id)) || "對方";
    await pushSafe(admin, t.owner_id, {
      title: d.status === "done" ? `${who} 完成了：${t.title}` : `${who} 卡住了：${t.title}`,
      body:
        d.status === "done"
          ? [d.reply, t.kind === "purchase" && d.actualCost != null ? `花費 ${d.actualCost.toLocaleString()} 元` : ""]
              .filter(Boolean)
              .join("・") || "點開看回覆"
          : d.blockedReason,
      tag: `task-${t.id}`,
      url: `/tasks?open=${t.id}`,
    });
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "存不進去");
  }
}

const scheduleSchema = z
  .object({ taskId: uuid, date: ymd, start: hm, end: hm })
  .refine((d) => d.end > d.start, { error: "結束時間要晚於開始時間" });

/**
 * 期限型：排進行事曆。在老闆指定的分類建一筆行程（主角＝交辦的小孩），連回交辦；
 * 已經排過就改那一筆的時間。排好之後只剩行程本身的提醒，不再推「還沒排」。
 */
export async function scheduleTaskAction(input: z.infer<typeof scheduleSchema>): Promise<ActionResult> {
  const parsed = scheduleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "資料有誤" };
  const d = parsed.data;
  try {
    const mine = await myTask(d.taskId);
    if (!mine) return { ok: false, error: "找不到這件交辦" };
    const { t, user } = mine;
    if (t.kind === "daily") return { ok: false, error: "每天要做的交辦不用排" };
    if (t.closed_at || t.status === "done") return { ok: false, error: "這件已經完成" };
    if (!t.calendar_id) return { ok: false, error: "老闆沒有指定要排在哪個行事曆，請直接回覆預計哪天做" };
    if (d.date > t.end_date) return { ok: false, error: `要排在截止日 ${mdw(t.end_date)} 之前` };
    if (d.date < taipeiTodayStr()) return { ok: false, error: "不能排在過去的日子" };

    const admin = createAdminClient();
    const startsAt = taipeiWallToUtcISO(`${d.date}T${d.start}`);
    const endsAt = taipeiWallToUtcISO(`${d.date}T${d.end}`);
    const now = new Date().toISOString();
    let eventId = t.scheduled_event_id;
    if (eventId) {
      const { error } = await admin
        .from("events")
        .update({
          starts_at: startsAt,
          ends_at: endsAt,
          reminder_push_sent_at: null,
          reminder_email_sent_at: null,
          edited_at: now,
          edited_by: user.id,
          updated_at: now,
        })
        .eq("id", eventId);
      if (error) eventId = null; // 那筆被刪了 → 重建
    }
    if (!eventId) {
      const { data: ev, error } = await admin
        .from("events")
        .insert({
          calendar_id: t.calendar_id,
          creator_id: user.id,
          title: t.title,
          description: `交辦事項${t.detail ? `：${t.detail}` : ""}`.slice(0, 2000),
          starts_at: startsAt,
          ends_at: endsAt,
          reminder_minutes: DEFAULT_REMINDER_MINUTES,
          task_id: t.id,
        })
        .select("id")
        .single();
      if (error || !ev) return fail(error?.message ?? "排不進行事曆");
      eventId = ev.id;
      if (t.student_contact_ids.length) {
        await admin
          .from("event_contacts")
          .insert(t.student_contact_ids.map((cid) => ({ event_id: ev.id, contact_id: cid, role: "subject" })));
      }
    }
    const { error } = await admin
      .from("tasks")
      .update({
        status: t.status === "blocked" ? "blocked" : "scheduled",
        scheduled_event_id: eventId,
        scheduled_at: startsAt,
        day_reminded_on: null,
        ask_done_sent_at: null,
        updated_at: now,
      })
      .eq("id", t.id);
    if (error) return fail(error.message);
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "排不進行事曆");
  }
}
