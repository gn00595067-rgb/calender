/**
 * 交辦事項（0047）共用：類型、狀態、日期計算、回報摘要。前後端都會用到，不放伺服器專用的東西。
 * spec：docs/specs/交辦事項-跟催與總表.md
 */

export type TaskKind = "daily" | "deadline" | "purchase";
export type TaskStatus = "todo" | "scheduled" | "done" | "blocked";
export type ReportTemplate = "practice" | "check";

export const KIND_META: Record<TaskKind, { label: string; hint: string; emoji: string }> = {
  daily: { label: "每天要做", hint: "一段期間每天做、每天回報（例：考前每天測 5 題）", emoji: "🔁" },
  deadline: { label: "期限前做完", hint: "截止日前做完一次，對方先排進行事曆（例：帶小孩檢查眼睛）", emoji: "📅" },
  purchase: { label: "活動採購", hint: "期限前做完，加上預算與實際花費（例：耶誕活動採購）", emoji: "🛒" },
};

export const STATUS_META: Record<TaskStatus, { label: string; cls: string }> = {
  todo: { label: "還沒開始", cls: "bg-muted text-muted-foreground" },
  scheduled: { label: "已排進行事曆", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200" },
  done: { label: "完成", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" },
  blocked: { label: "卡住了", cls: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" },
};

export const SKIP_REASONS = ["小孩請假", "時間不夠", "老師沒到班", "其他"] as const;

/** 「完成」可以復原的時間 */
export const UNDO_DONE_MS = 24 * 3600_000;

export const MAX_TASK_PHOTOS = 10;

/** YYYY-MM-DD 加減天數 */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** b − a 的天數 */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

const WD = ["日", "一", "二", "三", "四", "五", "六"];
/** 12/19（五） */
export function mdw(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WD[d.getUTCDay()]}）`;
}

export function md(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** 每天要做：今天是第幾天／共幾天 */
export function dayIndex(start: string, end: string, today: string): { n: number; total: number } {
  return { n: daysBetween(start, today) + 1, total: daysBetween(start, end) + 1 };
}

/** 期限型：剩幾天的文字（負數＝逾期） */
export function dueText(end: string, today: string): { text: string; urgent: boolean; overdue: boolean } {
  const left = daysBetween(today, end);
  if (left < 0) return { text: `逾期 ${-left} 天`, urgent: true, overdue: true };
  if (left === 0) return { text: "今天截止", urgent: true, overdue: false };
  return { text: `還剩 ${left} 天`, urgent: left <= 2, overdue: false };
}

export interface ReportLike {
  did: boolean;
  skip_reason: string;
  total_q: number | null;
  correct_q: number | null;
  independent_q: number | null;
  hinted_q: number | null;
  shown_q: number | null;
  comment: string;
  photos: string[];
}

/** 「5 題對 4（獨立 3、提示後 1）」；沒做 →「沒做：小孩請假」 */
export function reportSummary(r: ReportLike): string {
  if (!r.did) return `沒做${r.skip_reason ? `：${r.skip_reason}` : ""}`;
  const parts: string[] = [];
  if (r.total_q != null) {
    let s = `${r.total_q} 題對 ${r.correct_q ?? 0}`;
    const ways = [
      r.independent_q ? `獨立 ${r.independent_q}` : "",
      r.hinted_q ? `提示後 ${r.hinted_q}` : "",
      r.shown_q ? `示範後 ${r.shown_q}` : "",
    ].filter(Boolean);
    if (ways.length) s += `（${ways.join("、")}）`;
    parts.push(s);
  } else parts.push("做了");
  if (r.photos.length) parts.push(`照片 ${r.photos.length}`);
  return parts.join("・");
}

/** 期限型的「進行中」：還沒完成、還沒結案 */
export function isOpen(t: { status: TaskStatus; closed_at: string | null }): boolean {
  return !t.closed_at && t.status !== "done";
}

/** 每天要做的交辦今天要不要回報 */
export function dailyActiveOn(t: { kind: TaskKind; start_date: string; end_date: string }, today: string): boolean {
  return t.kind === "daily" && t.start_date <= today && today <= t.end_date;
}
