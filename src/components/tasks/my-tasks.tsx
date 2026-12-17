"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Check, ClipboardList, Minus, Plus, TriangleAlert, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/app/states";
import { PhotoField, PhotoStrip, uploadTaskPhotos } from "./task-photos";
import { TASKS_KEY, useMyTasks, useTaskReports, type Task, type TaskReport } from "@/lib/client/tasks";
import { removeFiles } from "@/lib/client/tutor";
import { reportTaskAction, scheduleTaskAction, setTaskStatusAction } from "@/lib/actions/tasks";
import {
  KIND_META,
  SKIP_REASONS,
  STATUS_META,
  UNDO_DONE_MS,
  addDays,
  dailyActiveOn,
  dayIndex,
  dueText,
  mdw,
  reportSummary,
} from "@/lib/tasks";
import { taipeiTodayStr, utcToTaipeiWall } from "@/lib/date";
import { cn } from "@/lib/utils";

/**
 * 交辦給我（被交辦的人）：今天要回報、還沒排進行事曆、已排好、最近完成。
 * mode="today"：放在回饋表單、老師頁最上面，只列今天要處理的；沒有就不顯示。
 * spec：docs/specs/交辦事項-跟催與總表.md
 */
export function MyTasks({ userId, mode = "full" }: { userId: string; mode?: "full" | "today" }) {
  const qc = useQueryClient();
  const tasksQ = useMyTasks(userId);
  const tasks = useMemo(() => tasksQ.data ?? [], [tasksQ.data]);
  const dailyIds = useMemo(() => tasks.filter((t) => t.kind === "daily").map((t) => t.id), [tasks]);
  const reports = useTaskReports(dailyIds).data ?? [];
  const today = taipeiTodayStr();

  const [reporting, setReporting] = useState<{ task: Task; date: string } | null>(null);
  const [scheduling, setScheduling] = useState<Task | null>(null);
  const [statusing, setStatusing] = useState<{ task: Task; status: "done" | "blocked" } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: TASKS_KEY });

  const reportOf = (taskId: string, date: string) =>
    reports.find((r) => r.task_id === taskId && r.report_date === date) ?? null;

  const daily = tasks.filter((t) => dailyActiveOn(t, today) && t.status !== "done");
  const upcoming = tasks.filter((t) => t.kind === "daily" && t.start_date > today);
  const notScheduled = tasks.filter((t) => t.kind !== "daily" && (t.status === "todo" || (t.status === "blocked" && !t.scheduled_event_id)));
  const scheduled = tasks.filter((t) => t.kind !== "daily" && (t.status === "scheduled" || (t.status === "blocked" && !!t.scheduled_event_id)));
  const done = tasks.filter((t) => t.status === "done");
  // 每天要做的期間過了還沒結案：只是讓對方知道結束了，不用動作
  const dailyEnded = tasks.filter((t) => t.kind === "daily" && t.end_date < today && t.status !== "done");

  if (tasksQ.isLoading) return mode === "today" ? null : <ListSkeleton rows={3} />;
  if (tasksQ.error) return mode === "today" ? null : <ErrorState message={(tasksQ.error as Error).message} />;

  const dialogs = (
    <>
      {reporting && (
        <ReportDialog
          task={reporting.task}
          date={reporting.date}
          existing={reportOf(reporting.task.id, reporting.date)}
          onClose={() => setReporting(null)}
          onSaved={refresh}
        />
      )}
      {scheduling && <ScheduleDialog task={scheduling} onClose={() => setScheduling(null)} onSaved={refresh} />}
      {statusing && (
        <StatusDialog
          task={statusing.task}
          status={statusing.status}
          onClose={() => setStatusing(null)}
          onSaved={refresh}
        />
      )}
    </>
  );

  if (mode === "today") {
    const dueDaily = daily.filter((t) => !reportOf(t.id, today));
    const dueOnce = notScheduled.filter((t) => dueText(t.end_date, today).urgent);
    const scheduledToday = scheduled.filter((t) => t.scheduled_at && utcToTaipeiWall(t.scheduled_at).slice(0, 10) <= today);
    if (!dueDaily.length && !dueOnce.length && !scheduledToday.length) return null;
    return (
      <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/40">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <ClipboardList className="size-4" />
          今天的交辦
        </div>
        {dueDaily.map((t) => (
          <div key={t.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0">
              {KIND_META.daily.emoji} {t.title}
              {kidText(t)}
            </span>
            <Button size="sm" onClick={() => setReporting({ task: t, date: today })}>
              回報今天
            </Button>
          </div>
        ))}
        {dueOnce.map((t) => (
          <div key={t.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0">
              {KIND_META[t.kind].emoji} {t.title}
              <span className="ml-1 font-medium text-destructive">{dueText(t.end_date, today).text}，還沒排</span>
            </span>
            <Button size="sm" variant="outline" onClick={() => setScheduling(t)}>
              排進行事曆
            </Button>
          </div>
        ))}
        {scheduledToday.map((t) => (
          <div key={t.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0">
              {KIND_META[t.kind].emoji} {t.title}
              <span className="ml-1 text-muted-foreground">做完了嗎？</span>
            </span>
            <Button size="sm" variant="outline" onClick={() => setStatusing({ task: t, status: "done" })}>
              做完了
            </Button>
          </div>
        ))}
        {dialogs}
      </div>
    );
  }

  if (!tasks.length) {
    return (
      <EmptyState
        icon={ClipboardList}
        title="目前沒有交辦事項"
        description="老闆交辦事情給你時，這裡會列出來，手機也會收到通知。"
      />
    );
  }

  return (
    <div className="space-y-5">
      {daily.length > 0 && (
        <Section title="今天要回報" hint="每天針對這件事回報，跟一般學習回饋分開">
          {daily.map((t) => {
            const r = reportOf(t.id, today);
            const { n, total } = dayIndex(t.start_date, t.end_date, today);
            // 前 3 天（期間內）沒回報的，可以補
            const missed = [1, 2, 3]
              .map((k) => addDays(today, -k))
              .filter((d) => d >= t.start_date && !reportOf(t.id, d));
            return (
              <Card key={t.id} task={t}>
                <div className="text-xs text-muted-foreground">
                  {mdw(t.start_date)}～{mdw(t.end_date)}・第 {n}／{total} 天
                </div>
                {r ? (
                  <div className="space-y-1.5 rounded-md bg-emerald-50 p-2 text-sm dark:bg-emerald-950/40">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-emerald-800 dark:text-emerald-200">
                        <Check className="mr-1 inline size-4" />
                        今天已回報：{reportSummary(r)}
                      </span>
                      <Button size="sm" variant="ghost" onClick={() => setReporting({ task: t, date: today })}>
                        修改
                      </Button>
                    </div>
                    {r.comment && <p className="text-muted-foreground">{r.comment}</p>}
                    <PhotoStrip paths={r.photos} size={44} />
                  </div>
                ) : (
                  <Button className="w-full" onClick={() => setReporting({ task: t, date: today })}>
                    回報今天
                  </Button>
                )}
                {missed.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    沒回報：
                    {missed.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setReporting({ task: t, date: d })}
                        className="rounded border px-1.5 py-0.5 text-foreground hover:bg-accent"
                      >
                        補 {mdw(d)}
                      </button>
                    ))}
                  </div>
                )}
              </Card>
            );
          })}
        </Section>
      )}

      {notScheduled.length > 0 && (
        <Section title="還沒排進行事曆" hint="先選好哪天去做，排好之後系統就不再提醒">
          {notScheduled.map((t) => {
            const due = dueText(t.end_date, today);
            return (
              <Card key={t.id} task={t}>
                <div className={cn("text-sm", due.urgent && "font-medium text-destructive")}>
                  截止 {mdw(t.end_date)}・{due.text}
                </div>
                {t.status === "blocked" && <Blocked task={t} />}
                <div className="flex flex-wrap gap-2">
                  {t.calendar_id && (
                    <Button onClick={() => setScheduling(t)}>
                      <CalendarPlus className="size-4" />
                      排進行事曆
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => setStatusing({ task: t, status: "done" })}>
                    已經做完
                  </Button>
                  <Button variant="ghost" onClick={() => setStatusing({ task: t, status: "blocked" })}>
                    卡住了
                  </Button>
                </div>
              </Card>
            );
          })}
        </Section>
      )}

      {scheduled.length > 0 && (
        <Section title="已排好">
          {scheduled.map((t) => {
            const wall = t.scheduled_at ? utcToTaipeiWall(t.scheduled_at) : "";
            const passed = !!wall && wall.slice(0, 10) <= today;
            return (
              <Card key={t.id} task={t}>
                <div className="text-sm">
                  已排 <b>{wall ? `${mdw(wall.slice(0, 10))} ${wall.slice(11, 16)}` : "—"}</b>
                  <span className="text-muted-foreground">・截止 {mdw(t.end_date)}</span>
                </div>
                {t.status === "blocked" && <Blocked task={t} />}
                {passed && <div className="text-sm font-medium">做完了嗎？</div>}
                <div className="flex flex-wrap gap-2">
                  <Button variant={passed ? "default" : "outline"} onClick={() => setStatusing({ task: t, status: "done" })}>
                    做完了
                  </Button>
                  <Button variant="outline" onClick={() => setScheduling(t)}>
                    改時間
                  </Button>
                  <Button variant="ghost" onClick={() => setStatusing({ task: t, status: "blocked" })}>
                    卡住了
                  </Button>
                </div>
              </Card>
            );
          })}
        </Section>
      )}

      {upcoming.length > 0 && (
        <Section title="即將開始">
          {upcoming.map((t) => (
            <Card key={t.id} task={t}>
              <div className="text-sm text-muted-foreground">
                {mdw(t.start_date)} 開始，每天回報到 {mdw(t.end_date)}
              </div>
            </Card>
          ))}
        </Section>
      )}

      {dailyEnded.length > 0 && (
        <Section title="期間已結束">
          {dailyEnded.map((t) => (
            <Card key={t.id} task={t}>
              <div className="text-sm text-muted-foreground">
                {mdw(t.start_date)}～{mdw(t.end_date)} 已結束，等老闆結案
              </div>
            </Card>
          ))}
        </Section>
      )}

      {done.length > 0 && (
        <Section title="最近完成">
          {done.map((t) => (
            <DoneCard key={t.id} task={t} onSaved={refresh} />
          ))}
        </Section>
      )}
      {dialogs}
    </div>
  );
}

