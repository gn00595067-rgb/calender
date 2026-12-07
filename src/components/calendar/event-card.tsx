"use client";

import { Star, MessageSquare, Car, ClipboardCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { D, twd } from "@/lib/date";
import { eventStyle, chipStyle, displayTitle, proposalStyle, splitPrepTitle } from "./event-visuals";
import { useAppData } from "@/components/app/app-data";
import { can } from "@/lib/permissions";
import type { CalEvent } from "@/lib/client/events";

/** 是否對此行程顯示「未讀回饋」紅點：有他人回饋且我具編輯權（owner/editor 審閱用） */
function useUnreadDot(event: CalEvent): boolean {
  const { me, calendarById } = useAppData();
  const role = calendarById.get(event.calendar_id)?.effectiveRole ?? "viewer";
  return (
    can.editEvent(role) &&
    event.noteAuthorIds.some((a) => a !== me.id)
  );
}

/** 組出卡片第二行：地點 · 人物 · 金額 */
export function secondLine(event: CalEvent): string {
  const parts: string[] = [];
  if (event.location) parts.push(event.location);
  if (event.contactNames.length) parts.push(event.contactNames.join("、"));
  const sum = event.finance.reduce(
    (acc, f) => acc + (f.direction === "expense" ? f.amount : -f.amount),
    0,
  );
  if (event.finance.length) {
    const total = event.finance.reduce((a, f) => a + f.amount, 0);
    const dir = sum >= 0 ? "支" : "收";
    const lesson = event.finance.find((f) => f.lesson_label)?.lesson_label;
    // 月薪制的課每堂為 0：只顯示上課形式，不顯示「支 NT$0」
    if (total === 0 && lesson) parts.push(lesson);
    else parts.push(`${lesson ? `${lesson} ` : ""}${dir} ${twd(total)}`);
  }
  return parts.join(" · ");
}

function timeLabel(event: CalEvent): string {
  if (event.all_day) return "整日";
  return D.time(event.starts_at);
}

/** 兩行卡片：agenda / 總覽 / 搜尋通用 */
export function EventTwoLineCard({
  event,
  color,
  conflict = false,
  onClick,
  emphasize = false,
}: {
  event: CalEvent;
  color: string;
  conflict?: boolean;
  onClick?: () => void;
  emphasize?: boolean;
}) {
  const line2 = secondLine(event);
  const big = emphasize || event.is_important;
  const unread = useUnreadDot(event);
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ ...eventStyle(color, conflict), ...(event.proposal ? proposalStyle(color) : {}) }}
      className={cn(
        "flex w-full items-start gap-2 rounded-md px-2.5 py-1.5 text-left transition hover:brightness-95 touch:py-2.5",
        big && "py-2",
      )}
    >
      {event.is_important && (
        <Star className="mt-0.5 size-4 shrink-0 fill-amber-400 text-amber-500" />
      )}
      <div className="min-w-0 flex-1">
        <div className={cn("flex items-baseline gap-2", big ? "text-[15px]" : "text-sm")}>
          <span className="font-bold tabular-nums">{timeLabel(event)}</span>
          <span className="truncate font-medium">{event.title}</span>
          {event.driver && (
            <Car className="size-3.5 shrink-0 text-muted-foreground" aria-label="需要司機" />
          )}
          {unread && (
            <span
              className="size-2 shrink-0 rounded-full bg-red-600"
              aria-label="有新回饋"
              title="有新回饋"
            />
          )}
          {event.noteCount > 0 && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
              <MessageSquare className="size-3" />
              {event.noteCount}
            </span>
          )}
        </div>
        {line2 && (
          <div className="truncate text-xs text-muted-foreground">{line2}</div>
        )}
      </div>
    </button>
  );
}

/**
 * 月視圖跨日橫條（像 Google 日曆一條槓橫跨多天）。
 * 跨週時切成多段：從上週延續過來的段左側不圓角、延續到下週的段右側不圓角。
 */
export function MonthSpanBar({
  event,
  color,
  conflict = false,
  showTime,
  continuesBefore,
  continuesAfter,
  onClick,
}: {
  event: CalEvent;
  color: string;
  conflict?: boolean;
  /** 只有開始那段顯示開始時間 */
  showTime: boolean;
  continuesBefore: boolean;
  continuesAfter: boolean;
  onClick?: () => void;
}) {
  const unread = useUnreadDot(event);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      style={{
        ...chipStyle(color, conflict),
        ...(event.proposal ? proposalStyle(color) : {}),
        ...(continuesBefore ? { borderLeftWidth: 0 } : {}),
      }}
      className={cn(
        "flex w-full items-center gap-1 truncate rounded px-1 py-0.5 text-left text-[11px] leading-tight font-medium hover:brightness-95 touch:gap-1.5 touch:px-1.5 touch:py-2 touch:text-xs",
        continuesBefore && "rounded-l-none",
        continuesAfter && "rounded-r-none",
      )}
    >
      {continuesBefore && <span className="shrink-0 text-muted-foreground">‹</span>}
      {event.is_important && <Star className="size-2.5 shrink-0 fill-amber-400 text-amber-500" />}
      {showTime && !event.all_day && (
        <span className="shrink-0 font-semibold tabular-nums" style={{ color }}>
          {D.time(event.starts_at)}
        </span>
      )}
      <span className="truncate">{event.title}</span>
      {event.driver && <Car className="size-3 shrink-0 text-muted-foreground" aria-label="需要司機" />}
      {unread && <span className="size-1.5 shrink-0 rounded-full bg-red-600" />}
      {continuesAfter && <span className="ml-auto shrink-0 text-muted-foreground">›</span>}
    </button>
  );
}

/** 月視圖單行 chip */
export function MonthChip({
  event,
  color,
  conflict = false,
  onClick,
}: {
  event: CalEvent;
  color: string;
  conflict?: boolean;
  onClick?: () => void;
}) {
  const unread = useUnreadDot(event);
  const { prep, text } = splitPrepTitle(
    event.all_day ? event.title : displayTitle(event.title, D.time(event.starts_at)),
  );
  return (
    <button
      type="button"
      title={event.title}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      style={{ ...chipStyle(color, conflict), ...(event.proposal ? proposalStyle(color) : {}) }}
      // 手機（窄格）：不顯示開始時間、標題可兩行——格子只有約 50px，放了時間就看不到標題
      className="flex w-full items-center gap-1 truncate rounded px-1 py-0.5 text-left text-[11px] leading-tight hover:brightness-95 touch:gap-1.5 touch:px-1.5 touch:py-2 touch:text-xs max-sm:items-start max-sm:gap-0.5 max-sm:px-0.5! max-sm:py-0.5! max-sm:text-[11px]! max-sm:whitespace-normal"
    >
      {event.is_important && <Star className="size-2.5 shrink-0 fill-amber-400 text-amber-500" />}
      {!event.all_day && (
        <span
          className="shrink-0 font-semibold tabular-nums max-sm:hidden"
          style={{ color }}
        >
          {D.time(event.starts_at)}
        </span>
      )}
      {prep && (
        <ClipboardCheck className="size-3 shrink-0 max-sm:mt-px" style={{ color }} aria-label="準備事項" />
      )}
      <span className="truncate max-sm:line-clamp-3 max-sm:whitespace-normal max-sm:break-all">
        {text}
      </span>
      {event.driver && (
        <Car className="size-3 shrink-0 text-muted-foreground max-sm:hidden" aria-label="需要司機" />
      )}
      {unread && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-red-600" />}
    </button>
  );
}
