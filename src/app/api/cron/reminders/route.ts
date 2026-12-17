import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { pushConfigured, sendPushToUser } from "@/lib/push";
import { driverFromRow, driverLegs, legForwardText, legKey } from "@/lib/driver";
import { parentsOfCalendar } from "@/lib/note-notify";
import { addDaysStr, isHandoff, type ItemKind } from "@/lib/note-items";
import { pushTaskReminders } from "@/lib/task-reminders";

/**
 * 行程提醒（由排程每分鐘呼叫；Supabase pg_cron，見 docs/specs/手機推播提醒.md）。
 * 每筆行程有兩個提醒（reminder_minutes、0022 的 reminder2_minutes），各自獨立送；
 * 另有「該出門了」（0027 的 leave_minutes＝車程＋準備時間），只推播不寄信。
 * 找出「提醒時間已到、尚未送出」的行程：
 *   1) 推播到行事曆擁有者的手機／電腦（Web Push），標記 reminder_push_sent_at；
 *   2) 寄 Email 給擁有者，標記 reminder_email_sent_at。
 *
 * 需要的環境變數（Vercel）：
 *   CRON_SECRET               ：呼叫此端點的密鑰（Header: Authorization: Bearer <secret> 或 ?secret=）
 *   SUPABASE_SERVICE_ROLE_KEY ：Supabase service role（已有）
 *   NEXT_PUBLIC_SUPABASE_URL  ：Supabase 專案網址（已有）
 *   RESEND_API_KEY            ：Resend 寄信金鑰
 *   REMINDER_FROM_EMAIL       ：寄件者（預設 onboarding@resend.dev；正式建議用已驗證網域）
 *   NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT：推播金鑰
 */
export const dynamic = "force-dynamic";

/** 一個提醒的欄位組：提前幾分鐘、推播已送、Email 已寄 */
const SLOTS = [
  { min: "reminder_minutes", push: "reminder_push_sent_at", email: "reminder_email_sent_at" },
  { min: "reminder2_minutes", push: "reminder2_push_sent_at", email: "reminder2_email_sent_at" },
] as const;
/** 該出門了：只推播（spec：docs/specs/車程估算與出門提醒.md） */
const LEAVE = { min: "leave_minutes", push: "leave_push_sent_at", email: null } as const;
type Slot = (typeof SLOTS)[number] | typeof LEAVE;

type DueRow = {
  id: string;
  title: string;
  starts_at: string;
  location: string | null;
  calendar_id: string;
  minutes: number;
  travel: number | null;
};

/** 查某個提醒「時間到了、還沒送」的行程；欄位不存在（0022 未套用）回空 */
async function dueFor(
  sb: SupabaseClient,
  slot: Slot,
  sentCol: string,
  now: Date,
  horizon: Date,
): Promise<DueRow[] | { error: string }> {
  const { data, error } = await sb
    .from("events")
    .select(`id, title, starts_at, location, calendar_id, ${slot.min}${slot === LEAVE ? ", travel_minutes" : ""}`)
    .not(slot.min, "is", null)
    .is(sentCol, null)
    .gte("starts_at", now.toISOString())
    .lte("starts_at", horizon.toISOString());
  if (error) return { error: error.message };
  const rows = ((data ?? []) as unknown as Record<string, unknown>[])
    .map((e) => ({
      id: e.id as string,
      title: e.title as string,
      starts_at: e.starts_at as string,
      location: (e.location as string | null) ?? null,
      calendar_id: e.calendar_id as string,
      minutes: Number(e[slot.min] ?? 0),
      travel: e.travel_minutes == null ? null : Number(e.travel_minutes),
    }))
    .filter((e) => now.getTime() >= new Date(e.starts_at).getTime() - e.minutes * 60_000);
  // 不是擁有者自己或小孩的行程（外佣、秘書、豪哥單獨的）不提醒，直接標記不再查
  const skip = await notForOwner(sb, rows.map((e) => e.id));
  if (skip.size) {
    await sb.from("events").update({ [sentCol]: now.toISOString() }).in("id", [...skip]);
  }
  const mine = rows.filter((e) => !skip.has(e.id));
  if (slot === SLOTS[0]) return mine;
  // 再提醒一次／該出門了：時間早就過了（例如晚上的行程下午才建，「1 天前」已過）→ 不補送，直接標記，
  // 避免跟第一個提醒重複
  const stale = mine.filter(
    (e) => now.getTime() - (new Date(e.starts_at).getTime() - e.minutes * 60_000) > 60 * 60_000,
  );
  if (stale.length) {
    await sb.from("events").update({ [sentCol]: now.toISOString() }).in("id", stale.map((e) => e.id));
  }
  return mine.filter((e) => !stale.includes(e));
}

