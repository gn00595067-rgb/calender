"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, MessageSquareText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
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
import { can } from "@/lib/permissions";
import { taipeiNowHuman, taipeiNowWall } from "@/lib/date";
import { DEFAULT_REMINDER2_MINUTES, DEFAULT_REMINDER_MINUTES } from "@/lib/constants";
import { createEventsAction } from "@/lib/actions/events";
import { cn } from "@/lib/utils";
import { LeavePreview, type LeaveParsed } from "./leave-preview";
import { calendarGroups, keyerCalendarsOf, OwnCalendarHint } from "./calendar-groups";

interface Main {
  title: string;
  date: string;
  start: string;
  end: string;
  location: string;
  calendarId: string;
  subjectIds: string[];
  notes: string;
}
/** 議程裡的一段（例一天四場面談，各建一筆；同事 12/14） */
interface Session {
  key: string;
  on: boolean;
  title: string;
  date: string;
  start: string;
  end: string;
}
interface Prep {
  key: string;
  on: boolean;
  /** 有排時間（訊息有寫時間，或使用者按了「＋加時間」）；沒有＝那天的整日事項 */
  showTime: boolean;
  title: string;
  date: string;
  time: string;
  source: string;
}

/** iPhone 的 date／time 欄位有自己的最小寬度、會撐出格子：拿掉原生外觀、強制填滿格子 */
const iosField = "block w-full min-w-0 appearance-none [&::-webkit-date-and-time-value]:text-left";

const selectCls =
  "h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** 「12/5（五）」 */
