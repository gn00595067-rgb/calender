"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPushToUser } from "@/lib/push";
import { taipeiWallToUtcISO, fmt } from "@/lib/date";
import {
  bookingTimes,
  clashes,
  clashText,
  driverWindows,
  type BookingMode,
} from "@/lib/driver-booking";
import { getAuthed, fail, type ActionResult } from "./helpers";

/**
 * 用車預約（公司財務人員，分享身分 booker）：預約司機接送自己、取消自己的預約。
 * 預約直接成立；跟司機其他趟次衝突時先擋下，對方確認後可「仍要預約」。
 * spec：docs/specs/用車預約-財務人員.md
 */

const MISSING_0042 = "資料庫還沒更新（0042），請通知管理者";
const missing = (msg: string) => /does not exist|Could not find|schema cache|driver_passenger/i.test(msg);
const hm = z.string().regex(/^\d{2}:\d{2}$/);

const bookSchema = z.object({
  calendarId: z.uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  mode: z.enum(["round", "to", "from"]),
  departTime: hm.nullable(),
  returnTime: hm.nullable(),
  travelMinutes: z.number().int().min(5).max(300),
  from: z.string().trim().min(1, "請填從哪裡出發").max(200),
  to: z.string().trim().min(1, "請填目的地").max(200),
  backTo: z.string().trim().max(200).optional().default(""),
  purpose: z.string().trim().max(60).optional().default(""),
  note: z.string().trim().max(500).optional().default(""),
  /** 已看過衝突提醒、仍要預約 */
  allowBusy: z.boolean().optional().default(false),
});

export type BookResult = { clash: string } | { notified: boolean };

export async function bookDriverAction(input: unknown): Promise<ActionResult<BookResult>> {
  const p = bookSchema.safeParse(input);
  if (!p.success) return fail(p.error.issues[0]?.message ?? "資料有誤");
  const v = p.data;
  const t = bookingTimes({
    date: v.date,
    mode: v.mode as BookingMode,
    departTime: v.departTime,
    returnTime: v.returnTime,
    travelMinutes: v.travelMinutes,
  });
  if ("error" in t) return fail(t.error);
  const startsAt = taipeiWallToUtcISO(`${v.date}T${t.start}`);
  const endsAt = taipeiWallToUtcISO(`${v.date}T${t.end}`);
  const row = {
    starts_at: startsAt,
    ends_at: endsAt,
    all_day: false,
    driver_trip: t.trip,
    driver_pickup_minutes: v.travelMinutes,
  };
  const mine = driverWindows(row);
  if (mine.length && Math.min(...mine.map((w) => w.s)) <= Date.now()) return fail("這個時間已經過了");

  try {
    const { supabase, user } = await getAuthed();
    const { data: cal } = await supabase
      .from("calendars")
      .select("id, owner_id")
      .eq("id", v.calendarId)
      .maybeSingle();
    if (!cal) return fail("找不到預約用的分類，或你沒有被分享");

    // 送出前再查一次司機（畫面可能過期）
    const lo = Math.min(...mine.map((w) => w.s));
    const hi = Math.max(...mine.map((w) => w.e));
    const { data: busy, error: busyErr } = await supabase.rpc("driver_busy", {
      p_from: new Date(lo).toISOString(),
      p_to: new Date(hi).toISOString(),
    });
    if (busyErr) return fail(missing(busyErr.message) ? MISSING_0042 : busyErr.message);
    const hit = clashes(mine, (busy ?? []).flatMap(driverWindows));
    if (hit.length && !v.allowBusy) return { ok: true, data: { clash: clashText(hit) } };

    const { data: me } = await supabase
      .from("profiles")
      .select("display_name, email")
      .eq("id", user.id)
      .single();
    const name = me?.display_name || me?.email?.split("@")[0] || "同事";
    const { error } = await supabase.from("events").insert({
      calendar_id: v.calendarId,
      creator_id: user.id,
      title: v.purpose ? `${name}用車：${v.purpose}` : `${name}用車`,
      location: v.to,
      ...row,
      is_important: false,
      reminder_minutes: null,
      needs_driver: true,
      driver_pickup_location: v.from,
      driver_dropoff_location: v.mode === "to" ? null : v.backTo || v.from,
      driver_note: v.note || null,
      driver_passenger: name,
    });
    if (error) {
      if (missing(error.message)) return fail(MISSING_0042);
      if (/row-level security/i.test(error.message)) return fail("你沒有權限預約到這個分類");
      return fail(error.message);
    }

    // 推播失敗不影響預約（司機頁一樣看得到）
    let notified = false;
    try {
      const when = fmt(startsAt, "M/d(EEEEE)");
      const legs = [
        v.departTime ? `${v.departTime} ${v.from} → ${v.to}` : "",
        v.returnTime ? `${v.returnTime} ${v.to} → ${v.backTo || v.from}` : "",
      ].filter(Boolean);
      notified =
        (await sendPushToUser(createAdminClient(), cal.owner_id, {
          title: `${name} 預約用車${hit.length ? "（跟司機其他接送重疊）" : ""}`,
          body: `${when} ${legs.join("；")}`,
          tag: `booking-${v.date}`,
          url: "/driver",
        })) > 0;
    } catch (err) {
      console.error("[booking push]", err);
    }
    revalidatePath("/", "layout");
    return { ok: true, data: { notified } };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "操作失敗");
  }
}

/** 取消自己的預約（RLS 只允許刪自己登錄的），並通知分類擁有者 */
export async function cancelBookingAction(id: string): Promise<ActionResult> {
  if (!z.uuid().safeParse(id).success) return fail("資料有誤");
  try {
    const { supabase, user } = await getAuthed();
    const { data: ev } = await supabase
      .from("events")
      .select("id, title, starts_at, calendar_id, creator_id")
      .eq("id", id)
      .maybeSingle();
    if (!ev || ev.creator_id !== user.id) return fail("找不到這筆預約");
    const { data: gone, error } = await supabase.from("events").delete().eq("id", id).select("id");
    if (error) return fail(error.message);
    if (!gone?.length) return fail("沒有刪除成功，請重新整理再試");
    try {
      const { data: cal } = await supabase
        .from("calendars")
        .select("owner_id")
        .eq("id", ev.calendar_id)
        .maybeSingle();
      if (cal)
        await sendPushToUser(createAdminClient(), cal.owner_id, {
          title: "取消預約用車",
          body: `${fmt(ev.starts_at, "M/d(EEEEE) HH:mm")}｜${ev.title}`,
          tag: `booking-cancel-${id}`,
          url: "/driver",
        });
    } catch (err) {
      console.error("[booking cancel push]", err);
    }
    revalidatePath("/", "layout");
    return { ok: true, data: undefined };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "操作失敗");
  }
}
