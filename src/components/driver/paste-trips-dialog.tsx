"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ClipboardPaste, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ContactMultiSelect } from "@/components/calendar/contact-multi-select";
import { useAppData } from "@/components/app/app-data";
import { useContacts } from "@/lib/client/lookups";
import { can } from "@/lib/permissions";
import { taipeiTodayStr } from "@/lib/date";
import { DEFAULT_PICKUP_PLACE } from "@/lib/driver";
import {
  attachPlan,
  newEventTimes,
  placeOrNull,
  tripOf,
  type DayEvent,
} from "@/lib/driver-import";
import { attachDriverTripAction, createEventAction } from "@/lib/actions/events";
import { cn } from "@/lib/utils";
import { DriverNotices, fetchNotices, type NoticesResult } from "@/components/driver/driver-notices";

/** 預覽的一列（可改） */
interface Row {
  key: string;
  /** "new"＝新增；"skip"＝略過；其他＝掛到這筆既有行程 id */
  action: string;
  goTime: string;
  returnTime: string;
  from: string;
  to: string;
  backTo: string;
  passengerIds: string[];
  passengerText: string;
  title: string;
  note: string;
  calendarId: string;
  sourceLines: string[];
}

interface ParsedTrip {
  goTime: string | null;
  returnTime: string | null;
  from: string | null;
  to: string | null;
  backTo: string | null;
  passengerIds: string[];
  passengerText: string;
  title: string;
  note: string | null;
  matchEventId: string | null;
  calendarId: string | null;
  sourceLines: string[];
}