function md(ds: string): string {
  const d = new Date(`${ds}T12:00:00Z`);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${"日一二三四五六"[d.getUTCDay()]}）`;
}

/** HH:mm 加分鐘（不跨日，最晚 23:59） */
function addMin(hm: string, n: number): string {
  const [h, m] = hm.split(":").map(Number);
  const t = Math.min(23 * 60 + 59, h * 60 + m + n);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/**
 * 行事曆「貼上訊息」：秘書／對方傳來的通知 → AI 整理成主行程＋準備事項 → 預覽可改 → 一次存入。
 * spec：docs/specs/貼上訊息建立行程.md
 */
export function PasteMessageDialog() {
  const { ownedCalendars, sharedCalendars } = useAppData();
  const editable = useMemo(
    () => [...ownedCalendars, ...sharedCalendars].filter((c) => can.editEvents(c.effectiveRole)),
    [ownedCalendars, sharedCalendars],
  );
  // 代登行程（0046）：只給 AI 代登的分類挑，預設就會存進對方的行事曆
  const keyer = useMemo(() => keyerCalendarsOf(editable), [editable]);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [main, setMain] = useState<Main | null>(null);
  const [preps, setPreps] = useState<Prep[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  // 請假・補班模式（Peggy 12/4）：只有自己有分類的人（行事曆主人）才有
  const [mode, setMode] = useState<"event" | "leave">("event");
  const [leave, setLeave] = useState<LeaveParsed | null>(null);
  const canLeave = ownedCalendars.length > 0;

  if (editable.length === 0) return null;

  const parse = async () => {
    setLoading(true);
    if (mode === "leave") {
      try {
        const res = await fetch("/api/events/parse-leave", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text, nowWall: taipeiNowWall(), nowHuman: taipeiNowHuman() }),
        });
        const data = await res.json();
        if (!res.ok) return void toast.error(data.error ?? "整理失敗");
        if (!data.leaves.length && !data.options.length)
          return void toast.error("訊息裡沒看到請假日期或補班選項");
        setLeave(data);
      } catch {
        toast.error("整理失敗，請檢查網路後再試");
      } finally {
        setLoading(false);
      }
      return;
    }
    try {
      const res = await fetch("/api/events/parse-message", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text,
          calendars: (keyer.length ? keyer : editable).map((c) => ({ id: c.id, name: c.name })),
          nowWall: taipeiNowWall(),
          nowHuman: taipeiNowHuman(),
        }),
      });
      const data = await res.json();
      if (!res.ok) return void toast.error(data.error ?? "整理失敗");
      const m = data.main;
      setMain({ ...m, notes: (m.notes as string[]).map((n) => `・${n}`).join("\n") });
      // 兩段以上才當議程拆開；只有一段就照原本一筆主行程
      const ss = (data.sessions ?? []) as Omit<Session, "key" | "on">[];
      setSessions(ss.length >= 2 ? ss.map((x, i) => ({ ...x, key: `s${i}`, on: true })) : []);
      setPreps(
        (data.preps as Omit<Prep, "key" | "on" | "showTime">[]).map((p, i) => ({
          ...p,
          key: String(i),
          on: true,
          showTime: !!p.time,
        })),
      );
    } catch {
      toast.error("整理失敗，請檢查網路後再試");
    } finally {
      setLoading(false);
    }
  };

  const reset = () => {
    setMain(null);
    setPreps([]);
    setSessions([]);
    setLeave(null);
  };

  const agenda = sessions.length > 0;
  const onSessions = sessions.filter((x) => x.on);
  const mainErr = !main
    ? null
    : !main.title.trim()
      ? "請填標題"
      : agenda
        ? onSessions.length === 0
          ? "至少勾一筆行程"
          : onSessions.some((x) => !x.title.trim() || !x.date || !x.start)
            ? "每一筆都要有標題、日期、開始時間"
            : onSessions.some((x) => x.end && x.end <= x.start)
              ? "結束要比開始晚"
              : null
        : !main.date
          ? "請填日期"
          : main.start && main.end && main.end <= main.start
            ? "結束要比開始晚"
            : null;
  const chosen = preps.filter((p) => p.on);
  const prepErr = chosen.some((p) => !p.title.trim() || !p.date);

  const save = async () => {
    if (!main || mainErr) return;
    setSaving(true);
    const allDay = !main.start;
    const label = `${md(agenda ? onSessions[0].date : main.date).replace(/（.）/, "")} ${main.title.trim()}`;
    const description = [main.notes.trim(), `— 原始訊息 —\n${text.trim()}`].filter(Boolean).join("\n\n").slice(0, 2000);
    const common = {
      calendarId: main.calendarId,
      isImportant: false,
      recurrence: "none" as const,
      subjectIds: main.subjectIds,
      participantIds: [],
      suffixSubjects: true,
      tagNames: [],
    };
    const mainInputs = agenda
      ? onSessions.map((x) => ({
          ...common,
          title: x.title.trim(),
          description,
          location: main.location.trim() || null,
          allDay: false,
          startWall: `${x.date}T${x.start}`,
          endWall: `${x.date}T${x.end || addMin(x.start, 60)}`,
          reminderMinutes: DEFAULT_REMINDER_MINUTES,
          reminder2Minutes: DEFAULT_REMINDER2_MINUTES,
        }))
      : [
          {
            ...common,
            title: main.title.trim(),
            description,
            location: main.location.trim() || null,
            allDay,
            startWall: `${main.date}T${allDay ? "00:00" : main.start}`,
            endWall: `${main.date}T${allDay ? "23:59" : main.end || addMin(main.start, 60)}`,
            reminderMinutes: allDay ? null : DEFAULT_REMINDER_MINUTES,
            reminder2Minutes: allDay ? null : DEFAULT_REMINDER2_MINUTES,
          },
        ];
    const inputs = [
      ...mainInputs,
      ...chosen.map((p) => {
        const t = p.showTime && p.time ? p.time : null;
        return {
          ...common,
          title: `準備：${p.title.trim()}（${label}）`.slice(0, 120),
          description: p.source ? `原文：${p.source}` : null,
          location: null,
          // 準備事項不是行程，沒寫時間就不占時段（秘書 12/4：每個都畫在 09:00）
          allDay: !t,
          startWall: `${p.date}T${t ?? "00:00"}`,
          endWall: `${p.date}T${t ? addMin(t, 15) : "23:59"}`,
          // 有時間：30 分鐘前＋1 天前；整日：前一天晚上 8 點（整日從 00:00 算，4 小時前）
          reminderMinutes: t ? 30 : 240,
          reminder2Minutes: t ? 1440 : null,
        };
      }),
    ];
    const labels = [...(agenda ? onSessions.map((x) => x.title) : [main.title]), ...chosen.map((p) => p.title)];
    // 一次送出（原本一筆一筆送，每筆都重算整頁，秘書 12/4：要等約 1 分鐘）
    const res = await createEventsAction(inputs).catch((e: unknown) => ({
      ok: false as const,
      error: e instanceof Error ? e.message : "連線失敗",
    }));
    const failed = res.ok
      ? res.data.results.flatMap((r, i) => (r.ok ? [] : [`${labels[i]}：${r.error}`]))
      : [`全部沒存到：${res.error}`];
    setSaving(false);
    await qc.invalidateQueries({ queryKey: ["events"] });
    const total = mainInputs.length + chosen.length;
    if (failed.length) {
      toast.error(res.ok ? `存好 ${total - failed.length} 筆，${failed.length} 筆沒存到` : "存入失敗", {
        description: failed.join("\n"),
      });
      return;
    }
    toast.success(
      agenda
        ? `已存入 ${total} 筆（${mainInputs.length} 個行程${chosen.length ? `＋${chosen.length} 個準備事項` : ""}）`
        : `已存入 ${total} 筆（主行程＋${chosen.length} 個準備事項）`,
    );
    setOpen(false);
    setText("");
    reset();
  };

  return (
    <>
      <Button variant="outline" className="touch:h-11 touch:px-4" onClick={() => setOpen(true)}>
        <MessageSquareText className="size-4" />
        貼上訊息
      </Button>
      <Dialog open={open} onOpenChange={(o) => !saving && setOpen(o)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>貼上訊息建立行程</DialogTitle>
            <DialogDescription>
              把秘書或對方傳來的通知（約診、活動、開會注意事項）整段貼上，系統會整理出主行程和要提前準備的事。
            </DialogDescription>
          </DialogHeader>

          {leave ? (
            <LeavePreview
              data={leave}
              text={text}
              calendars={editable.map((c) => ({ id: c.id, name: c.name }))}
              onReset={reset}
              saving={saving}
              setSaving={setSaving}
              onDone={() => {
                setOpen(false);
                setText("");
                reset();
              }}
            />
          ) : !main ? (
            <div className="space-y-3">
              {canLeave && (
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="訊息種類">
                  {(
                    [
                      { v: "event", l: "一般通知（約診、活動、開會）" },
                      { v: "leave", l: "人員請假・補班" },
                    ] as const
                  ).map((o) => (
                    <button
                      key={o.v}
                      type="button"
                      role="radio"
                      aria-checked={mode === o.v}
                      onClick={() => setMode(o.v)}
                      className={cn(
                        "rounded-full border px-3 py-1 text-sm transition touch:py-2",
                        mode === o.v ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
                      )}
                    >
                      {o.l}
                    </button>
                  ))}
                </div>
              )}
              {mode === "leave" && (
                <p className="text-xs text-muted-foreground">
                  貼上老師或司機的請假訊息：系統標出哪幾天請假，並列出補班／可安排的選項讓妳挑。
                </p>
              )}
              <Textarea
                rows={10}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={
                  mode === "leave"
                    ? "例：老師 1/27-2/3 需請假（家族旅遊）\n1/24-1/26 可以全天到家補課\n1/24-1/28 15-17 可安排英文閱讀…"
                    : "例：已預約好 12/20(六) 10:00-12:00 體驗課\n以下要注意\n(1) 12/15 前要繳交報名表\n(2) 上課前一晚請先看影片…"
                }
              />
              <DialogFooter>
                <Button onClick={parse} disabled={loading || !text.trim()}>
                  {loading && <Loader2 className="size-4 animate-spin" />}
                  {loading ? "整理中…（約 10 秒）" : "整理"}
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-4">
              <section className="space-y-2 rounded-xl border bg-card p-3 text-sm">
                <div className="text-xs font-semibold text-muted-foreground">
                  {agenda ? `議程：拆成 ${onSessions.length} 筆行程（休息不建）` : "主行程"}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{agenda ? "總稱（準備事項會用到）" : "標題"}</Label>
                  <Input value={main.title} onChange={(e) => setMain({ ...main, title: e.target.value })} />
                </div>
                {agenda && (
                  <div className="space-y-2">
                    {sessions.map((x) => {
                      const set = (patch: Partial<Session>) =>
                        setSessions((ss) => ss.map((y) => (y.key === x.key ? { ...y, ...patch } : y)));
                      return (
                        <div key={x.key} className={cn("space-y-2 rounded-lg border p-2", !x.on && "opacity-50")}>
                          <label className="flex items-center gap-2">
                            <Checkbox checked={x.on} onCheckedChange={(c) => set({ on: !!c })} />
                            <Input value={x.title} onChange={(e) => set({ title: e.target.value })} />
                          </label>
                          {/* iPhone 的日期、時間欄比較寬，三欄同一列會疊在一起（同事 12/14）：日期一行、開始～結束一行 */}
                          <div className="space-y-2 pl-6">
                            <Input type="date" className={iosField} value={x.date} onChange={(e) => set({ date: e.target.value })} />
                            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                              <Input type="time" className={iosField} value={x.start} onChange={(e) => set({ start: e.target.value })} />
                              <span className="text-xs text-muted-foreground">到</span>
                              <Input type="time" className={iosField} value={x.end} onChange={(e) => set({ end: e.target.value })} />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {/* 手機上三欄會把日期、時間擠到看不見：日期一行、開始結束並排 */}
                <div className={cn("grid grid-cols-2 gap-2 sm:grid-cols-3", agenda && "hidden")}>
                  <div className="col-span-2 space-y-1 sm:col-span-1">
                    <Label className="text-xs">日期</Label>
                    <Input type="date" className={iosField} value={main.date} onChange={(e) => setMain({ ...main, date: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">開始（空白＝整日）</Label>
                    <Input type="time" className={iosField} value={main.start} onChange={(e) => setMain({ ...main, start: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">結束</Label>
                    <Input type="time" className={iosField} value={main.end} disabled={!main.start} onChange={(e) => setMain({ ...main, end: e.target.value })} />
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">地點</Label>
                    <Input value={main.location} placeholder="沒寫可以先空著" onChange={(e) => setMain({ ...main, location: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">分類</Label>
                    <select className={selectCls} value={main.calendarId} onChange={(e) => setMain({ ...main, calendarId: e.target.value })}>
                      {keyer.length
                        ? calendarGroups(editable).map((g) => (
                            <optgroup key={g.label} label={g.label}>
                              {g.items.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                  {c.effectiveRole === "keyer" ? `（代登・${c.ownerName ?? "對方"}）` : ""}
                                </option>
                              ))}
                            </optgroup>
                          ))
                        : editable.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                    </select>
                    <OwnCalendarHint cals={editable} selectedId={main.calendarId} />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">誰的行程（主角）</Label>
                  <ContactMultiSelect
                    value={main.subjectIds}
                    onChange={(ids) => setMain({ ...main, subjectIds: ids })}
                    placeholder="沒選＝本人"
                    preferFamily
                    usageRole="subject"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">注意事項（存在行程說明裡，原始訊息也會附在後面）</Label>
                  <Textarea rows={6} value={main.notes} onChange={(e) => setMain({ ...main, notes: e.target.value })} />
                </div>
                {mainErr && <p className="text-xs text-destructive">{mainErr}</p>}
              </section>

              <section className="space-y-2">
                <div className="text-xs font-semibold text-muted-foreground">
                  準備事項（各建一筆，不占時段，前一天晚上 8 點提醒；不需要的取消勾選）
                </div>
                {preps.length === 0 && (
                  <p className="text-sm text-muted-foreground">訊息裡沒有要提前做的事。</p>
                )}
                {preps.map((p) => (
                  <div key={p.key} className={cn("space-y-2 rounded-xl border bg-card p-3 text-sm", !p.on && "opacity-50")}>
                    <label className="flex items-start gap-2">
                      <Checkbox
                        className="mt-0.5"
                        checked={p.on}
                        onCheckedChange={(c) => setPreps((ps) => ps.map((x) => (x.key === p.key ? { ...x, on: !!c } : x)))}
                      />
                      <Input
                        value={p.title}
                        onChange={(e) => setPreps((ps) => ps.map((x) => (x.key === p.key ? { ...x, title: e.target.value } : x)))}
                      />
                    </label>
                    {/* min-w-0：iPhone 的日期欄比較寬，不加會把旁邊的欄位擠出卡片 */}
                    <div className="grid grid-cols-2 items-center gap-2 pl-6">
                      <Input
                        type="date"
                        className={iosField}
                        value={p.date}
                        onChange={(e) => setPreps((ps) => ps.map((x) => (x.key === p.key ? { ...x, date: e.target.value } : x)))}
                      />
                      {p.showTime ? (
                        <Input
                          type="time"
                          className={iosField}
                          value={p.time || "09:00"}
                          onChange={(e) => setPreps((ps) => ps.map((x) => (x.key === p.key ? { ...x, time: e.target.value } : x)))}
                        />
                      ) : (
                        <button
                          type="button"
                          className="h-9 rounded-md border border-dashed px-2 text-left text-xs text-muted-foreground hover:bg-accent"
                          onClick={() =>
                            setPreps((ps) => ps.map((x) => (x.key === p.key ? { ...x, showTime: true, time: x.time || "09:00" } : x)))
                          }
                        >
                          ＋加時間（目前整天）
                        </button>
                      )}
                    </div>
                    <p className="pl-6 text-xs text-muted-foreground">
                      {p.date && md(p.date)} {p.showTime ? p.time || "09:00" : "整天"}
                      {p.showTime && (
                        <button
                          type="button"
                          className="ml-1 underline"
                          onClick={() => setPreps((ps) => ps.map((x) => (x.key === p.key ? { ...x, showTime: false } : x)))}
                        >
                          改成不排時間
                        </button>
                      )}
                      {p.source && `・原文：${p.source}`}
                    </p>
                  </div>
                ))}
              </section>

              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={reset} disabled={saving}>
                  重貼
                </Button>
                <Button onClick={save} disabled={saving || !!mainErr || prepErr}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  全部存入（{(agenda ? onSessions.length : 1) + chosen.length} 筆）
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
