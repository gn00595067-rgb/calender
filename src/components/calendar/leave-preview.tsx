"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { ContactMultiSelect } from "@/components/calendar/contact-multi-select";
import { createEventsAction } from "@/lib/actions/events";
import { ensureLeaveCalendarAction } from "@/lib/actions/calendars";
import { LEAVE_CALENDAR_NAME, LEAVE_TAG, MAKEUP_TAG } from "@/lib/leave-import";
import { cn } from "@/lib/utils";

/** /api/events/parse-leave 的回傳 */
export interface LeaveParsed {
  person: string;
  personId: string;
  leaves: { from: string; to: string; reason: string; source: string }[];
  options: {
    title: string;
    kind: "makeup" | "activity";
    from: string;
    to: string;
    start: string;
    end: string;
    subjectIds: string[];
    source: string;
  }[];
}

type Leave = LeaveParsed["leaves"][number] & { key: string; on: boolean };
type Option = LeaveParsed["options"][number] & { key: string; on: boolean; calendarId: string };

const LEAVE_CAL = "__leave__";
const selectCls =
  "h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** yyyy-MM-dd 之間的每一天（含頭尾，最多 62 天） */
function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d <= end && out.length < 62) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function md(ds: string): string {
  const d = new Date(`${ds}T12:00:00Z`);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${"日一二三四五六"[d.getUTCDay()]}）`;
}

const span = (from: string, to: string) => (from === to ? md(from) : `${md(from)}～${md(to)}`);

/**
 * 「貼上訊息」的請假・補班模式：請假（預設勾）＋補班／可安排選項（預設不勾，Peggy 挑要的）。
 * spec：docs/specs/請假補班-貼上訊息.md
 */
export function LeavePreview({
  data,
  text,
  calendars,
  onReset,
  onDone,
  setSaving,
  saving,
}: {
  data: LeaveParsed;
  text: string;
  calendars: { id: string; name: string }[];
  onReset: () => void;
  onDone: () => void;
  setSaving: (v: boolean) => void;
  saving: boolean;
}) {
  const qc = useQueryClient();
  const [person, setPerson] = useState(data.person);
  const [leaves, setLeaves] = useState<Leave[]>(
    data.leaves.map((l, i) => ({ ...l, key: String(i), on: true })),
  );
  const [options, setOptions] = useState<Option[]>(
    data.options.map((o, i) => ({ ...o, key: String(i), on: false, calendarId: LEAVE_CAL })),
  );

  const upL = (k: string, p: Partial<Leave>) => setLeaves((ls) => ls.map((x) => (x.key === k ? { ...x, ...p } : x)));
  const upO = (k: string, p: Partial<Option>) => setOptions((os) => os.map((x) => (x.key === k ? { ...x, ...p } : x)));

  const chosenL = leaves.filter((l) => l.on);
  const chosenO = options.filter((o) => o.on);
  const bad =
    !person.trim() ||
    chosenL.some((l) => !l.from || !l.to || l.to < l.from) ||
    chosenO.some((o) => !o.title.trim() || !o.from || !o.to || o.to < o.from || (o.start && o.end && o.end <= o.start));

  const save = async () => {
    setSaving(true);
    try {
      await doSave();
    } catch (e) {
      toast.error(`存檔失敗：${e instanceof Error ? e.message : "請稍後再試"}`);
    } finally {
      setSaving(false);
    }
  };

  const doSave = async () => {
    const failed: string[] = [];
    let leaveCalId: string | null = null;
    const needLeaveCal = chosenL.length > 0 || chosenO.some((o) => o.calendarId === LEAVE_CAL);
    if (needLeaveCal) {
      const r = await ensureLeaveCalendarAction();
      if (!r.ok) {
        return void toast.error(`建立「${LEAVE_CALENDAR_NAME}」分類失敗：${r.error}`);
      }
      leaveCalId = r.data.id;
    }
    const who = person.trim();
    const participantIds = data.personId && who === data.person ? [data.personId] : [];
    const base = {
      isImportant: false,
      reminderMinutes: null,
      reminder2Minutes: null,
      location: null,
      suffixSubjects: true,
    };
    const inputs: unknown[] = [];
    const labels: string[] = [];
    for (const l of chosenL) {
      inputs.push({
        ...base,
        calendarId: leaveCalId!,
        title: `請假｜${who}${l.reason ? `（${l.reason}）` : ""}`.slice(0, 120),
        description: `原文：${l.source || ""}\n\n— 原始訊息 —\n${text.trim()}`.slice(0, 2000),
        allDay: true,
        startWall: `${l.from}T00:00`,
        endWall: `${l.to}T23:59`,
        recurrence: "none",
        subjectIds: [],
        participantIds,
        tagNames: [LEAVE_TAG],
      });
      labels.push(`請假 ${span(l.from, l.to)}`);
    }
    for (const o of chosenO) {
      const calendarId = o.calendarId === LEAVE_CAL ? leaveCalId! : o.calendarId;
      const title = (o.kind === "makeup" ? `補班｜${who} ${o.title.trim()}` : o.title.trim()).slice(0, 120);
      const common = {
        ...base,
        calendarId,
        title,
        description: o.source ? `原文：${o.source}` : null,
        subjectIds: o.subjectIds,
        participantIds: o.kind === "makeup" ? participantIds : [],
        tagNames: o.kind === "makeup" ? [MAKEUP_TAG] : [],
        // 小孩的課有時段：預設提醒照一般（2 小時前）
        reminderMinutes: o.start ? 120 : null,
      };
      const days = daysBetween(o.from, o.to);
      inputs.push(
        o.start
          ? // 有時段：區間內每天一筆（同一系列，可整批改／刪）
            {
              ...common,
              allDay: false,
              startWall: `${o.from}T${o.start}`,
              endWall: `${o.from}T${o.end || o.start}`,
              recurrence: days.length > 1 ? "dates" : "none",
              dates: days.slice(1),
            }
          : {
              ...common,
              allDay: true,
              startWall: `${o.from}T00:00`,
              endWall: `${o.to}T23:59`,
              recurrence: "none",
            },
      );
      labels.push(o.title);
    }
    // 一次送出（原本一筆一筆送，每筆都重算整頁）
    const res = await createEventsAction(inputs);
    if (!res.ok) return void toast.error(`存入失敗：${res.error}`);
    res.data.results.forEach((r, i) => {
      if (!r.ok) failed.push(`${labels[i]}：${r.error}`);
    });
    await qc.invalidateQueries({ queryKey: ["events"] });
    const total = chosenL.length + chosenO.length;
    if (failed.length) {
      toast.error(`存好 ${total - failed.length} 項，${failed.length} 項沒存到`, { description: failed.join("\n") });
      return;
    }
    toast.success(`已存入：請假 ${chosenL.length} 段、補班／安排 ${chosenO.length} 項`);
    onDone();
  };

  return (
    <div className="space-y-4">
      <section className="space-y-2 rounded-xl border bg-card p-3 text-sm">
        <div className="space-y-1">
          <Label className="text-xs">請假的人</Label>
          <Input value={person} onChange={(e) => setPerson(e.target.value)} placeholder="例：Phoenix" />
        </div>
      </section>

      <section className="space-y-2">
        <div className="text-xs font-semibold text-muted-foreground">
          請假（整天標在「{LEAVE_CALENDAR_NAME}」分類，不算進妳的空檔）
        </div>
        {leaves.length === 0 && <p className="text-sm text-muted-foreground">訊息裡沒看到請假日期。</p>}
        {leaves.map((l) => (
          <div key={l.key} className={cn("space-y-2 rounded-xl border border-rose-200 bg-rose-50/60 p-3 text-sm dark:border-rose-900 dark:bg-rose-950/20", !l.on && "opacity-50")}>
            <label className="flex items-center gap-2">
              <Checkbox checked={l.on} onCheckedChange={(c) => upL(l.key, { on: !!c })} />
              <Input value={l.reason} placeholder="原因（選填）" onChange={(e) => upL(l.key, { reason: e.target.value })} />
            </label>
            <div className="grid grid-cols-2 gap-2 pl-6">
              <Input type="date" className="min-w-0" value={l.from} onChange={(e) => upL(l.key, { from: e.target.value })} />
              <Input type="date" className="min-w-0" value={l.to} onChange={(e) => upL(l.key, { to: e.target.value })} />
            </div>
            <p className="pl-6 text-xs text-muted-foreground">
              {l.from && l.to && `${span(l.from, l.to)}　`}
              {l.source && `原文：${l.source}`}
            </p>
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <div className="text-xs font-semibold text-muted-foreground">
          補班／可安排（預設不勾，勾妳要的；有時段的每天建一筆）
        </div>
        {options.length === 0 && <p className="text-sm text-muted-foreground">訊息裡沒有補班或可安排的選項。</p>}
        {options.map((o) => (
          <div key={o.key} className={cn("space-y-2 rounded-xl border bg-card p-3 text-sm", o.on ? "border-emerald-300 dark:border-emerald-800" : "opacity-60")}>
            <label className="flex items-start gap-2">
              <Checkbox className="mt-2" checked={o.on} onCheckedChange={(c) => upO(o.key, { on: !!c })} />
              <div className="flex-1 space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {o.kind === "makeup" ? `補班（${person || "人員"}來上班）` : "幫小孩安排的課／活動"}
                </span>
                <Input value={o.title} onChange={(e) => upO(o.key, { title: e.target.value })} />
              </div>
            </label>
            {o.on && (
              <div className="space-y-2 pl-6">
                <div className="grid grid-cols-2 gap-2">
                  <Input type="date" className="min-w-0" value={o.from} onChange={(e) => upO(o.key, { from: e.target.value })} />
                  <Input type="date" className="min-w-0" value={o.to} onChange={(e) => upO(o.key, { to: e.target.value })} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs">每天幾點（空白＝整天）</Label>
                    <Input type="time" className="min-w-0" value={o.start} onChange={(e) => upO(o.key, { start: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">到幾點</Label>
                    <Input type="time" className="min-w-0" value={o.end} disabled={!o.start} onChange={(e) => upO(o.key, { end: e.target.value })} />
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">放在哪個分類</Label>
                    <select className={selectCls} value={o.calendarId} onChange={(e) => upO(o.key, { calendarId: e.target.value })}>
                      <option value={LEAVE_CAL}>{LEAVE_CALENDAR_NAME}</option>
                      {calendars.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">跟誰有關（主角）</Label>
                    <ContactMultiSelect
                      value={o.subjectIds}
                      onChange={(ids) => upO(o.key, { subjectIds: ids })}
                      placeholder="沒選＝不掛人"
                      preferFamily
                      usageRole="subject"
                    />
                  </div>
                </div>
              </div>
            )}
            <p className="pl-6 text-xs text-muted-foreground">
              {o.from && o.to && span(o.from, o.to)}
              {o.start && ` ${o.start}${o.end ? `–${o.end}` : ""}`}
              {o.source && `・原文：${o.source}`}
            </p>
          </div>
        ))}
      </section>

      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={onReset} disabled={saving}>
          重貼
        </Button>
        <Button onClick={save} disabled={saving || bad || chosenL.length + chosenO.length === 0}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          存入（請假 {chosenL.length}、補班／安排 {chosenO.length}）
        </Button>
      </DialogFooter>
    </div>
  );
}
