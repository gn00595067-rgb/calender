"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Loader2, Mic, Search, TriangleAlert } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useAppData } from "@/components/app/app-data";
import { useContacts } from "@/lib/client/lookups";
import { searchEvents } from "@/lib/client/search";
import { fetchEventsInRange, type CalEvent } from "@/lib/client/events";
import {
  deleteEventAction,
  quickUpdateEventAction,
  restoreQuickUpdateAction,
} from "@/lib/actions/events";
import { eventSentence, summaryFromEvents } from "@/lib/event-summary";
import { addMinutesToWall } from "@/lib/wall-time";
import { D, taipeiTodayStr, taipeiWallToUtcISO, utcToTaipeiWall } from "@/lib/date";
import { calendarDayHref } from "@/lib/calendar-utils";
import { can } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import type { EventDraft } from "@/components/calendar/event-modal";

/** 語音「修改／刪除」的解析結果（route.ts） */
export interface VoiceTargetRequest {
  intent: "modify" | "delete";
  transcript: string;
  query: string;
  rangeStart: string | null;
  rangeEnd: string | null;
  /** 原本那筆幾點（HH:mm）；關鍵字對不到時靠它從當天挑 */
  targetTime?: string | null;
  /** 限定星期幾（台北，0＝日）：「每週五的桌球」只列、只改星期五那幾筆 */
  weekday?: number | null;
  scope: "one" | "series";
  changes: {
    title: string | null;
    date: string | null;
    startTime: string | null;
    endTime: string | null;
    shiftMinutes: number | null;
    location: string | null;
  } | null;
}

/** 候選：同系列合成一個，anchor＝範圍內第一筆（刪除／修改「之後全部」從這筆算起） */
interface Candidate {
  key: string;
  anchor: CalEvent;
  /** 範圍內的同系列行程 */
  inRange: CalEvent[];
}

/**
 * 語音改／刪行程：依關鍵字＋日期範圍找出候選，使用者點選要哪一筆（重複行程可選只這次或之後全部），
 * 刪除在這裡直接確認；修改列出「原本 → 改成」按確定就存（只改時間、日期、地點、標題），
 * 要改其他欄位可「開表單細改」。不會在沒確認的情況下改動資料。spec：docs/specs/語音-修改與刪除行程.md
 */
