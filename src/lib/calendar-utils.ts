import {
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  startOfDay,
  endOfDay,
  eachDayOfInterval,
  addDays,
} from "date-fns";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { PREP_PREFIX, TIME_ZONE } from "./constants";

/** 週起始日：週一（月曆自週一排到週日 一二三四五六日） */
const WEEK_STARTS_ON = 1 as const;

export interface UtcRange {
  startIso: string;
  endIso: string;
}

/** 將某 UTC 時間轉為台北牆上時間的 Date（其本地欄位＝台北時間） */
export function zoned(utc: string | Date): Date {
  return toZonedTime(utc, TIME_ZONE);
}

/** 將台北牆上 Date 轉回 UTC ISO */
export function zonedToIso(z: Date): string {
  return fromZonedTime(z, TIME_ZONE).toISOString();
}

/** 月視圖：回傳整個網格（含前後補齊）的每日（台北）與 UTC 查詢區間 */
export function monthGrid(anchorUtc: Date): {
  days: Date[];
  monthStart: Date;
  range: UtcRange;
} {
  const a = zoned(anchorUtc);
  const mStart = startOfMonth(a);
  const gridStart = startOfWeek(mStart, { weekStartsOn: WEEK_STARTS_ON });
  const gridEnd = endOfWeek(endOfMonth(a), { weekStartsOn: WEEK_STARTS_ON });
  const days = eachDayOfInterval({ start: gridStart, end: gridEnd });
  return {
    days,
    monthStart: mStart,
    range: { startIso: zonedToIso(gridStart), endIso: zonedToIso(endOfDay(gridEnd)) },
  };
}

/**
 * 月視圖（連續週）：從今天所在那週往前 weeksBefore 週開始，共 weeks 週（Peggy 11/9：不切月份、一直往下延伸）。
 */
export function continuousWeeks(
  weeksBefore: number,
  weeks: number,
  nowUtc: Date = new Date(),
): { days: Date[]; range: UtcRange } {
  const start = addDays(startOfWeek(zoned(nowUtc), { weekStartsOn: WEEK_STARTS_ON }), -7 * weeksBefore);
  const end = addDays(start, 7 * weeks - 1);
  const days = eachDayOfInterval({ start, end });
  return { days, range: { startIso: zonedToIso(start), endIso: zonedToIso(endOfDay(end)) } };
}

/** 週視圖：回傳一週七天（台北）與 UTC 查詢區間 */
export function weekDays(anchorUtc: Date): { days: Date[]; range: UtcRange } {
  const a = zoned(anchorUtc);
  const start = startOfWeek(a, { weekStartsOn: WEEK_STARTS_ON });
  const end = endOfWeek(a, { weekStartsOn: WEEK_STARTS_ON });
  const days = eachDayOfInterval({ start, end });
  return { days, range: { startIso: zonedToIso(start), endIso: zonedToIso(endOfDay(end)) } };
}

/** 日視圖區間 */
export function dayRange(anchorUtc: Date): { day: Date; range: UtcRange } {
  const a = zoned(anchorUtc);
  return {
    day: startOfDay(a),
    range: { startIso: zonedToIso(startOfDay(a)), endIso: zonedToIso(endOfDay(a)) },
  };
}

