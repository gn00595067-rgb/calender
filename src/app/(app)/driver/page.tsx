"use client";

import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { EventModal } from "@/components/calendar/event-modal";
import { EventDetailDialog } from "@/components/calendar/event-detail-dialog";
import { can } from "@/lib/permissions";
import type { CalEvent } from "@/lib/client/events";
import { toast } from "sonner";
import { Car, Copy, MessageCircle, Printer } from "lucide-react";
import { lineShareUrl } from "@/lib/driver-notices";
import { useCoarsePointer } from "@/lib/client/use-coarse-pointer";
import { PageHeader } from "@/components/app/page-header";
import { EmptyState, ListSkeleton } from "@/components/app/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useAppData } from "@/components/app/app-data";
import { PasteTripsDialog } from "@/components/driver/paste-trips-dialog";
import { fetchEventsInRange } from "@/lib/client/events";
import {
  taipeiDateEndExclusiveUtcISO,
  taipeiDateStartUtcISO,
  taipeiTodayStr,
} from "@/lib/date";
import {
  dayLabel,
  driverLegs,
  driverScheduleText,
  groupLegsByDay,
  legForwardText,
  legKey,
  legLine,
  type DriverLeg,
} from "@/lib/driver";
import { cn } from "@/lib/utils";

type Preset = "7" | "14" | "month" | "custom";

const PRESETS: { value: Preset; label: string }[] = [
  { value: "7", label: "未來 7 天" },
  { value: "14", label: "未來 14 天" },
  { value: "month", label: "本月" },
  { value: "custom", label: "自訂" },
];