/**
 * 不推給擁有者的行程：有主角、但主角裡沒有本人（is_self）也沒有小孩（is_student）。
 * Peggy 12/3：一直提醒阿姨打掃、司機接雅雲，自己的行程反而被淹沒。沒選主角＝本人，照推。
 */
async function notForOwner(sb: SupabaseClient, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await sb
    .from("event_contacts")
    .select("event_id, contacts(is_self, is_student)")
    .eq("role", "subject")
    .in("event_id", ids);
  // 查不到（欄位未套用等）寧可照推，不要漏掉提醒
  if (error) {
    console.error("[cron/reminders] subjects", error.message);
    return new Set();
  }
  const hasSubject = new Set<string>();
  const wanted = new Set<string>();
  for (const r of (data ?? []) as unknown as {
    event_id: string;
    contacts: { is_self: boolean | null; is_student: boolean | null } | null;
  }[]) {
    hasSubject.add(r.event_id);
    if (r.contacts?.is_self || r.contacts?.is_student) wanted.add(r.event_id);
  }
  return new Set([...hasSubject].filter((id) => !wanted.has(id)));
}

/** 距離開始多久：「35 分鐘後」「約 2 小時後」「明天」 */
function untilText(start: Date, now: Date): string {
  const mins = Math.max(0, Math.round((start.getTime() - now.getTime()) / 60_000));
  if (mins <= 0) return "即將開始";
  if (mins < 60) return `${mins} 分鐘後`;
  if (mins < 20 * 60) return `約 ${Math.round(mins / 60)} 小時後`;
  return "明天";
}

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.get("authorization");
    const qp = new URL(req.url).searchParams.get("secret");
    if (auth !== `Bearer ${secret}` && qp !== secret) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    // 只列缺少的變數名稱（不含值），方便排查 Vercel 設定
    const missing = [
      !supabaseUrl && "NEXT_PUBLIC_SUPABASE_URL",
      !serviceKey && "SUPABASE_SERVICE_ROLE_KEY",
    ].filter(Boolean);
    return NextResponse.json({ error: "supabase not configured", missing }, { status: 500 });
  }
  const resendKey = process.env.RESEND_API_KEY;
  const from = process.env.REMINDER_FROM_EMAIL || "ExecCal <onboarding@resend.dev>";

  const sb = createClient(supabaseUrl, serviceKey);
  const now = new Date();
  const horizon = new Date(now.getTime() + 25 * 3600 * 1000);

  let pushed = 0;
  let sent = 0;
  let dueCount = 0;
  for (const slot of [...SLOTS, LEAVE]) {
    pushed += await sendDuePushes(sb, slot, now, horizon);
    if (!slot.email) continue;
    const due = await dueFor(sb, slot, slot.email, now, horizon);
    if ("error" in due) {
      // 第一個提醒查詢失敗才是真錯；第二個多半是 0022 還沒套用
      if (slot === SLOTS[0]) return NextResponse.json({ error: due.error }, { status: 500 });
      continue;
    }
    dueCount += due.length;
    sent += await sendDueEmails(sb, slot, due, resendKey, from);
  }
  const overdue = await remindOverdueProposals(sb, now);
  const driverForward = await pushDriverForwards(sb, now);
  const handoffMorning = await pushHandoffMornings(sb, now);
  const weeklyDigest = await pushWeeklyDigests(sb, now);
  // 交辦事項（0047）：9:00、21:00、21:30 三個時段
  const tasks = pushConfigured() ? await pushTaskReminders(sb, now, taipeiNow(now)) : 0;
  return NextResponse.json({ sent, due: dueCount, pushed, overdue, driverForward, handoffMorning, weeklyDigest, tasks });
}

