"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Send, CalendarRange } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, ListSkeleton } from "@/components/app/states";
import { useAppData } from "@/components/app/app-data";
import { useWeekItems } from "@/lib/client/note-items";
import {
  addDaysStr,
  buildWeekRows,
  isHandoff,
  itemForChild,
  talentMessage,
  weekStartOf,
  type WeekRow,
} from "@/lib/note-items";
import { lineShareUrl } from "@/lib/driver-notices";
import { useCoarsePointer } from "@/lib/client/use-coarse-pointer";
import { AckBox, KindBadge } from "@/components/calendar/note-items-ui";
import { taipeiTodayStr } from "@/lib/date";
import { cn } from "@/lib/utils";

const WD = ["一", "二", "三", "四", "五", "六", "日"];
const md = (ds: string) => `${Number(ds.slice(5, 7))}/${Number(ds.slice(8, 10))}`;

/**
 * 本週整理（老闆 12/10）：每個小孩一張表，列＝科目／才藝、欄＝週一到週日；
 * 下面列週末要檢查的、本週交接；才藝那列可以把這週練習整理成一段傳給才藝老師。
 * 資料來自老師回饋整理出的學習項目（0044）。spec：docs/specs/老師回饋-交接清單與週整理.md
 */
export function WeekView() {
  const today = taipeiTodayStr();
  const [start, setStart] = useState(() => weekStartOf(today));
  const end = addDaysStr(start, 6);
  const days = Array.from({ length: 7 }, (_, i) => addDaysStr(start, i));
  const { data, isLoading } = useWeekItems(start, end);
  const { calendars } = useAppData();
  const parentCals = new Set(
    calendars.filter((c) => c.effectiveRole === "owner" || c.effectiveRole === "editor").map((c) => c.id),
  );
  const [pick, setPick] = useState<string | null>(null);
  const children = data?.children ?? [];
  const childId = pick && children.some((c) => c.id === pick) ? pick : (children[0]?.id ?? null);
  const childName = children.find((c) => c.id === childId)?.name ?? "";
  const items = data?.items ?? [];
  const rows = childId ? buildWeekRows(items, childId) : [];
  const hand = items.filter((i) => isHandoff(i.kind) && (!childId || itemForChild(i, childId)));
  const weekend = hand.filter((i) => i.weekend_check);
  const thisWeek = start === weekStartOf(today);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" onClick={() => setStart(addDaysStr(start, -7))} aria-label="上一週">
          <ChevronLeft className="size-4" />
        </Button>
        <Button variant="outline" onClick={() => setStart(weekStartOf(today))} disabled={thisWeek}>
          本週
        </Button>
        <Button variant="outline" size="icon" onClick={() => setStart(addDaysStr(start, 7))} aria-label="下一週">
          <ChevronRight className="size-4" />
        </Button>
        <span className="ml-1 text-lg font-semibold">
          {md(start)}–{md(end)}
        </span>
      </div>

      {isLoading ? (
        <ListSkeleton rows={4} />
      ) : children.length === 0 ? (
        <EmptyState
          icon={CalendarRange}
          title="這週還沒有整理好的學習紀錄"
          description="老師在到班或上課的「回饋與筆記」送出回饋時，系統會整理出學習項目，出現在這裡。"
        />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2 print:hidden">
            {children.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setPick(c.id)}
                aria-pressed={c.id === childId}
                className={cn(
                  "rounded-full border px-4 py-1.5 text-sm font-medium transition",
                  c.id === childId ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
                )}
              >
                {c.name}
              </button>
            ))}
          </div>

          <h2 className="mb-2 text-base font-semibold">
            {childName}　{md(start)}–{md(end)}
          </h2>
          {rows.length === 0 ? (
            <p className="mb-4 text-sm text-muted-foreground">{childName}這週還沒有學習紀錄。</p>
          ) : (
            <div className="mb-4 overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[640px] border-collapse text-sm">
                <thead>
                  <tr className="bg-muted/50">
                    <th className="w-24 border-b px-2 py-1.5 text-left font-medium" />
                    {days.map((d, i) => (
                      <th
                        key={d}
                        className={cn(
                          "border-b border-l px-2 py-1.5 text-center text-xs font-medium",
                          d === today && "bg-primary/10 text-primary",
                        )}
                      >
                        {WD[i]} {md(d)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} className={cn(r.kind === "talent" && "bg-violet-50/60 dark:bg-violet-950/20")}>
                      <td className="border-b px-2 py-1.5 align-top">
                        <span className="font-semibold">
                          {r.kind === "talent" && "🎹 "}
                          {r.subject}
                        </span>
                        {r.kind === "talent" && <TalentShare childName={childName} row={r} />}
                      </td>
                      {days.map((d) => (
                        <td key={d} className="border-b border-l px-1.5 py-1.5 align-top text-xs">
                          {(r.byDay.get(d) ?? []).map((t, i) => (
                            <p key={i}>{r.kind === "talent" && t === "練習" ? "✓" : t}</p>
                          ))}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <section className="rounded-lg border bg-card p-3">
              <h3 className="mb-1.5 text-sm font-semibold">📌 週末要檢查</h3>
              {weekend.length === 0 ? (
                <p className="text-sm text-muted-foreground">沒有。</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {weekend.map((i) => (
                    <li key={i.id}>
                      {i.content}
                      <span className="ml-1 text-xs text-muted-foreground">（{md(i.item_date)} 交接）</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="rounded-lg border bg-card p-3">
              <h3 className="mb-1.5 text-sm font-semibold">
                📋 本週交接 {hand.length} 項
                {hand.some((i) => !i.acked_at) && (
                  <span className="ml-1 text-destructive">（{hand.filter((i) => !i.acked_at).length} 項還沒勾）</span>
                )}
              </h3>
              {hand.length === 0 ? (
                <p className="text-sm text-muted-foreground">沒有。</p>
              ) : (
                <div className="space-y-1">
                  {hand.map((i) => (
                    <div key={i.id} className="flex items-center gap-2 text-sm">
                      <KindBadge kind={i.kind} />
                      <span className="min-w-0 flex-1">
                        {i.content}
                        <span className="ml-1 text-xs text-muted-foreground">{md(i.item_date)}</span>
                      </span>
                      <AckBox item={i} canAck={parentCals.has(i.calendarId)} />
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

/** 才藝練習整理成一段，用 LINE 傳給才藝老師（手機）或複製（電腦） */
function TalentShare({ childName, row }: { childName: string; row: WeekRow }) {
  const coarse = useCoarsePointer();
  const text = talentMessage(childName, row);
  return coarse ? (
    <a
      href={lineShareUrl(text)}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-1 flex items-center gap-1 text-xs text-primary hover:underline print:hidden"
    >
      <Send className="size-3" />
      傳給{row.subject}老師
    </a>
  ) : (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast.success(`已複製，貼到 LINE 給${row.subject}老師`);
        } catch {
          toast.error("複製失敗");
        }
      }}
      className="mt-1 flex items-center gap-1 text-left text-xs text-primary hover:underline print:hidden"
    >
      <Copy className="size-3" />
      複製給{row.subject}老師
    </button>
  );
}