function addDaysStr(ds: string, n: number): string {
  const d = new Date(`${ds}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const selectCls =
  "h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * 司機頁「貼上清單」：貼一天手打的接送清單 → AI 整理成一趟一列 → 預覽可改 → 全部存入。
 * spec：docs/specs/司機-貼上接送清單匯入.md
 */
export function PasteTripsDialog({ onSaved }: { onSaved?: (date: string) => void }) {
  const { ownedCalendars, sharedCalendars } = useAppData();
  const editable = useMemo(
    () =>
      [...ownedCalendars, ...sharedCalendars].filter((c) => can.editEvents(c.effectiveRole)),
    [ownedCalendars, sharedCalendars],
  );
  const { data: contacts = [] } = useContacts();
  const qc = useQueryClient();

  const [open, setOpen] = useState(false);
  // 預設明天：多半是前一晚排隔天
  const [date, setDate] = useState(() => addDaysStr(taipeiTodayStr(), 1));
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [events, setEvents] = useState<DayEvent[]>([]);
  // 通知相關的人（Peggy 12/9）：跟整理同時跑；存完後留在畫面上讓她一個一個傳
  const [notices, setNotices] = useState<NoticesResult | string | null>(null);
  const [noticesLoading, setNoticesLoading] = useState(false);
  const [savedCount, setSavedCount] = useState<number | null>(null);

  if (editable.length === 0) return null;

  const reset = () => {
    setRows(null);
    setEvents([]);
    setNotices(null);
    setSavedCount(null);
  };

  const loadNotices = async () => {
    setNoticesLoading(true);
    setNotices(await fetchNotices(date, text));
    setNoticesLoading(false);
  };

  const finish = () => {
    setOpen(false);
    setText("");
    reset();
    onSaved?.(date);
  };

  const parse = async () => {
    setLoading(true);
    void loadNotices();
    try {
      const res = await fetch("/api/driver/parse-trips", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          date,
          text,
          calendars: editable.map((c) => ({ id: c.id, name: c.name })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "整理失敗");
        return;
      }
      const trips = data.trips as ParsedTrip[];
      if (trips.length === 0) {
        toast.error("沒看出接送的趟次，請確認每行有時間");
        return;
      }
      setEvents(data.events as DayEvent[]);
      setRows(
        trips.map((t, i) => ({
          key: String(i),
          action: t.matchEventId ?? "new",
          goTime: t.goTime ?? "",
          returnTime: t.returnTime ?? "",
          from: t.from ?? (t.goTime ? DEFAULT_PICKUP_PLACE : ""),
          to: t.to ?? "",
          backTo: t.backTo ?? (t.returnTime ? DEFAULT_PICKUP_PLACE : ""),
          passengerIds: t.passengerIds,
          passengerText: t.passengerText,
          title: t.title,
          note: t.note ?? "",
          calendarId: t.calendarId ?? editable[0].id,
          sourceLines: t.sourceLines,
        })),
      );
    } catch {
      toast.error("整理失敗，請檢查網路後再試");
    } finally {
      setLoading(false);
    }
  };

  const update = (key: string, patch: Partial<Row>) =>
    setRows((rs) => rs?.map((r) => (r.key === key ? { ...r, ...patch } : r)) ?? null);

  const eventById = new Map(events.map((e) => [e.id, e]));
  const nameOf = (id: string) => contacts.find((c) => c.id === id)?.name;

  /** 一列存起來會怎樣（預覽與存檔共用） */
  const planOf = (r: Row) => {
    const go = r.goTime || null;
    const ret = r.returnTime || null;
    const trip = tripOf(go, ret);
    if (r.action === "skip") return { kind: "skip" as const };
    if (r.action === "new") {
      const t = newEventTimes(go, ret);
      if ("error" in t) return { kind: "error" as const, error: t.error };
      return { kind: "new" as const, trip: trip!, ...t };
    }
    const ev = eventById.get(r.action);
    if (!ev) return { kind: "error" as const, error: "找不到這筆行程" };
    const p = attachPlan(ev, go, ret);
    if ("error" in p) return { kind: "error" as const, error: p.error };
    return { kind: "attach" as const, trip: trip!, ev, ...p };
  };

  const plans = rows?.map((r) => ({ r, p: planOf(r) })) ?? [];
  const errors = plans.filter((x) => x.p.kind === "error").length;
  const toSave = plans.filter((x) => x.p.kind === "new" || x.p.kind === "attach").length;

  const save = async () => {
    if (!rows) return;
    setSaving(true);
    let ok = 0;
    const failed: string[] = [];
    for (const { r, p } of plans) {
      const driver = {
        pickupLocation: placeOrNull(r.from),
        dropoffLocation: placeOrNull(r.backTo),
        note: r.note.trim() || null,
      };
      let res: { ok: boolean; error?: string } | null = null;
      if (p.kind === "new") {
        res = await createEventAction({
          calendarId: r.calendarId,
          title: r.title.trim() || "接送",
          description: null,
          location: r.to.trim() || null,
          allDay: false,
          startWall: `${date}T${p.start}`,
          endWall: `${date}T${p.end}`,
          isImportant: false,
          recurrence: "none",
          reminderMinutes: null,
          subjectIds: r.passengerIds,
          participantIds: [],
          suffixSubjects: true,
          tagNames: [],
          driver: { trip: p.trip, pickupMinutes: 0, ...driver },
        });
      } else if (p.kind === "attach") {
        res = await attachDriverTripAction({
          id: p.ev.id,
          driver: { trip: p.trip, pickupMinutes: p.pickupMinutes, ...driver },
          endWall: p.newEnd ? `${date}T${p.newEnd}` : null,
        });
      }
      if (!res) continue;
      if (res.ok) ok++;
      else failed.push(`${r.goTime || r.returnTime} ${r.title}：${res.error ?? "失敗"}`);
    }
    setSaving(false);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["events"] }),
      qc.invalidateQueries({ queryKey: ["driver-schedule"] }),
    ]);
    if (failed.length) {
      toast.error(`存好 ${ok} 筆，${failed.length} 筆沒存到`, { description: failed.join("\n") });
    } else {
      toast.success(`已存入 ${ok} 筆，司機頁已更新`);
      // 不關掉：接著通知相關的人
      setSavedCount(ok);
    }
  };

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <ClipboardPaste className="size-4" />
        貼上清單
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (saving) return;
          if (!o && savedCount !== null) finish();
          else setOpen(o);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>貼上接送清單</DialogTitle>
            <DialogDescription>
              把平常在 LINE 打給司機的清單或一段話貼進來，系統整理成每一趟；本來就在行事曆上的行程會直接補上接送。
              也會替阿姨、會計等要配合的人各寫好一段通知。
            </DialogDescription>
          </DialogHeader>

          {savedCount !== null ? (
            <div className="space-y-3">
              <p className="text-sm">
                已存入 {savedCount} 趟，司機頁已更新。接著把下面的話傳給相關的人：
              </p>
              <DriverNotices result={notices} loading={noticesLoading} onRetry={loadNotices} />
              <DialogFooter>
                <Button onClick={finish}>完成，回司機頁</Button>
              </DialogFooter>
            </div>
          ) : !rows ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label className="text-xs">哪一天</Label>
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">清單</Label>
                <Textarea
                  rows={9}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={"07:30接阿姨去總經理家\n12:30總經理家接阿姨回新店\n16:40豪哥去打羽毛球\n18:00羽毛球接豪哥回家"}
                />
              </div>
              <DialogFooter>
                <Button onClick={parse} disabled={loading || !text.trim() || !date}>
                  {loading && <Loader2 className="size-4 animate-spin" />}
                  {loading ? "整理中…" : "整理"}
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                {date}，共 {rows.length} 趟。請看一下每一趟，有錯可以直接改。
              </p>
              {plans.map(({ r, p }) => (
                <div
                  key={r.key}
                  className={cn(
                    "space-y-2 rounded-xl border bg-card p-3 text-sm",
                    p.kind === "skip" && "opacity-50",
                    p.kind === "error" && "border-destructive",
                  )}
                >
                  <select
                    className={selectCls}
                    value={r.action}
                    onChange={(e) => update(r.key, { action: e.target.value })}
                    aria-label="這一趟要怎麼存"
                  >
                    <option value="new">新增一筆行程</option>
                    {events.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        補到既有：{ev.allDay ? "整日" : `${ev.start}–${ev.end}`} {ev.title}
                      </option>
                    ))}
                    <option value="skip">略過這一趟</option>
                  </select>

                  {p.kind !== "skip" && (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <Label className="text-xs">去程出發</Label>
                          <Input
                            type="time"
                            value={r.goTime}
                            onChange={(e) => update(r.key, { goTime: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">回程接</Label>
                          <Input
                            type="time"
                            value={r.returnTime}
                            onChange={(e) => update(r.key, { returnTime: e.target.value })}
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div className="space-y-1">
                          <Label className="text-xs">從</Label>
                          <Input
                            value={r.from}
                            disabled={!r.goTime}
                            onChange={(e) => update(r.key, { from: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">到</Label>
                          {p.kind === "attach" ? (
                            <Input value={p.ev.location ?? "（地點未填）"} disabled />
                          ) : (
                            <Input
                              value={r.to}
                              placeholder="地點未填"
                              onChange={(e) => update(r.key, { to: e.target.value })}
                            />
                          )}
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">回程送到</Label>
                          <Input
                            value={r.backTo}
                            disabled={!r.returnTime}
                            onChange={(e) => update(r.key, { backTo: e.target.value })}
                          />
                        </div>
                      </div>

                      {r.action === "new" ? (
                        <>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label className="text-xs">行程名稱</Label>
                              <Input
                                value={r.title}
                                onChange={(e) => update(r.key, { title: e.target.value })}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">分類</Label>
                              <select
                                className={selectCls}
                                value={r.calendarId}
                                onChange={(e) => update(r.key, { calendarId: e.target.value })}
                              >
                                {editable.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">
                              乘客
                              {r.passengerText && (
                                <span className="ml-1 font-normal text-muted-foreground">
                                  （清單寫「{r.passengerText}」）
                                </span>
                              )}
                            </Label>
                            <ContactMultiSelect
                              value={r.passengerIds}
                              onChange={(ids) => update(r.key, { passengerIds: ids })}
                              placeholder="沒選＝本人"
                              preferFamily
                              usageRole="subject"
                            />
                          </div>
                        </>
                      ) : (
                        p.kind === "attach" && (
                          <p className="text-xs text-muted-foreground">
                            乘客：{p.ev.subjectNames.join("、") || "本人"}（照原本行程）
                          </p>
                        )
                      )}

                      <div className="space-y-1">
                        <Label className="text-xs">給司機的備註</Label>
                        <Input
                          value={r.note}
                          placeholder={p.kind === "attach" ? "空白＝保留原本的備註" : ""}
                          onChange={(e) => update(r.key, { note: e.target.value })}
                        />
                      </div>

                      <div className="rounded-md bg-muted/60 px-2 py-1.5 text-xs">
                        {p.kind === "error" ? (
                          <span className="text-destructive">{p.error}</span>
                        ) : (
                          <>
                            {r.goTime && (
                              <div>
                                {r.goTime} 去程｜{r.from || DEFAULT_PICKUP_PLACE} →{" "}
                                {(p.kind === "attach" ? p.ev.location : r.to) || "（地點未填）"}
                              </div>
                            )}
                            {r.returnTime && (
                              <div>
                                {r.returnTime} 回程｜
                                {(p.kind === "attach" ? p.ev.location : r.to) || "（地點未填）"} →{" "}
                                {r.backTo || DEFAULT_PICKUP_PLACE}
                              </div>
                            )}
                            {p.kind === "attach" && p.newEnd && (
                              <div className="text-amber-700 dark:text-amber-400">
                                行程結束 {p.ev.end} → {p.newEnd}
                              </div>
                            )}
                            {p.kind === "attach" && p.warn && (
                              <div className="text-amber-700 dark:text-amber-400">{p.warn}</div>
                            )}
                            {p.kind === "new" && r.passengerIds.length === 0 && r.passengerText && (
                              <div className="text-amber-700 dark:text-amber-400">
                                「{r.passengerText}」沒對到人物，沒選會算本人
                              </div>
                            )}
                            {p.kind === "new" && r.passengerIds.length > 0 && (
                              <div className="text-muted-foreground">
                                乘客：{r.passengerIds.map(nameOf).filter(Boolean).join("、")}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </>
                  )}
                  {r.sourceLines.length > 0 && (
                    <p className="text-xs text-muted-foreground">原文：{r.sourceLines.join(" ／ ")}</p>
                  )}
                </div>
              ))}

              <DriverNotices result={notices} loading={noticesLoading} onRetry={loadNotices} />

              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={reset} disabled={saving}>
                  重貼
                </Button>
                <Button onClick={save} disabled={saving || errors > 0 || toSave === 0}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  {errors > 0 ? `還有 ${errors} 趟要修正` : `全部存入（${toSave} 趟）`}
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