/**
 * 提議送出超過 2 天還沒審核（Elsa 11/19：久未處理要提醒，避免行程漏掉）：
 * 推播給擁有者與提議者各一次，記 reminded_at 不再重推。0031 前沒有 reminded_at → 略過。
 */
async function remindOverdueProposals(sb: SupabaseClient, now: Date): Promise<number> {
  if (!pushConfigured()) return 0;
  const cutoff = new Date(now.getTime() - 2 * 864e5).toISOString();
  const { data, error } = await sb
    .from("event_proposals")
    .select("id, owner_id, proposer_id, proposer_name, title, starts_at")
    .eq("status", "pending")
    .is("reminded_at", null)
    .lt("created_at", cutoff)
    .gt("starts_at", now.toISOString())
    .limit(20);
  if (error || !data?.length) return 0;
  let n = 0;
  for (const p of data) {
    const when = new Date(p.starts_at).toLocaleString("zh-TW", {
      timeZone: "Asia/Taipei",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    try {
      await sendPushToUser(sb, p.owner_id, {
        title: "有行程等你審核超過 2 天",
        body: `${p.proposer_name ?? "有人"}提議：${when}｜${p.title}`,
        tag: `proposal-overdue-${p.id}`,
        url: "/proposals",
      });
      await sendPushToUser(sb, p.proposer_id, {
        title: "你提議的行程還沒審核",
        body: `${when}｜${p.title}（已等超過 2 天，可以提醒一下）`,
        tag: `proposal-overdue-${p.id}`,
        url: "/propose",
      });
    } catch (err) {
      console.error("[proposal overdue push]", err);
    }
    await sb.from("event_proposals").update({ reminded_at: now.toISOString() }).eq("id", p.id);
    n++;
  }
  return n;
}

/** 上車前多久推「可以傳給司機了」 */
const FORWARD_AHEAD_MS = 2 * 3600_000;

/** 台北時間的「時」 */
function taipeiHour(t: number): number {
  return Number(
    new Date(t).toLocaleString("en-US", { timeZone: "Asia/Taipei", hour: "numeric", hourCycle: "h23" }),
  );
}

/**
 * 什麼時候推：上車前 2 小時；落在夜裡（22:00–07:00）就改前一晚 21:00，
 * 早上 7:30 的趟次才不會凌晨 5:30 吵人。回傳 [推播時間, 是否改成前一晚]。
 */
function forwardPushAt(at: number): [number, boolean] {
  const t = at - FORWARD_AHEAD_MS;
  const h = taipeiHour(t);
  if (h >= 7 && h < 22) return [t, false];
  // 上車日（台北）前一天 21:00＝上車日 00:00 − 3 小時
  const day = new Date(at).toLocaleString("sv-SE", { timeZone: "Asia/Taipei" }).slice(0, 10);
  return [new Date(`${day}T00:00:00+08:00`).getTime() - 3 * 3600_000, true];
}

/**
 * 每一趟車上車前 2 小時，推播給行事曆擁有者：內容就是可直接轉給司機的一句話，
 * 點開到司機行程頁那一趟按「傳給司機」（Peggy 12/7：不用整張表、也不用二次加工）。
 * 不套用 notForOwner：外佣、雅雲的接送也要由擁有者轉給司機。0043 未套用 → 查詢失敗，略過。
 * spec：docs/specs/司機-一趟一趟傳.md
 */
async function pushDriverForwards(sb: SupabaseClient, now: Date): Promise<number> {
  if (!pushConfigured()) return 0;
  const { data, error } = await sb
    .from("events")
    .select(
      "id, title, location, starts_at, ends_at, all_day, calendar_id, needs_driver, driver_trip, driver_pickup_minutes, driver_pickup_location, driver_dropoff_location, driver_note, driver_passenger, driver_to_push_sent_at, driver_from_push_sent_at",
    )
    .eq("needs_driver", true)
    .eq("all_day", false)
    .gte("ends_at", now.toISOString())
    // 前一晚 21:00 就可能推隔天早上 7 點前的趟次 → 往後看 14 小時（含提早 2 小時）
    .lte("starts_at", new Date(now.getTime() + 14 * 3600_000).toISOString());
  if (error) {
    console.error("[cron/reminders] driver forward", error.message);
    return 0;
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  if (rows.length === 0) return 0;

  const ids = rows.map((r) => r.id as string);
  const { data: subs } = await sb
    .from("event_contacts")
    .select("event_id, contacts(name)")
    .eq("role", "subject")
    .in("event_id", ids);
  const namesOf = new Map<string, string[]>();
  for (const s of (subs ?? []) as unknown as { event_id: string; contacts: { name: string } | null }[]) {
    if (s.contacts?.name) namesOf.set(s.event_id, [...(namesOf.get(s.event_id) ?? []), s.contacts.name]);
  }
  const { data: cals } = await sb
    .from("calendars")
    .select("id, owner_id")
    .in("id", [...new Set(rows.map((r) => r.calendar_id as string))]);
  const ownerByCal = new Map((cals ?? []).map((c) => [c.id, c.owner_id as string]));

  let n = 0;
  for (const r of rows) {
    const legs = driverLegs({
      id: r.id as string,
      title: r.title as string,
      location: (r.location as string | null) ?? null,
      starts_at: r.starts_at as string,
      ends_at: r.ends_at as string,
      all_day: false,
      subjectNames: namesOf.get(r.id as string) ?? [],
      driver: driverFromRow(r as Parameters<typeof driverFromRow>[0]),
    });
    for (const l of legs) {
      const col = l.kind === "to" ? "driver_to_push_sent_at" : "driver_from_push_sent_at";
      if (r[col]) continue;
      const at = new Date(l.at).getTime();
      const [pushAt, evening] = forwardPushAt(at);
      if (now.getTime() < pushAt) continue;
      // 上車時間已過（例如剛補登的行程）：不推，直接標記
      if (at > now.getTime()) {
        const owner = ownerByCal.get(r.calendar_id as string);
        if (owner) {
          try {
            n += await sendPushToUser(sb, owner, {
              title: `🚗 ${evening ? "明早的接送，可以先傳給司機" : "可以傳給司機了"}（${l.kind === "to" ? "去程" : "回程"}）`,
              body: legForwardText(l),
              tag: `driver-${legKey(l)}`,
              url: `/driver?leg=${legKey(l)}`,
            });
          } catch (err) {
            console.error("[driver forward push]", err);
          }
        }
      }
      await sb.from("events").update({ [col]: now.toISOString() }).eq("id", r.id as string);
    }
  }
  return n;
}

/** 寄 Email 給行事曆擁有者，成功才標記已寄 */
async function sendDueEmails(
  sb: SupabaseClient,
  slot: (typeof SLOTS)[number],
  due: DueRow[],
  resendKey: string | undefined,
  from: string,
): Promise<number> {
  if (due.length === 0) return 0;

  // 擁有者 Email：calendars.owner_id → profiles.email
  const calIds = [...new Set(due.map((e) => e.calendar_id))];
  const { data: cals } = await sb
    .from("calendars")
    .select("id, owner_id")
    .in("id", calIds);
  const ownerByCal = new Map((cals ?? []).map((c) => [c.id, c.owner_id]));
  const ownerIds = [...new Set([...ownerByCal.values()])];
  const { data: profs } = await sb
    .from("profiles")
    .select("id, email")
    .in("id", ownerIds);
  const emailByOwner = new Map((profs ?? []).map((p) => [p.id, p.email]));

  let sent = 0;
  for (const e of due) {
    const owner = ownerByCal.get(e.calendar_id);
    const to = owner ? emailByOwner.get(owner) : null;

    // 未設定寄信服務或找不到收件者 → 不標記，待設定好後再寄
    if (!to || !resendKey) continue;

    const start = new Date(e.starts_at);
    const timeStr = start.toLocaleString("zh-TW", {
      timeZone: "Asia/Taipei",
      hour12: false,
      month: "long",
      day: "numeric",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to,
        subject: `⏰ 提醒：${e.title}`,
        html: `<p>你的行程即將開始：</p><p style="font-size:16px"><b>${e.title}</b><br/>${timeStr}${
          e.location ? ` · ${e.location}` : ""
        }</p><p style="color:#888;font-size:12px">— ExecCal 行事曆</p>`,
      }),
    }).catch(() => null);

    if (res && res.ok) {
      await sb
        .from("events")
        .update({ [slot.email]: new Date().toISOString() })
        .eq("id", e.id);
      sent++;
    }
  }

  return sent;
}

/** 提醒時間到了 → 推播給行事曆擁有者的所有裝置（每筆行程只推一次） */
async function sendDuePushes(
  sb: SupabaseClient,
  slot: Slot,
  now: Date,
  horizon: Date,
): Promise<number> {
  if (!pushConfigured()) return 0;
  const due = await dueFor(sb, slot, slot.push, now, horizon);
  // 0016／0022 尚未套用（缺欄位）→ 先跳過推播，不影響 Email
  if ("error" in due) {
    console.error("[cron/reminders] push query", slot.min, due.error);
    return 0;
  }
  if (due.length === 0) return 0;

  const { data: cals } = await sb
    .from("calendars")
    .select("id, owner_id")
    .in("id", [...new Set(due.map((e) => e.calendar_id))]);
  const ownerByCal = new Map((cals ?? []).map((c) => [c.id, c.owner_id as string]));

  let pushed = 0;
  for (const e of due) {
    const owner = ownerByCal.get(e.calendar_id);
    if (!owner) continue;
    const start = new Date(e.starts_at);
    const hhmm = start.toLocaleString("zh-TW", {
      timeZone: "Asia/Taipei",
      hour12: false,
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    const where = e.location ? ` · ${e.location}` : "";
    const n = await sendPushToUser(sb, owner, {
      title: slot === LEAVE ? `該出門了：${e.title}` : e.title,
      body:
        slot === LEAVE
          ? `${hhmm} 開始${e.travel != null ? `，開車約 ${e.travel} 分鐘` : ""}${where}`
          : `${hhmm} 開始（${untilText(start, now)}）${where}`,
      // 兩個提醒用不同 tag，第二則才不會蓋掉第一則
      tag: `${e.id}:${slot.min}`,
      url: "/calendar",
    });
    // 沒有任何裝置也標記，避免每分鐘重查同一筆；之後才開通知的裝置只收之後的提醒
    await sb.from("events").update({ [slot.push]: now.toISOString() }).eq("id", e.id);
    pushed += n;
  }
  return pushed;
}

/** 台北現在：日期、HH:mm、星期（0＝日） */
function taipeiNow(now: Date): { date: string; hm: string; dow: number } {
  const s = now.toLocaleString("sv-SE", { timeZone: "Asia/Taipei" });
  const date = s.slice(0, 10);
  return { date, hm: s.slice(11, 16), dow: new Date(`${date}T00:00:00Z`).getUTCDay() };
}

/** 出門前提醒的時間（老闆 12/10 規劃建議 6:50；孩子出門時間確認後再調） */
const HANDOFF_MORNING = "06:50";
/** 過了這個時間（排程停過）就不補送，只標記 */
const HANDOFF_MORNING_LATEST = "10:00";

/**
 * 老師交接的「明天出門前提醒」（0044）：當天早上 6:50 推給家長（擁有者＋編輯者），
 * 一個分類一則，列出要帶的東西；記 reminded_at 不再重推。家長前一晚勾過也照推——早上才是出門的時候。
 * 0044 未套用 → 查詢失敗，略過。spec：docs/specs/老師回饋-交接清單與週整理.md
 */
async function pushHandoffMornings(sb: SupabaseClient, now: Date): Promise<number> {
  if (!pushConfigured()) return 0;
  const t = taipeiNow(now);
  if (t.hm < HANDOFF_MORNING) return 0;
  const { data, error } = await sb
    .from("note_items")
    .select("id, content, student_contact_id, events!inner(calendar_id, calendars!inner(owner_id))")
    .eq("kind", "bring")
    .eq("item_date", t.date)
    .is("reminded_at", null)
    .order("position")
    .limit(200);
  if (error || !data?.length) return 0;
  const rows = data as unknown as {
    id: string;
    content: string;
    student_contact_id: string | null;
    events: { calendar_id: string; calendars: { owner_id: string } };
  }[];
  const ids = rows.map((r) => r.id);
  if (t.hm > HANDOFF_MORNING_LATEST) {
    await sb.from("note_items").update({ reminded_at: now.toISOString() }).in("id", ids);
    return 0;
  }
  const sids = [...new Set(rows.map((r) => r.student_contact_id).filter((x): x is string => !!x))];
  const { data: cts } = sids.length
    ? await sb.from("contacts").select("id, name").in("id", sids)
    : { data: [] as { id: string; name: string }[] };
  const nameOf = new Map((cts ?? []).map((c) => [c.id, c.name]));
  const byCal = new Map<string, typeof rows>();
  for (const r of rows) byCal.set(r.events.calendar_id, [...(byCal.get(r.events.calendar_id) ?? []), r]);
  let n = 0;
  for (const [calId, list] of byCal) {
    const body = list
      .map((r) => `${r.student_contact_id && nameOf.get(r.student_contact_id) ? `${nameOf.get(r.student_contact_id)}：` : ""}${r.content}`)
      .join("；");
    try {
      for (const uid of await parentsOfCalendar(sb, calId, list[0].events.calendars.owner_id)) {
        n += await sendPushToUser(sb, uid, {
          title: "出門前提醒（老師交接）",
          body,
          tag: `handoff-morning-${t.date}-${calId}`,
          url: "/week-sheet",
        });
      }
    } catch (err) {
      console.error("[handoff morning push]", err);
    }
  }
  await sb.from("note_items").update({ reminded_at: now.toISOString() }).in("id", ids);
  return n;
}

/**
 * 週日晚上 20:00 推「本週學習整理」給家長：這週有老師整理出的學習項目才推，一人一週一次（weekly_digest_pushes）。
 * 0044 未套用 → 查詢失敗，略過。
 */
async function pushWeeklyDigests(sb: SupabaseClient, now: Date): Promise<number> {
  if (!pushConfigured()) return 0;
  const t = taipeiNow(now);
  if (t.dow !== 0 || t.hm < "20:00" || t.hm > "22:00") return 0;
  const weekStart = addDaysStr(t.date, -6);
  const { data, error } = await sb
    .from("note_items")
    .select("kind, acked_at, events!inner(calendar_id, calendars!inner(owner_id))")
    .gte("item_date", weekStart)
    .lte("item_date", t.date)
    .limit(2000);
  if (error || !data?.length) return 0;
  const rows = data as unknown as {
    kind: ItemKind;
    acked_at: string | null;
    events: { calendar_id: string; calendars: { owner_id: string } };
  }[];
  // 每個家長彙整他看得到的分類
  const stat = new Map<string, { learn: number; hand: number; open: number }>();
  const byCal = new Map<string, typeof rows>();
  for (const r of rows) byCal.set(r.events.calendar_id, [...(byCal.get(r.events.calendar_id) ?? []), r]);
  for (const [calId, list] of byCal) {
    for (const uid of await parentsOfCalendar(sb, calId, list[0].events.calendars.owner_id)) {
      const s = stat.get(uid) ?? { learn: 0, hand: 0, open: 0 };
      for (const r of list) {
        if (isHandoff(r.kind)) {
          s.hand++;
          if (!r.acked_at) s.open++;
        } else s.learn++;
      }
      stat.set(uid, s);
    }
  }
  let n = 0;
  for (const [uid, s] of stat) {
    if (s.learn === 0) continue;
    // 先記再推：記不進去（已推過）就跳過
    const { error: insErr } = await sb.from("weekly_digest_pushes").insert({ user_id: uid, week_start: weekStart });
    if (insErr) continue;
    try {
      n += await sendPushToUser(sb, uid, {
        title: "本週學習整理好了",
        body: `這週 ${s.learn} 項學習紀錄${s.hand ? `、交接 ${s.hand} 項${s.open ? `（${s.open} 項還沒勾）` : ""}` : ""}，點開看每天複習了什麼`,
        tag: `weekly-digest-${weekStart}`,
        url: "/learning?tab=week",
      });
    } catch (err) {
      console.error("[weekly digest push]", err);
    }
  }
  return n;
}
