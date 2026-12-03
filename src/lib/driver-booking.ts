/**
 * 用車預約（公司財務人員）：預約內容 → 行程欄位；司機被占用的時段與衝突。
 * 前端即時提醒與伺服器送出前檢查共用。spec：docs/specs/用車預約-財務人員.md
 */
import type { DriverTrip } from "@/lib/driver";

export type BookingMode = "round" | "to" | "from";

export const BOOKING_MODES: { value: BookingMode; label: string }[] = [
  { value: "round", label: "來回（送去、再接回）" },
  { value: "to", label: "只要送去" },
  { value: "from", label: "只要接回" },
];

/** 單程車程選項（分鐘） */
export const TRAVEL_OPTIONS = [10, 15, 20, 25, 30, 40, 45, 50, 60, 75, 90, 120];
export const DEFAULT_TRAVEL = 30;
export const DEFAULT_FROM = "公司";

export interface BookingInput {
  date: string;
  mode: BookingMode;
  /** 去程出發時間（只要接回時不用） */
  departTime: string | null;
  /** 回程來接的時間（只要送去時不用） */
  returnTime: string | null;
  travelMinutes: number;
}

export function hmToMin(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
}

export function minToHm(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * 預約 → 行程開始／結束（台北 HH:mm）與司機設定。
 * 去程：開始＝抵達（出發＋車程），提早上車＝車程 → 司機頁顯示出發時間。
 * 回程：結束＝來接時間。只要接回：開始＝結束＝來接時間。
 */
export function bookingTimes(
  b: BookingInput,
): { start: string; end: string; trip: DriverTrip } | { error: string } {
  const needGo = b.mode !== "from";
  const needBack = b.mode !== "to";
  if (needGo && !b.departTime) return { error: "請填出發時間" };
  if (needBack && !b.returnTime) return { error: "請填回程來接的時間" };
  if (needGo) {
    const arrive = hmToMin(b.departTime!) + b.travelMinutes;
    if (arrive >= 24 * 60) return { error: "抵達時間超過午夜，請分兩天預約" };
    const start = minToHm(arrive);
    if (!needBack) return { start, end: start, trip: "to" };
    if (hmToMin(b.returnTime!) < arrive)
      return { error: `回程來接的時間要在抵達（約 ${start}）之後` };
    return { start, end: b.returnTime!, trip: "round" };
  }
  return { start: b.returnTime!, end: b.returnTime!, trip: "from" };
}

/** 一筆需要司機的行程，司機被占用的時段（毫秒）：去程＝上車～抵達、回程＝來接～送到 */
export function driverWindows(e: {
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  driver_trip: string | null;
  driver_pickup_minutes: number | null;
}): { s: number; e: number }[] {
  if (e.all_day) return [];
  const trip = e.driver_trip ?? "round";
  const pad = (e.driver_pickup_minutes ?? 30) * 60_000;
  const s = Date.parse(e.starts_at);
  const en = Date.parse(e.ends_at);
  const out: { s: number; e: number }[] = [];
  // 車程 0（貼上清單新增的：開始＝出發時間）：從開始起算 15 分鐘，避免同一時刻排兩趟
  const min = 15 * 60_000;
  if (trip !== "from") out.push(pad > 0 ? { s: s - pad, e: s } : { s, e: s + min });
  if (trip !== "to") out.push({ s: en, e: en + Math.max(pad, min) });
  return out;
}

/** 新預約的時段跟司機其他趟次重疊的部分（合併後，依時間排序） */
export function clashes(
  mine: { s: number; e: number }[],
  others: { s: number; e: number }[],
): { s: number; e: number }[] {
  const hit = others.filter((o) => mine.some((m) => o.s < m.e && o.e > m.s));
  const sorted = [...hit].sort((a, b) => a.s - b.s);
  const merged: { s: number; e: number }[] = [];
  for (const w of sorted) {
    const last = merged.at(-1);
    if (last && w.s <= last.e) last.e = Math.max(last.e, w.e);
    else merged.push({ ...w });
  }
  return merged;
}

/** 毫秒 → 台北 HH:mm */
export function msToHm(ms: number): string {
  return new Date(ms).toLocaleTimeString("sv-SE", { timeZone: "Asia/Taipei" }).slice(0, 5);
}

/** 「司機 14:00–15:30、17:00–17:30 已有接送」 */
export function clashText(ws: { s: number; e: number }[]): string {
  return `司機 ${ws.map((w) => `${msToHm(w.s)}–${msToHm(w.e)}`).join("、")} 已有接送`;
}
