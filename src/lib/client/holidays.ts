"use client";

import { useQuery } from "@tanstack/react-query";

/**
 * 台灣國定假日（政府行政機關辦公日曆，社群整理的 JSON，jsDelivr CDN），給行事曆標示用。
 * 只取「放假且有名稱」的日子（週末本身沒名稱，不算）。讀不到就回空表，行事曆照常顯示。
 * spec：docs/specs/國定假日顯示.md
 */

export interface Holiday {
  /** 格子裡顯示的短名稱：元旦、除夕、初一、補假… */
  name: string;
  /** 完整名稱（滑鼠提示用） */
  full: string;
}

/** 長名稱縮短，手機月曆格子才放得下 */
const SHORT: Record<string, string> = {
  開國紀念日: "元旦",
  農曆除夕: "除夕",
  "孔子誕辰紀念日/教師節": "教師節",
  臺灣光復暨金門古寧頭大捷紀念日: "光復節",
  和平紀念日: "二二八",
};

const LUNAR = ["初一", "初二", "初三", "初四", "初五", "初六"];

async function loadYear(y: number): Promise<[string, Holiday][]> {
  const res = await fetch(`https://cdn.jsdelivr.net/gh/ruyut/TaiwanCalendar/data/${y}.json`);
  if (!res.ok) return [];
  const days = (await res.json()) as { date: string; isHoliday: boolean; description: string }[];
  const out: [string, Holiday][] = [];
  // 除夕之後的「春節」依序是初一、初二…（Peggy：除夕初一初二）
  let lunar = -1;
  for (const d of days) {
    const ds = `${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)}`;
    const desc = d.description?.trim();
    if (desc === "農曆除夕") lunar = 0;
    else if (desc !== "春節") lunar = -1;
    if (!d.isHoliday || !desc) continue;
    let name = SHORT[desc] ?? desc;
    if (desc === "春節" && lunar >= 0 && lunar < LUNAR.length) name = LUNAR[lunar++];
    out.push([ds, { name, full: desc === "春節" ? `春節（${name}）` : desc }]);
  }
  return out;
}

/** 這幾年的國定假日：日期 yyyy-MM-dd → 名稱 */
export function useHolidays(years: number[]) {
  const ys = [...new Set(years)].filter((y) => y >= 2017 && y <= 2100).sort();
  const { data } = useQuery({
    queryKey: ["holidays", ys],
    staleTime: 24 * 60 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
    retry: false,
    queryFn: async () => {
      const lists = await Promise.all(ys.map((y) => loadYear(y).catch(() => [])));
      return new Map<string, Holiday>(lists.flat());
    },
  });
  return data ?? EMPTY;
}

const EMPTY = new Map<string, Holiday>();
