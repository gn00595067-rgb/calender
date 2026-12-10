"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { conflictGroups } from "@/lib/calendar-utils";
import { CONFLICT_COLOR } from "@/lib/constants";
import { D } from "@/lib/date";
import type { CalEvent } from "@/lib/client/events";

/**
 * 「N 筆衝突」標籤：點開列出哪幾筆時間重疊（依日期分組），點一筆打開詳情。
 * 同事 12/10：標籤點了沒反應、月曆上也找不到哪裡衝突（可能在畫面外的週）。
 */
export function ConflictBadge({
  events,
  onSelect,
  size = "sm",
}: {
  events: CalEvent[];
  onSelect: (e: CalEvent) => void;
  size?: "sm" | "md";
}) {
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => conflictGroups(events), [events]);
  const count = groups.reduce((n, g) => n + g.length, 0);
  if (count === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={
            "inline-flex items-center gap-1 rounded-full font-medium text-white touch:px-3 touch:py-1.5 touch:text-sm " +
            (size === "md" ? "px-3 py-1.5 text-sm" : "px-2 py-1 text-xs")
          }
          style={{ backgroundColor: CONFLICT_COLOR }}
        >
          <AlertTriangle className="size-3.5" />
          {count} 筆衝突
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[70vh] w-80 overflow-y-auto">
        <div>
          <p className="font-semibold">時間重疊的行程</p>
          <p className="text-xs text-muted-foreground">點一筆可查看或改時間；整日行程和準備事項不算衝突。</p>
        </div>
        {groups.map((g) => (
          <div key={g[0].id} className="rounded-md border p-1.5">
            <p className="px-1 pb-1 text-xs font-semibold" style={{ color: CONFLICT_COLOR }}>
              {D.dateShort(g[0].starts_at)}（{D.weekday(g[0].starts_at)}）
            </p>
            {g.map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onSelect(e);
                }}
                className="flex w-full items-center gap-2 rounded px-1 py-1.5 text-left hover:bg-muted touch:py-2.5"
              >
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {D.time(e.starts_at)}–{D.time(e.ends_at)}
                </span>
                <span className="min-w-0 flex-1 truncate">{e.title}</span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
