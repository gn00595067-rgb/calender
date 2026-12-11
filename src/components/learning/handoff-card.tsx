"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, ClipboardList } from "lucide-react";
import { useAppData } from "@/components/app/app-data";
import { useHandoffInbox, type HandoffEntry } from "@/lib/client/note-items";
import { HANDOFF_KINDS, KIND_META } from "@/lib/note-items";
import { AckBox } from "@/components/calendar/note-items-ui";
import { taipeiTodayStr, D } from "@/lib/date";

/**
 * 今日交接卡（家長）：老師回饋整理出的交接項目，一項一項勾；全部勾完就收起。
 * 明早提醒排最前面。只顯示自己能勾的（擁有者／編輯者的分類）。
 * spec：docs/specs/老師回饋-交接清單與週整理.md
 */
export function HandoffCard() {
  const { calendars } = useAppData();
  const { data = [] } = useHandoffInbox();
  const [open, setOpen] = useState(true);
  const mine = new Set(
    calendars.filter((c) => c.effectiveRole === "owner" || c.effectiveRole === "editor").map((c) => c.id),
  );
  const items = data.filter((i) => mine.has(i.calendarId));
  const pendingCount = items.filter((i) => !i.acked_at).length;
  if (pendingCount === 0) return null;

  const today = taipeiTodayStr();
  const byKind = HANDOFF_KINDS.map((k) => ({ kind: k, rows: items.filter((i) => i.kind === k) })).filter(
    (g) => g.rows.length,
  );

  return (
    <div className="mb-4 rounded-xl border-2 border-orange-300 bg-orange-50/60 p-3 print:hidden dark:border-orange-800 dark:bg-orange-950/20">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 text-left"
      >
        <ClipboardList className="size-5 text-orange-600" />
        <span className="font-semibold">老師交接</span>
        <span className="rounded-full bg-orange-600 px-2 py-0.5 text-xs font-semibold text-white">
          {pendingCount} 項還沒勾
        </span>
        {open ? <ChevronDown className="ml-auto size-4" /> : <ChevronRight className="ml-auto size-4" />}
      </button>
      {open && (
        <div className="mt-2 space-y-2.5">
          {byKind.map((g) => (
            <div key={g.kind}>
              <p className="mb-1 text-xs font-semibold text-muted-foreground">
                {KIND_META[g.kind].emoji} {KIND_META[g.kind].label}
              </p>
              <div className="space-y-1">
                {g.rows.map((i) => (
                  <Row key={i.id} item={i} today={today} />
                ))}
              </div>
            </div>
          ))}
          <Link href="/learning?tab=week" className="inline-flex items-center text-xs text-primary hover:underline">
            本週整理
            <ChevronRight className="size-3.5" />
          </Link>
        </div>
      )}
    </div>
  );
}

function Row({ item, today }: { item: HandoffEntry; today: string }) {
  // 明早提醒：日期＝要帶的那天；其他：上課那天
  const when =
    item.kind === "bring"
      ? item.item_date === today
        ? "今天出門"
        : item.item_date > today
          ? "明天出門"
          : `${Number(item.item_date.slice(5, 7))}/${Number(item.item_date.slice(8, 10))} 出門`
      : D.dateShort(item.eventStart);
  return (
    <div className="flex items-center gap-2 rounded-md border bg-background px-2 py-1.5">
      <span className="min-w-0 flex-1 text-sm">
        {item.studentName && <span className="mr-1 font-semibold">{item.studentName}</span>}
        {item.content}
        {item.weekend_check && <span className="ml-1 text-xs text-violet-700 dark:text-violet-300">（週末檢查）</span>}
        <span className="ml-1.5 text-xs text-muted-foreground">{when}</span>
      </span>
      <AckBox item={item} canAck />
    </div>
  );
}