/** yyyy-MM-dd 加 n 天 */
function addDaysStr(ds: string, n: number): string {
  const d = new Date(`${ds}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function monthEndStr(ds: string): string {
  const [y, m] = ds.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ds.slice(0, 7)}-${String(last).padStart(2, "0")}`;
}

/**
 * 司機行程：把區間內「需要司機」的行程整理成時間表，
 * 一鍵複製貼到 LINE，或列印／存 PDF 給司機。
 */
export default function DriverSchedulePage() {
  return (
    <Suspense fallback={<ListSkeleton rows={4} />}>
      <DriverSchedule />
    </Suspense>
  );
}

function DriverSchedule() {
  const { calendars, me, calendarById } = useAppData();
  // 點一趟直接改那筆行程（Elsa 12/4：不用再切到行事曆找）；沒權限改的只看詳情
  const [editing, setEditing] = useState<CalEvent | null>(null);
  const [detail, setDetail] = useState<CalEvent | null>(null);
  const today = taipeiTodayStr();
  const [preset, setPreset] = useState<Preset>("7");
  const [customStart, setCustomStart] = useState(today);
  const [customEnd, setCustomEnd] = useState(addDaysStr(today, 6));
  // 不想讓司機知道行程內容（如看醫生）時可關掉
  // 預設不給事由（Elsa 11/19：司機只需要點到點與時間）
  const [showTitle, setShowTitle] = useState(false);
  // 只看自己登錄的（Elsa 12/3：Phoenix 要看她排了哪些需要司機的小孩行程）
  const [onlyMine, setOnlyMine] = useState(false);
  // Peggy 車上守則：目的地上車再講（機場、高鐵例外）；預設照守則
  const [hideDest, setHideDest] = useState(true);
  // 推播「這趟可以傳給司機了」點進來：網址帶 ?leg=，那一趟標出來並捲過去
  const focusLeg = useSearchParams().get("leg");
  // 手機直接開 LINE 選司機（12/9：比分享選單少一步）、電腦複製；按鈕字照實寫，不要讓人以為按了就直接送到司機（12/7 回饋）
  const touch = useCoarsePointer();

  const { start, end } = useMemo(() => {
    if (preset === "7") return { start: today, end: addDaysStr(today, 6) };
    if (preset === "14") return { start: today, end: addDaysStr(today, 13) };
    if (preset === "month") return { start: today, end: monthEndStr(today) };
    return customStart <= customEnd
      ? { start: customStart, end: customEnd }
      : { start: customEnd, end: customStart };
  }, [preset, today, customStart, customEnd]);

  // 全部可存取分類（不受行事曆顯示篩選影響，避免藏起來的分類漏交代）
  const ids = useMemo(() => calendars.map((c) => c.id).sort(), [calendars]);
  const { data: events = [], isLoading, refetch } = useQuery({
    queryKey: ["driver-schedule", start, end, ids],
    enabled: ids.length > 0,
    queryFn: () =>
      fetchEventsInRange(
        taipeiDateStartUtcISO(start),
        taipeiDateEndExclusiveUtcISO(end),
        ids,
      ),
  });

  const startIso = taipeiDateStartUtcISO(start);
  const endIso = taipeiDateEndExclusiveUtcISO(end);
  const legs = events
    .filter((e) => e.driver && (!onlyMine || e.creator_id === me.id))
    .flatMap(driverLegs)
    // 只列上車時間落在區間內的趟次（跨區間行程的另一趟不重複列）
    .filter((l) => l.at >= startIso && l.at < endIso);
  const groups = groupLegsByDay(legs);
  const rangeLabel = `${dayLabel(startIso)}～${dayLabel(
    new Date(new Date(endIso).getTime() - 1).toISOString(),
  )}`;
  const text = driverScheduleText(legs, rangeLabel, showTitle, hideDest);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("已複製，可直接貼到 LINE 給司機");
    } catch {
      toast.error("複製失敗，請改用列印或手動選取文字");
    }
  };

  // 一趟一趟傳（Peggy 12/7）：電腦直接複製（秘書 12/7：電腦的分享選單只有 mail，沒有 LINE）；手機走 LINE 連結
  const forward = async (l: DriverLeg) => {
    const t = legForwardText(l);
    try {
      await navigator.clipboard.writeText(t);
      toast.success("已複製，還沒送出：請到 LINE 貼給司機", { description: t });
    } catch {
      toast.error("複製失敗，請手動選取文字", { description: t });
    }
  };

  const print = () => {
    const w = window.open("", "_blank");
    if (!w) {
      toast.error("瀏覽器擋住了彈出視窗，請允許後再試");
      return;
    }
    w.document.write(printHtml(text));
    w.document.close();
    w.focus();
    w.print();
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="司機行程"
        description="整理需要司機接送的行程，一鍵複製貼到 LINE，或列印給司機。"
        actions={
          <div className="flex flex-wrap gap-2">
            <PasteTripsDialog
              onSaved={(d) => {
                // 存完直接看那一天，對一下就能複製給司機
                setPreset("custom");
                setCustomStart(d);
                setCustomEnd(d);
              }}
            />
            <Button variant="outline" onClick={print} disabled={legs.length === 0}>
              <Printer className="size-4" />
              列印／PDF
            </Button>
            <Button onClick={copy} disabled={legs.length === 0}>
              <Copy className="size-4" />
              複製文字
            </Button>
          </div>
        }
      />

      <div className="mb-4 space-y-3 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="期間">
          {PRESETS.map((p) => (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={preset === p.value}
              onClick={() => setPreset(p.value)}
              className={cn(
                "rounded-full border px-3 py-1 text-sm transition touch:py-2",
                preset === p.value
                  ? "border-primary bg-primary text-primary-foreground"
                  : "hover:bg-accent",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        {preset === "custom" && (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">開始</Label>
              <Input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">結束</Label>
              <Input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
              />
            </div>
          </div>
        )}
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={showTitle} onCheckedChange={(c) => setShowTitle(!!c)} />
          顯示行程名稱
          <span className="text-xs text-muted-foreground">（不想讓司機知道內容時可關掉）</span>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={hideDest} onCheckedChange={(c) => setHideDest(!!c)} />
          去程目的地上車再講
          <span className="text-xs text-muted-foreground">（來回的回程寫「去程下車處」；機場、高鐵、司機自己的事照樣寫）</span>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={onlyMine} onCheckedChange={(c) => setOnlyMine(!!c)} />
          只看我登錄的
        </label>
      </div>

      {(() => {
        const l = legs.find((x) => legKey(x) === focusLeg);
        if (!l) return null;
        return (
          <div className="mb-4 space-y-2 rounded-xl border-2 border-primary bg-primary/5 p-3">
            <p className="text-xs text-muted-foreground">這一趟要給司機的內容：</p>
            <p className="text-base font-medium">{legForwardText(l)}</p>
            {touch ? (
              <Button asChild className="w-full bg-[#06C755] text-white hover:bg-[#05b34c]">
                <a href={lineShareUrl(legForwardText(l))} target="_blank" rel="noopener noreferrer">
                  <MessageCircle className="size-4" />
                  用 LINE 傳（選司機）
                </a>
              </Button>
            ) : (
              <Button className="w-full" onClick={() => forward(l)}>
                <Copy className="size-4" />
                複製這段文字
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              {touch
                ? "按了會打開 LINE，要自己選司機、再按送出；系統不會直接傳給司機。"
                : "按了只會複製，不會送出；請到 LINE 貼給司機。"}
            </p>
          </div>
        );
      })()}

      {isLoading ? (
        <ListSkeleton rows={4} />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={Car}
          title="這段期間沒有需要接送的行程"
          description="在新增／編輯行程時打開「需要司機接送」，就會出現在這裡。"
        />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {rangeLabel}，共 {legs.length} 趟　<span className="text-xs">點一趟可以直接修改；右邊「{touch ? "LINE" : "複製"}」是給司機的一句話：只有接人時間與地點，目的地上車再講（機場、高鐵、司機自己的事例外）；不會自動送出</span>
          </p>
          {groups.map((g) => (
            <section key={g.day}>
              <h2 className="mb-1.5 text-sm font-semibold">{g.label}</h2>
              <ul className="divide-y rounded-xl border bg-card">
                {g.legs.map((l) => (
                  <li
                    key={legKey(l)}
                    ref={(el) => {
                      if (el && focusLeg === legKey(l)) el.scrollIntoView({ block: "center" });
                    }}
                    className={cn(
                      "flex items-stretch",
                      focusLeg === legKey(l) && "bg-primary/10 ring-2 ring-primary ring-inset",
                    )}
                  >
                    <button
                      type="button"
                      title="點一下修改這筆行程"
                      onClick={() => {
                        const ev = events.find((e) => e.id === l.eventId);
                        if (!ev) return;
                        const role = calendarById.get(ev.calendar_id)?.effectiveRole ?? "viewer";
                        if (can.editEvent(role)) setEditing(ev);
                        else setDetail(ev);
                      }}
                      className="min-w-0 flex-1 px-3 py-2 text-left text-sm transition hover:bg-accent touch:py-3"
                    >
                      {legLine(l, showTitle, hideDest)}
                    </button>
                    {touch ? (
                      <a
                        href={lineShareUrl(legForwardText(l))}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`用 LINE 傳這一趟：${legForwardText(l)}`}
                        className="flex shrink-0 items-center gap-1 border-l px-3 text-xs font-medium text-[#06C755] transition hover:bg-accent"
                      >
                        <MessageCircle className="size-4" />
                        LINE
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => forward(l)}
                        title={`複製這一趟：${legForwardText(l)}`}
                        className="flex shrink-0 items-center gap-1 border-l px-3 text-xs text-primary transition hover:bg-accent"
                      >
                        <Copy className="size-4" />
                        複製
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <EventModal
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        mode="edit"
        event={editing ?? undefined}
        onSaved={() => refetch()}
      />
      <EventDetailDialog
        open={!!detail}
        onOpenChange={(o) => !o && setDetail(null)}
        event={detail}
        onEdit={() => {
          setEditing(detail);
          setDetail(null);
        }}
        onChanged={() => refetch()}
      />
    </div>
  );
}

/** 列印用的極簡頁面：只印時間表文字 */
function printHtml(text: string): string {
  const esc = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>司機行程</title>
<style>body{font-family:system-ui,"Noto Sans TC",sans-serif;font-size:16px;line-height:1.8;padding:24px;white-space:pre-wrap}</style>
</head><body>${esc}</body></html>`;
}