function kidText(t: Task) {
  return t.student_names.length ? <span className="ml-1 text-muted-foreground">（{t.student_names.join("、")}）</span> : null;
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Card({ task: t, children }: { task: Task; children: React.ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border bg-card p-3">
      <div>
        <div className="font-medium">
          {KIND_META[t.kind].emoji} {t.title}
          {kidText(t)}
        </div>
        {t.detail && <p className="mt-0.5 whitespace-pre-wrap text-sm text-muted-foreground">{t.detail}</p>}
        {t.kind === "purchase" && t.budget != null && (
          <p className="text-sm text-muted-foreground">預算 {t.budget.toLocaleString()} 元</p>
        )}
        {t.reply.startsWith("退回：") && (
          <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            {t.reply}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

function Blocked({ task: t }: { task: Task }) {
  return (
    <p className="flex items-start gap-1 text-sm text-amber-800 dark:text-amber-300">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      卡住：{t.blocked_reason}
    </p>
  );
}

function DoneCard({ task: t, onSaved }: { task: Task; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const canUndo = !!t.done_at && openedAt - Date.parse(t.done_at) < UNDO_DONE_MS;
  return (
    <Card task={t}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className={cn("rounded px-1.5 py-0.5 text-xs", STATUS_META.done.cls)}>完成</span>
        {canUndo && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const r = await setTaskStatusAction({
                taskId: t.id,
                status: "undo",
                reply: "",
                blockedReason: "",
                actualCost: null,
                photos: [],
              });
              setBusy(false);
              if (!r.ok) toast.error(r.error);
              else {
                toast.success("已復原成還沒完成");
                onSaved();
              }
            }}
          >
            <Undo2 className="size-4" />
            按錯了，復原
          </Button>
        )}
      </div>
      {t.reply && !t.reply.startsWith("退回：") && <p className="text-sm text-muted-foreground">{t.reply}</p>}
      <PhotoStrip paths={t.photos} size={44} />
    </Card>
  );
}

// ---------------- 回報（每天要做） ----------------

function NumStep({
  value,
  onChange,
  max = 200,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  max?: number;
}) {
  const v = value ?? 0;
  return (
    <div className="flex items-center gap-1">
      <Button type="button" size="icon" variant="outline" className="size-9" onClick={() => onChange(Math.max(0, v - 1))}>
        <Minus className="size-4" />
      </Button>
      <Input
        inputMode="numeric"
        className="h-9 w-14 text-center"
        value={value ?? ""}
        onChange={(e) => {
          const n = e.target.value.replace(/\D/g, "");
          onChange(n === "" ? null : Math.min(max, Number(n)));
        }}
      />
      <Button type="button" size="icon" variant="outline" className="size-9" onClick={() => onChange(Math.min(max, v + 1))}>
        <Plus className="size-4" />
      </Button>
    </div>
  );
}

function ReportDialog({
  task: t,
  date,
  existing,
  onClose,
  onSaved,
}: {
  task: Task;
  date: string;
  existing: TaskReport | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const practice = t.report_template === "practice";
  // 交辦的事項裡有「5 題」就預設 5 題
  const guess = Number(/(\d+)\s*題/.exec(t.title)?.[1] ?? "") || null;
  const [did, setDid] = useState(existing?.did ?? true);
  const [skip, setSkip] = useState(existing?.skip_reason ?? "");
  const [total, setTotal] = useState<number | null>(existing?.total_q ?? guess);
  const [correct, setCorrect] = useState<number | null>(existing?.correct_q ?? null);
  const [ind, setInd] = useState<number | null>(existing?.independent_q ?? null);
  const [hint, setHint] = useState<number | null>(existing?.hinted_q ?? null);
  const [shown, setShown] = useState<number | null>(existing?.shown_q ?? null);
  const [showWays, setShowWays] = useState(!!(existing?.independent_q || existing?.hinted_q || existing?.shown_q));
  const [comment, setComment] = useState(existing?.comment ?? "");
  const [kept, setKept] = useState<string[]>(existing?.photos ?? []);
  const [added, setAdded] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const waysSum = (ind ?? 0) + (hint ?? 0) + (shown ?? 0);
  const correctShown = showWays && waysSum > 0 ? waysSum : correct;

  async function save() {
    setBusy(true);
    const up = await uploadTaskPhotos(t.id, added);
    if (up.failed) toast.warning(`${up.failed} 張照片傳不上去，其他照常存`);
    const r = await reportTaskAction({
      taskId: t.id,
      date,
      did,
      skipReason: did ? "" : skip,
      totalQ: practice && did ? total : null,
      correctQ: practice && did ? correctShown : null,
      independentQ: practice && did && showWays ? ind : null,
      hintedQ: practice && did && showWays ? hint : null,
      shownQ: practice && did && showWays ? shown : null,
      comment,
      photos: [...kept, ...up.paths],
    });
    setBusy(false);
    if (!r.ok) {
      // 存不進去：剛傳的照片刪掉，免得留下沒人用的檔
      await removeFiles(up.paths);
      toast.error(r.error);
      return;
    }
    toast.success("回報好了");
    onSaved();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            回報 {mdw(date)}：{t.title}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant={did ? "default" : "outline"} onClick={() => setDid(true)}>
              做了
            </Button>
            <Button type="button" variant={!did ? "default" : "outline"} onClick={() => setDid(false)}>
              今天沒做
            </Button>
          </div>
          {!did ? (
            <div className="space-y-1.5">
              <div className="text-sm font-medium">為什麼沒做</div>
              <div className="flex flex-wrap gap-1.5">
                {SKIP_REASONS.map((s) => (
                  <Button key={s} type="button" size="sm" variant={skip === s ? "default" : "outline"} onClick={() => setSkip(s)}>
                    {s}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            practice && (
              <div className="space-y-3 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">共幾題</span>
                  <NumStep value={total} onChange={setTotal} />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">答對幾題</span>
                  {showWays && waysSum > 0 ? (
                    <span className="text-lg font-semibold">{waysSum}</span>
                  ) : (
                    <NumStep value={correct} onChange={setCorrect} max={total ?? 200} />
                  )}
                </div>
                {!showWays ? (
                  <button type="button" className="text-sm text-primary underline" onClick={() => setShowWays(true)}>
                    分開記：自己做對／提示後對／示範後對（選填）
                  </button>
                ) : (
                  <div className="space-y-2 border-t pt-2">
                    {(
                      [
                        ["自己做對", ind, setInd],
                        ["提示後做對", hint, setHint],
                        ["示範後做對", shown, setShown],
                      ] as const
                    ).map(([label, v, set]) => (
                      <div key={label} className="flex items-center justify-between gap-2">
                        <span className="text-sm">{label}</span>
                        <NumStep value={v} onChange={set} max={total ?? 200} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          )}
          <div className="space-y-1.5">
            <div className="text-sm font-medium">老師的看法</div>
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              placeholder={did ? "例：第 4 題單位換算又錯，提示後會；計算過程有寫清楚" : "補充（選填）"}
            />
          </div>
          <PhotoField
            label={practice ? "照片（小孩的計算過程）" : "照片（選填）"}
            kept={kept}
            onKeptChange={setKept}
            added={added}
            onAddedChange={setAdded}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={save} disabled={busy || (!did && !skip)}>
            {busy ? "存檔中…" : existing ? "存修改" : "送出回報"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- 排進行事曆 ----------------

function ScheduleDialog({ task: t, onClose, onSaved }: { task: Task; onClose: () => void; onSaved: () => void }) {
  const today = taipeiTodayStr();
  const wall = t.scheduled_at ? utcToTaipeiWall(t.scheduled_at) : "";
  const [date, setDate] = useState(wall ? wall.slice(0, 10) : today <= t.end_date ? today : t.end_date);
  const [start, setStart] = useState(wall ? wall.slice(11, 16) : "15:00");
  const [end, setEnd] = useState(() => {
    const [h, m] = (wall ? wall.slice(11, 16) : "15:00").split(":").map(Number);
    return `${String(Math.min(23, h + 1)).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  });
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>排進行事曆</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm">
            {t.title}
            {kidText(t)}
            <br />
            <span className="text-muted-foreground">要在 {mdw(t.end_date)} 前完成</span>
          </p>
          <label className="block space-y-1">
            <span className="text-sm font-medium">哪一天</span>
            <Input
              type="date"
              className="appearance-none"
              value={date}
              min={today}
              max={t.end_date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block min-w-0 space-y-1">
              <span className="text-sm font-medium">開始</span>
              <Input type="time" className="w-full min-w-0 appearance-none" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="block min-w-0 space-y-1">
              <span className="text-sm font-medium">結束</span>
              <Input type="time" className="w-full min-w-0 appearance-none" value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">排好後老闆的行事曆看得到；系統不會再提醒你排。</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            disabled={busy || !date}
            onClick={async () => {
              setBusy(true);
              const r = await scheduleTaskAction({ taskId: t.id, date, start, end });
              setBusy(false);
              if (!r.ok) return toast.error(r.error);
              toast.success(`已排進行事曆：${mdw(date)} ${start}`);
              onSaved();
              onClose();
            }}
          >
            {busy ? "排入中…" : "排進去"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- 完成／卡住 ----------------

function StatusDialog({
  task: t,
  status,
  onClose,
  onSaved,
}: {
  task: Task;
  status: "done" | "blocked";
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reply, setReply] = useState(t.reply.startsWith("退回：") ? "" : t.reply);
  const [reason, setReason] = useState(t.blocked_reason);
  const [cost, setCost] = useState(t.actual_cost != null ? String(t.actual_cost) : "");
  const [kept, setKept] = useState<string[]>(t.photos);
  const [added, setAdded] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const done = status === "done";

  async function save() {
    setBusy(true);
    const up = await uploadTaskPhotos(t.id, added);
    if (up.failed) toast.warning(`${up.failed} 張照片傳不上去，其他照常存`);
    const r = await setTaskStatusAction({
      taskId: t.id,
      status,
      reply,
      blockedReason: done ? "" : reason,
      actualCost: t.kind === "purchase" && cost !== "" ? Number(cost) : null,
      photos: [...kept, ...up.paths],
    });
    setBusy(false);
    if (!r.ok) {
      await removeFiles(up.paths);
      toast.error(r.error);
      return;
    }
    toast.success(done ? "已回報完成，老闆會收到通知" : "已告訴老闆卡在哪裡");
    onSaved();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {done ? "做完了" : "卡住了"}：{t.title}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {!done && (
            <label className="block space-y-1">
              <span className="text-sm font-medium">卡在哪裡（必填）</span>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="例：眼科這週都約滿，最快下週二" />
            </label>
          )}
          {done && t.kind === "purchase" && (
            <label className="block space-y-1">
              <span className="text-sm font-medium">實際花費（元）</span>
              <Input
                inputMode="numeric"
                value={cost}
                onChange={(e) => setCost(e.target.value.replace(/\D/g, ""))}
                placeholder={t.budget != null ? `預算 ${t.budget.toLocaleString()}` : ""}
              />
            </label>
          )}
          <label className="block space-y-1">
            <span className="text-sm font-medium">{done ? "回覆（選填）" : "補充（選填）"}</span>
            <Textarea
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              rows={2}
              placeholder={done ? "例：已拿到散瞳劑，醫生說度數沒變" : ""}
            />
          </label>
          <PhotoField
            label={t.kind === "purchase" ? "照片（收據、買到的東西，選填）" : "照片（選填）"}
            kept={kept}
            onKeptChange={setKept}
            added={added}
            onAddedChange={setAdded}
          />
          {done && <p className="text-xs text-muted-foreground">按錯了 24 小時內可以復原。</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={save} disabled={busy || (!done && !reason.trim())}>
            {busy ? "存檔中…" : done ? "回報完成" : "告訴老闆"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
