"use client";

import type { AccessibleCalendar } from "@/types/domain";

/**
 * 分類選單的分組（代登行程 0046）：有「幫別人登」的分類時，跟自己的分清楚。
 * 同事 12/14：選了自己帳號的「公事」，以為是老闆的「公司」，老闆那邊看不到。
 * 新增行程表單、貼上訊息共用。
 */

/** 能幫別人登的分類（代登） */
export const keyerCalendarsOf = (cals: AccessibleCalendar[]) => cals.filter((c) => c.effectiveRole === "keyer");

/** 代登給誰（排前面）→ 其他被分享的 → 我自己的 */
export function calendarGroups(cals: AccessibleCalendar[]): { label: string; items: AccessibleCalendar[] }[] {
  const groups = new Map<string, AccessibleCalendar[]>();
  const add = (label: string, c: AccessibleCalendar) => groups.set(label, [...(groups.get(label) ?? []), c]);
  for (const c of cals.filter((x) => x.effectiveRole === "keyer")) add(`幫${c.ownerName ?? "對方"}登（對方看得到）`, c);
  for (const c of cals.filter((x) => !x.isOwned && x.effectiveRole !== "keyer")) add("被分享的分類", c);
  for (const c of cals.filter((x) => x.isOwned)) add("我自己的（只有我看得到）", c);
  return [...groups.entries()].map(([label, items]) => ({ label, items }));
}

/** 分類選單的一項：色點＋名稱；代登的分類標「代登」 */
export function CalendarOption({ c }: { c: AccessibleCalendar }) {
  return (
    <span className="flex items-center gap-2">
      <span className="size-2.5 rounded-full" style={{ backgroundColor: c.color }} />
      {c.name}
      {c.effectiveRole === "keyer" && (
        <span className="rounded bg-violet-100 px-1.5 text-[10px] font-semibold text-violet-800 dark:bg-violet-950 dark:text-violet-200">
          代登{c.ownerName ? `・${c.ownerName}` : ""}
        </span>
      )}
    </span>
  );
}

/** 有代登分類、卻選到自己帳號的分類 → 提醒對方看不到 */
export function OwnCalendarHint({
  cals,
  selectedId,
}: {
  cals: AccessibleCalendar[];
  selectedId: string;
}) {
  const keyer = keyerCalendarsOf(cals);
  const sel = cals.find((c) => c.id === selectedId);
  if (!keyer.length || !sel?.isOwned) return null;
  const who = keyer[0].ownerName ?? "對方";
  return (
    <p className="text-xs text-amber-700 dark:text-amber-400">
      這是你自己帳號的分類，{who}看不到；要幫{who}登，請選上面「代登」的分類。
    </p>
  );
}