/** 任意日期字串（台北 yyyy-MM-dd）→ 當天 UTC 區間 */
export function dayStrRange(dateStr: string): UtcRange {
  const start = fromZonedTime(`${dateStr}T00:00:00`, TIME_ZONE);
  const end = fromZonedTime(`${dateStr}T23:59:59.999`, TIME_ZONE);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

interface TimeSpan {
  id: string;
  starts_at: string;
  ends_at: string;
  /** 待審核的提議（0030）：不算衝突 */
  proposal?: unknown;
  /** 整日行程不佔時段：不算衝突 */
  all_day?: boolean;
  /** 「準備：」開頭的準備事項是待辦、不佔時段：不算衝突 */
  title?: string;
}

/** 兩事件是否時間重疊（以 UTC 瞬間比較） */
export function overlaps(a: TimeSpan, b: TimeSpan): boolean {
  return (
    new Date(a.starts_at) < new Date(b.ends_at) &&
    new Date(b.starts_at) < new Date(a.ends_at)
  );
}

/** 會佔時段、要比對衝突的行程（排除提議、整日、準備事項） */
function occupiesTime(e: TimeSpan): boolean {
  return !e.proposal && !e.all_day && !e.title?.startsWith(PREP_PREFIX);
}

/**
 * 互相重疊的行程分組（依開始時間排序；每組至少 2 筆）。
 * 組內每一筆都至少和另一筆重疊：後來的開始時間早於組內最晚結束，就一定跟那筆重疊。
 */
export function conflictGroups<T extends TimeSpan>(events: T[]): T[][] {
  const sorted = events.filter(occupiesTime).sort(
    (a, b) => +new Date(a.starts_at) - +new Date(b.starts_at),
  );
  const groups: T[][] = [];
  let cur: T[] = [];
  let curEnd = -Infinity;
  for (const e of sorted) {
    const s = +new Date(e.starts_at);
    if (s < curEnd) {
      cur.push(e);
    } else {
      if (cur.length > 1) groups.push(cur);
      cur = [e];
      curEnd = -Infinity;
    }
    curEnd = Math.max(curEnd, +new Date(e.ends_at));
  }
  if (cur.length > 1) groups.push(cur);
  return groups;
}

/** 回傳與至少一筆其他行程時間重疊的行程 id 集合（衝突） */
export function conflictIds(events: TimeSpan[]): Set<string> {
  return new Set(conflictGroups(events).flat().map((e) => e.id));
}

export interface PositionedEvent<T extends TimeSpan> {
  event: T;
  col: number;
  cols: number;
  /** 向右延展的欄數（吃掉右側沒被其他行程佔用的空欄，讓標題更好讀） */
  span: number;
}

/**
 * 時間軸並排佈局：將同一天內重疊的行程分配欄位。
 * 回傳每筆的欄位索引 col、該群組總欄數 cols，與可向右延展的 span。
 */
export function layoutDay<T extends TimeSpan>(events: T[]): PositionedEvent<T>[] {
  const sorted = [...events].sort(
    (a, b) =>
      +new Date(a.starts_at) - +new Date(b.starts_at) ||
      +new Date(b.ends_at) - +new Date(a.ends_at),
  );
  const result: PositionedEvent<T>[] = [];
  let cluster: T[] = [];
  let clusterEnd = 0;

  const flush = () => {
    if (cluster.length === 0) return;
    // 貪婪分欄
    const colEnds: number[] = [];
    const assign = new Map<string, number>();
    for (const ev of cluster) {
      const s = +new Date(ev.starts_at);
      let placed = -1;
      for (let c = 0; c < colEnds.length; c++) {
        if (colEnds[c] <= s) {
          placed = c;
          break;
        }
      }
      if (placed === -1) {
        placed = colEnds.length;
        colEnds.push(0);
      }
      colEnds[placed] = +new Date(ev.ends_at);
      assign.set(ev.id, placed);
    }
    const cols = colEnds.length;
    for (const ev of cluster) {
      const col = assign.get(ev.id) ?? 0;
      // 向右延展：吃掉右側每一欄中「與本行程時間不重疊」的空間，直到碰到會撞到的行程
      let span = 1;
      for (let c = col + 1; c < cols; c++) {
        const blocked = cluster.some(
          (o) => assign.get(o.id) === c && overlaps(o, ev),
        );
        if (blocked) break;
        span++;
      }
      result.push({ event: ev, col, cols, span });
    }
    cluster = [];
  };

  for (const ev of sorted) {
    const s = +new Date(ev.starts_at);
    if (cluster.length > 0 && s >= clusterEnd) {
      flush();
      clusterEnd = 0;
    }
    cluster.push(ev);
    clusterEnd = Math.max(clusterEnd, +new Date(ev.ends_at));
  }
  flush();
  return result;
}

/**
 * 跳到行事曆某一天的日檢視（語音新增／修改／刪除後讓人立刻核對那天）。
 * t 讓同一天連續操作也會重新定位。
 */
export function calendarDayHref(dateStr: string): string {
  return `/calendar?date=${dateStr}&view=day&t=${Date.now()}`;
}
