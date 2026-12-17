"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarClock } from "lucide-react";
import { cn } from "@/lib/utils";
import { APP_NAME } from "@/lib/constants";
import {
  MAIN_NAV,
  SETTINGS_NAV,
  PROPOSE_NAV,
  PROPOSALS_NAV,
  BOOK_DRIVER_NAV,
  MY_WORK_NAV,
  WEEKLY_FREE_NAV,
  TASKS_NAV,
  MY_TASKS_NAV,
  TUTOR_MAIN_HREFS,
  TUTOR_SETTINGS_HREFS,
} from "./nav";
import { useAppData } from "./app-data";
import { useIncomingProposals } from "@/lib/client/proposals";
import { useUnseenCount } from "@/lib/client/activity";
import { useUnseenTaskCount } from "@/lib/client/tasks";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { me, calendars } = useAppData();
  // 待審核數字（只有分享過「只看空檔」的人才查）
  const { data: incoming } = useIncomingProposals(me.reviewsProposals ? me.id : "");
  const pendingCount = me.reviewsProposals ? (incoming?.pending.length ?? 0) : 0;
  // 新增紀錄的未讀數字（別人新增／修改的行程、寫的回饋）
  const { data: unseen = 0 } = useUnseenCount(me.id);
  // 只有「只看空檔」身分（秘書：沒有任何看得到內容的分類）：選單只留幫排行程和手機通知
  const onlyPropose = me.canPropose && calendars.length === 0;
  // 家庭老師：沒有自己的分類、被分享的全是「老師」身分 → 只列用得到的頁
  const tutorOnly =
    calendars.length > 0 && calendars.every((c) => !c.isOwned && c.effectiveRole === "scheduler");
  // 只有「用車預約」身分（公司財務人員）：選單只留預約用車
  const onlyBook = me.canBook && !me.canPropose && calendars.length === 0;
  // 交辦事項（0047）：有自己分類的人可以交辦；員工帳號看「交辦給我」
  const ownsCalendars = calendars.some((c) => c.isOwned);
  const { data: unseenTasks = 0 } = useUnseenTaskCount(ownsCalendars ? me.id : null);
  const staffNav = me.isStaff ? [MY_TASKS_NAV, MY_WORK_NAV] : [];
  const main = onlyBook
    ? [BOOK_DRIVER_NAV, ...staffNav]
    : onlyPropose
    ? [PROPOSE_NAV, WEEKLY_FREE_NAV, ...(me.canBook ? [BOOK_DRIVER_NAV] : []), ...staffNav]
    : [
        ...staffNav,
        ...(me.canPropose ? [PROPOSE_NAV] : []),
        ...(me.canBook ? [BOOK_DRIVER_NAV] : []),
        MAIN_NAV[0],
        ...(ownsCalendars ? [TASKS_NAV] : []),
        ...(me.reviewsProposals ? [PROPOSALS_NAV] : []),
        ...MAIN_NAV.slice(1),
      ]
        .filter(
          (n) =>
            !tutorOnly ||
            n === MY_WORK_NAV ||
            n === MY_TASKS_NAV ||
            n === PROPOSE_NAV ||
            n === BOOK_DRIVER_NAV ||
            TUTOR_MAIN_HREFS.has(n.href),
        )
        // 家庭老師打開家教填報只看得到週課表，選單直接叫週課表
        .map((n) => (tutorOnly && n.href === "/tutoring" ? { ...n, label: "週課表（預排）" } : n));
  // 用車預約的人收不到任何推播（預約的提醒只推給分類擁有者），不列手機通知
  const settings = onlyBook
    ? []
    : onlyPropose
    ? SETTINGS_NAV.filter((n) => n.href === "/settings/notifications")
    : tutorOnly
      ? SETTINGS_NAV.filter((n) => TUTOR_SETTINGS_HREFS.has(n.href))
      : SETTINGS_NAV;
  const render = (items: typeof MAIN_NAV) =>
    items.map((item) => {
      const active =
        pathname === item.href || pathname.startsWith(item.href + "/");
      return (
        <Link
          key={item.href}
          href={item.href}
          // 頁面都是即時資料、預載拿不到內容，只會在開頁時同時打十幾支查詢跟行程搶資料庫
          prefetch={false}
          onClick={onNavigate}
          className={cn(
            "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors touch:py-2.5",
            active
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <item.icon className="size-4 shrink-0" />
          {item.label}
          {item.href === PROPOSALS_NAV.href && pendingCount > 0 && (
            <span className="ml-auto rounded-full bg-destructive px-1.5 text-xs leading-5 text-white">
              {pendingCount}
            </span>
          )}
          {item.href === TASKS_NAV.href && unseenTasks > 0 && (
            <span className="ml-auto rounded-full bg-destructive px-1.5 text-xs leading-5 text-white">
              {unseenTasks > 99 ? "99+" : unseenTasks}
            </span>
          )}
          {item.href === "/recent" && unseen > 0 && (
            <span className="ml-auto rounded-full bg-destructive px-1.5 text-xs leading-5 text-white">
              {unseen > 99 ? "99+" : unseen}
            </span>
          )}
        </Link>
      );
    });

  return (
    <nav className="space-y-1">
      {render(main)}
      {settings.length > 0 && (
        <div className="px-3 pt-4 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground/70">
          設定
        </div>
      )}
      {render(settings)}
    </nav>
  );
}

function CalendarToggle({
  id,
  name,
  color,
  visible,
  onToggle,
  badge,
}: {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  onToggle: () => void;
  badge?: string;
}) {
  return (
    <label
      htmlFor={`cal-${id}`}
      className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-accent touch:py-2.5"
    >
      <Checkbox
        id={`cal-${id}`}
        checked={visible}
        onCheckedChange={onToggle}
        aria-label={`顯示或隱藏 ${name}`}
      />
      <span
        className="size-3 shrink-0 rounded-[3px]"
        style={{ backgroundColor: color }}
        aria-hidden
      />
      <span
        className={cn("flex-1 truncate", !visible && "text-muted-foreground line-through")}
      >
        {name}
      </span>
      {badge && (
        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {badge}
        </span>
      )}
    </label>
  );
}

export function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { ownedCalendars, sharedCalendars, isVisible, toggleVisible, setAllVisible, me, calendars } =
    useAppData();
  // 只看空檔的秘書、用車預約的人沒有分類可切換，不顯示「我的分類」
  const onlyPropose = (me.canPropose || me.canBook) && calendars.length === 0;

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-4">
      <Link href="/calendar" onClick={onNavigate} className="flex items-center gap-2 px-1">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <CalendarClock className="size-5" />
        </span>
        <span className="text-lg font-bold">{APP_NAME}</span>
      </Link>

      <NavLinks onNavigate={onNavigate} />

      <div className={onlyPropose ? "hidden" : undefined}>
        <div className="flex items-center justify-between px-2 pb-1">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground/70">
            我的分類
          </span>
          <div className="flex gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-[11px] touch:h-9 touch:px-3 touch:text-xs"
              onClick={() => setAllVisible(true)}
            >
              全顯
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-[11px] touch:h-9 touch:px-3 touch:text-xs"
              onClick={() => setAllVisible(false)}
            >
              全隱
            </Button>
          </div>
        </div>
        <div className="space-y-0.5">
          {ownedCalendars.map((c) => (
            <CalendarToggle
              key={c.id}
              id={c.id}
              name={c.name}
              color={c.color}
              visible={isVisible(c.id)}
              onToggle={() => toggleVisible(c.id)}
            />
          ))}
          {ownedCalendars.length === 0 && (
            <p className="px-2 py-1 text-xs text-muted-foreground">尚無分類</p>
          )}
        </div>
      </div>

      {sharedCalendars.length > 0 && (
        <div>
          <div className="px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground/70">
            與我分享
          </div>
          <div className="space-y-0.5">
            {sharedCalendars.map((c) => (
              <CalendarToggle
                key={c.id}
                id={c.id}
                name={c.name}
                color={c.color}
                visible={isVisible(c.id)}
                onToggle={() => toggleVisible(c.id)}
                badge={
                  c.effectiveRole === "editor"
                    ? "編輯"
                    : c.effectiveRole === "contributor"
                      ? "協作"
                      : c.effectiveRole === "scheduler"
                        ? "老師"
                        : c.effectiveRole === "keyer"
                          ? "代登"
                          : "檢視"
                }
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