export function VoiceTargetDialog({
  request,
  onClose,
  onEdit,
  onDone,
}: {
  request: VoiceTargetRequest | null;
  onClose: () => void;
  /** 修改：開編輯表單（event＝要改的那筆，draft＝要改的欄位） */
  onEdit: (event: CalEvent, draft: EventDraft) => void;
  onDone?: () => void;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const { calendars, calendarById } = useAppData();
  const { data: contacts = [] } = useContacts();
  const selfName = contacts.find((c) => c.is_self)?.name ?? null;
  const editableIds = calendars.filter((c) => can.editEvents(c.effectiveRole)).map((c) => c.id);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [scopePick, setScopePick] = useState<"one" | "series" | null>(null);
  const [pending, startTransition] = useTransition();

  // 沒講日期時只找今天以後的（要改／刪的通常是還沒發生的行程）
  const startDate = request?.rangeStart ?? taipeiTodayStr();
  const { data: results = { events: [] as CalEvent[], loose: null }, isLoading } = useQuery({
    queryKey: ["voice-target", request?.query, startDate, request?.rangeEnd, request?.targetTime, request?.weekday, editableIds],
    queryFn: () => findTargets(request!, editableIds, startDate),
    enabled: !!request && (!!request.query.trim() || !!request.rangeStart),
  });

  const candidates: Candidate[] = [];
  const byKey = new Map<string, Candidate>();
  for (const e of results.events) {
    const role = calendarById.get(e.calendar_id)?.effectiveRole ?? "viewer";
    if (!can.editEvent(role)) continue;
    const key = e.recurrence_group_id ?? e.id;
    const c = byKey.get(key);
    if (c) c.inRange.push(e);
    else {
      const nc = { key, anchor: e, inRange: [e] };
      byKey.set(key, nc);
      candidates.push(nc);
    }
  }
  const shown = candidates.slice(0, 8);
  const picked =
    shown.find((c) => c.key === pickedKey) ?? (shown.length === 1 ? shown[0] : null);
  const isSeries = !!picked?.anchor.recurrence_group_id;
  const scope = scopePick ?? request?.scope ?? "one";
  const isDelete = request?.intent === "delete";

  function close() {
    setPickedKey(null);
    setScopePick(null);
    onClose();
  }

  function doDelete() {
    if (!picked) return;
    const s = isSeries && scope === "series" ? "following" : "this";
    const sentence = eventSentence(
      summaryFromEvents(s === "following" ? picked.inRange : [picked.anchor], selfName),
    );
    startTransition(async () => {
      const res = await deleteEventAction(picked.anchor.id, s, request?.weekday ?? null);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(s === "following" ? "已刪除這次與之後全部" : "已刪除行程", {
        description: sentence,
        duration: 10000,
      });
      await qc.invalidateQueries({ queryKey: ["events"] });
      // 跳到被刪那天的日檢視，馬上看得到少了哪筆（Peggy：今天 10/31 刪 11/2，還要翻下個月才能檢查）
      router.push(calendarDayHref(utcToTaipeiWall(picked.anchor.starts_at).slice(0, 10)));
      onDone?.();
      close();
    });
  }

  const plan = picked && request && !isDelete ? planChange(picked.anchor, request.changes) : null;
  const editScope = isSeries && scope === "series" ? "following" : "this";
  // 改到的時段跟其他行程重疊（之後全部：每一筆都檢查）
  const movedSlots =
    plan && plan.timeChanged && picked && !picked.anchor.all_day
      ? (editScope === "following" ? picked.inRange : [picked.anchor]).map((e) => {
          const startWall =
            e.id === picked.anchor.id
              ? plan.startWall
              : `${utcToTaipeiWall(e.starts_at).slice(0, 10)}T${plan.startWall.slice(11)}`;
          const st = +new Date(taipeiWallToUtcISO(startWall));
          return { id: e.id, s: st, e: st + plan.durationMs };
        })
      : [];
  const { data: overlaps = [] } = useQuery({
    queryKey: ["voice-overlap", movedSlots.map((m) => `${m.id}@${m.s}-${m.e}`).join(",")],
    enabled: movedSlots.length > 0,
    queryFn: async () => {
      const lo = Math.min(...movedSlots.map((m) => m.s));
      const hi = Math.max(...movedSlots.map((m) => m.e));
      const found = await fetchEventsInRange(
        new Date(lo).toISOString(),
        new Date(hi).toISOString(),
        calendars.map((c) => c.id),
      );
      const mine = new Set(movedSlots.map((m) => m.id));
      return found.filter(
        (e) =>
          !e.all_day &&
          !mine.has(e.id) &&
          movedSlots.some((m) => +new Date(e.starts_at) < m.e && +new Date(e.ends_at) > m.s),
      );
    },
  });

  /** 舊流程：帶入編輯表單，自己改其他欄位再存 */
  function doEdit() {
    if (!picked || !request) return;
    const p = planChange(picked.anchor, request.changes);
    onEdit(picked.anchor, {
      title: request.changes?.title ?? undefined,
      location: request.changes?.location ?? undefined,
      startWall: p.startWall,
      endWall: p.endWall,
      scope: editScope,
      voice: { transcript: request.transcript, warnings: [], fromHabit: [], assumptions: [] },
    });
    close();
  }

  /** 直接改好：只動時間、日期、地點、標題；提示附「復原」 */
  function doQuick() {
    if (!picked || !request || !plan) return;
    const anchor = picked.anchor;
    startTransition(async () => {
      const res = await quickUpdateEventAction({
        id: anchor.id,
        scope: editScope,
        startWall: plan.startWall,
        endWall: plan.endWall,
        title: request.changes?.title?.trim() || null,
        location: request.changes?.location?.trim() || null,
        weekday: request.weekday ?? null,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      if (res.data.warning) toast.warning(res.data.warning, { duration: 10000 });
      const before = res.data.before;
      toast.success(
        editScope === "following" ? `已修改這次與之後全部（${before.length} 筆）` : "已修改行程",
        {
          description: plan.lines.map((l) => `${l.label}：${l.to}`).join("　"),
          duration: 12000,
          closeButton: true,
          action: {
            label: "復原",
            onClick: async () => {
              const r = await restoreQuickUpdateAction(before);
              if (!r.ok) return void toast.error(`復原失敗：${r.error}`);
              toast.success("已復原");
              await qc.invalidateQueries({ queryKey: ["events"] });
              router.refresh();
            },
          },
        },
      );
      await qc.invalidateQueries({ queryKey: ["events"] });
      // 跳到改好的那天，馬上核對
      router.push(calendarDayHref(plan.startWall.slice(0, 10)));
      onDone?.();
      close();
    });
  }

  const searchHref = `/search?q=${encodeURIComponent(request?.query ?? "")}${
    request?.rangeStart ? `&from=${request.rangeStart}` : ""
  }${request?.rangeEnd ? `&to=${request.rangeEnd}` : ""}`;

  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isDelete ? "要刪除哪一個行程？" : "要修改哪一個行程？"}</DialogTitle>
          <DialogDescription className="flex items-start gap-1.5">
            <Mic className="mt-0.5 size-3.5 shrink-0" />「{request?.transcript}」
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> 找行程中…
          </div>
        ) : shown.length === 0 || results.loose === "none" ? (
          <div className="space-y-3 py-2 text-sm">
            <p>
              找不到符合「{request?.query}」
              {request?.rangeStart ? `（${request.rangeStart}${request.rangeEnd ? ` ~ ${request.rangeEnd}` : " 之後"}）` : "（今天之後）"}
              的行程。
            </p>
            <Button variant="outline" onClick={() => { close(); router.push(searchHref); }}>
              <Search className="size-4" /> 到搜尋頁自己找
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            {results.loose ? (
              <p className="text-xs text-muted-foreground">
                找不到標題有「{request?.query}」的行程，下面是
                {results.loose === "time" ? `同一時間（${request?.targetTime}）` : "那段日期"}
                的行程，點選要{isDelete ? "刪除" : "修改"}的那一個：
              </p>
            ) : (
              shown.length > 1 && (
                <p className="text-xs text-muted-foreground">找到 {shown.length} 個，點選要{isDelete ? "刪除" : "修改"}的那一個：</p>
              )
            )}
            <ul className="space-y-2">
              {shown.map((c) => {
                const active = picked?.key === c.key;
                const color = calendarById.get(c.anchor.calendar_id)?.color ?? "#64748B";
                return (
                  <li key={c.key}>
                    <button
                      type="button"
                      onClick={() => setPickedKey(c.key)}
                      className={cn(
                        "w-full rounded-lg border p-3 text-left text-sm",
                        active ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
                      )}
                      style={{ borderLeft: `4px solid ${color}` }}
                    >
                      <div className="font-medium leading-relaxed">
                        {eventSentence(summaryFromEvents(c.inRange, selfName))}
                      </div>
                      {c.anchor.recurrence_group_id && (
                        <div className="mt-0.5 text-xs text-muted-foreground">重複行程</div>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {candidates.length > shown.length && (
              <p className="text-xs text-muted-foreground">
                還有 {candidates.length - shown.length} 個沒列出，請講得更明確（例如加日期）。
              </p>
            )}

            {picked && isSeries && (
              <div className="rounded-lg border bg-muted/40 p-3 text-sm">
                <div className="mb-2 text-xs text-muted-foreground">這是重複行程，要{isDelete ? "刪除" : "修改"}：</div>
                <div className="flex flex-col gap-2">
                  {(
                    [
                      { v: "one", l: `只有 ${utcToTaipeiWall(picked.anchor.starts_at).slice(5, 10).replace("-", "/")} 這一次` },
                      {
                        v: "series",
                        l: `${utcToTaipeiWall(picked.anchor.starts_at).slice(5, 10).replace("-", "/")} 起之後${
                          request?.weekday != null ? `每個星期${"日一二三四五六"[request.weekday]}` : "全部"
                        }`,
                      },
                    ] as const
                  ).map((o) => (
                    <label key={o.v} className="flex items-center gap-2">
                      <input type="radio" checked={scope === o.v} onChange={() => setScopePick(o.v)} />
                      {o.l}
                    </label>
                  ))}
                </div>
              </div>
            )}

            {plan && (
              <div className="rounded-lg border p-3 text-sm">
                {plan.lines.length === 0 ? (
                  <p className="text-muted-foreground">
                    {hasChanges(request?.changes)
                      ? // Elsa 12/3：已經改成 10 點了再講一次，原本寫「沒聽出」讓人以為沒聽懂
                        `這筆已經是 ${utcToTaipeiWall(picked!.anchor.starts_at).slice(11)}–${utcToTaipeiWall(picked!.anchor.ends_at).slice(11)} 了，不用改。要改別的請按「開表單細改」。`
                      : "沒聽出要改什麼，請按「開表單細改」。"}
                  </p>
                ) : (
                  <>
                    <div className="mb-1.5 text-xs text-muted-foreground">
                      要改成{editScope === "following" ? "（之後每一筆都套用同樣的時間）" : ""}：
                    </div>
                    <ul className="space-y-1">
                      {plan.lines.map((l) => (
                        <li key={l.label} className="flex flex-wrap items-center gap-x-1.5">
                          <span className="text-xs text-muted-foreground">{l.label}</span>
                          <span className="text-muted-foreground line-through">{l.from || "（無）"}</span>
                          <ArrowRight className="size-3.5 text-muted-foreground" />
                          <span className="font-semibold">{l.to}</span>
                        </li>
                      ))}
                    </ul>
                    {overlaps.length > 0 && (
                      <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700">
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                        跟{" "}
                        {overlaps
                          .slice(0, 3)
                          .map((e) => `${D.dateShort(e.starts_at)} ${D.time(e.starts_at)} ${e.title}`)
                          .join("、")}
                        {overlaps.length > 3 ? ` 等 ${overlaps.length} 筆` : ""} 時間重疊，確定還是可以改。
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={pending}>
            取消
          </Button>
          {shown.length > 0 && isDelete && (
            <Button variant="destructive" disabled={!picked || pending} onClick={doDelete}>
              {pending ? "處理中…" : "確認刪除"}
            </Button>
          )}
          {shown.length > 0 && !isDelete && (
            <>
              <Button variant="outline" disabled={!picked || pending} onClick={doEdit}>
                開表單細改
              </Button>
              <Button disabled={!plan || plan.lines.length === 0 || pending} onClick={doQuick}>
                {pending ? "處理中…" : "確定修改"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 找要改／刪的行程（Peggy 11/11：「今天早上7:30游泳取消」標題是「小杜」，關鍵字全對才算 → 找不到）。
 * 依序放寬：全部詞都對到 → 任一詞對到 → 有講日期就列那段日期的行程（有講時間只留同時間的）。
 * loose：結果是放寬後找到的（畫面要說明「找不到標題…，下面是…」）。
 */
async function findTargets(
  req: VoiceTargetRequest,
  calendarIds: string[],
  startDate: string,
): Promise<{ events: CalEvent[]; loose: "time" | "range" | "none" | null }> {
  const r = await findTargetsAnyDay(req, calendarIds, startDate);
  if (req.weekday == null) return r;
  // 「每週五的桌球」：只留星期五（Elsa 12/3：週六的桌球也被列出來）；一筆都沒有就照原本列
  const wd = r.events.filter(
    (e) => new Date(`${utcToTaipeiWall(e.starts_at).slice(0, 10)}T12:00:00Z`).getUTCDay() === req.weekday,
  );
  return wd.length ? { ...r, events: wd } : r;
}

/** 有沒有講要改什麼 */
function hasChanges(c: VoiceTargetRequest["changes"] | undefined): boolean {
  return !!(c && (c.title || c.date || c.startTime || c.endTime || c.shiftMinutes || c.location));
}

async function findTargetsAnyDay(
  req: VoiceTargetRequest,
  calendarIds: string[],
  startDate: string,
): Promise<{ events: CalEvent[]; loose: "time" | "range" | "none" | null }> {
  const base = { calendarIds, startDate, endDate: req.rangeEnd };
  const atTime = (evs: CalEvent[]) =>
    req.targetTime ? evs.filter((e) => utcToTaipeiWall(e.starts_at).slice(11, 16) === req.targetTime) : evs;
  const q = req.query.trim();
  if (q) {
    const all = await searchEvents({ ...base, q });
    if (all.length) return { events: atTime(all).length ? atTime(all) : all, loose: null };
    const words = q.split(/\s+/).filter(Boolean);
    if (words.length > 1) {
      const seen = new Map<string, CalEvent>();
      for (const w of words) for (const e of await searchEvents({ ...base, q: w })) seen.set(e.id, e);
      const any = [...seen.values()].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
      if (any.length) return { events: atTime(any).length ? atTime(any) : any, loose: null };
    }
  }
  // 關鍵字都對不到：只有講了日期才列當天（不然範圍是「今天之後全部」，太多）
  if (!req.rangeStart) return { events: [], loose: "none" };
  const inRange = await searchEvents({ ...base, q: "", endDate: req.rangeEnd ?? req.rangeStart });
  const same = atTime(inRange);
  if (req.targetTime && same.length) return { events: same, loose: "time" };
  return { events: inRange, loose: inRange.length ? "range" : "none" };
}

/** 語音講的修改 → 新的開始／結束，與畫面上「原本 → 改成」各行 */
function planChange(ev: CalEvent, c: VoiceTargetRequest["changes"]) {
  const oldStart = utcToTaipeiWall(ev.starts_at);
  const oldEnd = utcToTaipeiWall(ev.ends_at);
  const durMin = Math.round((+new Date(ev.ends_at) - +new Date(ev.starts_at)) / 60000);
  let startWall = oldStart;
  let endWall = oldEnd;
  const timeChanged = !!(c?.date || c?.startTime || c?.endTime || c?.shiftMinutes);
  if (c && timeChanged) {
    const date = c.date ?? oldStart.slice(0, 10);
    if (c.startTime) startWall = `${date}T${c.startTime}`;
    else if (c.shiftMinutes) startWall = addMinutesToWall(`${date}T${oldStart.slice(11)}`, c.shiftMinutes);
    else startWall = `${date}T${oldStart.slice(11)}`;
    endWall = c.endTime ? `${startWall.slice(0, 10)}T${c.endTime}` : addMinutesToWall(startWall, durMin);
  }
  const dayLabel = (w: string) =>
    `${Number(w.slice(5, 7))}/${Number(w.slice(8, 10))}（${"日一二三四五六"[new Date(`${w.slice(0, 10)}T12:00:00Z`).getUTCDay()]}）`;
  const span = (st: string, en: string) => `${st.slice(11)}–${en.slice(11)}`;
  const lines: { label: string; from: string; to: string }[] = [];
  if (startWall.slice(0, 10) !== oldStart.slice(0, 10))
    lines.push({ label: "日期", from: dayLabel(oldStart), to: dayLabel(startWall) });
  if (span(startWall, endWall) !== span(oldStart, oldEnd))
    lines.push({ label: "時間", from: span(oldStart, oldEnd), to: span(startWall, endWall) });
  const title = c?.title?.trim();
  if (title && title !== ev.title) lines.push({ label: "標題", from: ev.title, to: title });
  const loc = c?.location?.trim();
  if (loc && loc !== (ev.location ?? "")) lines.push({ label: "地點", from: ev.location ?? "", to: loc });
  const durationMs = +new Date(taipeiWallToUtcISO(endWall)) - +new Date(taipeiWallToUtcISO(startWall));
  return { startWall, endWall, timeChanged, durationMs, lines };
}
