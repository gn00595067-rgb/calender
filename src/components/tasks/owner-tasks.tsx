"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ClipboardList, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PageHeader } from "@/components/app/page-header";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/app/states";
import { useAppData } from "@/components/app/app-data";
import { PhotoStrip } from "./task-photos";
import {
  TASKS_KEY,
  useOwnerTasks,
  useTaskPeople,
  useTaskReports,
  type Task,
  type TaskReport,
} from "@/lib/client/tasks";
import { deleteTaskAction, ownerTaskAction, saveTaskAction, type TaskInput } from "@/lib/actions/tasks";
import {
  KIND_META,
  STATUS_META,
  addDays,
  dueText,
  md,
  mdw,
  reportSummary,
  type TaskKind,
} from "@/lib/tasks";
import { taipeiTodayStr, utcToTaipeiWall } from "@/lib/date";
import { cn } from "@/lib/utils";

const selectCls =
  "h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Filter = "open" | "done" | "all";

/** 這件有沒有新東西老闆還沒看（完成、卡住、每日回報） */
function isUnseen(t: Task, reports: TaskReport[]): boolean {
  if (!t.owner_seen_at && t.status_changed_at && (t.status === "done" || t.status === "blocked")) return true;
  return reports.some((r) => r.task_id === t.id && !r.owner_seen_at);
}

/** 狀態文字：每天要做＝今天回報了沒；期限型＝還沒排／已排 12/18／逾期 */
function stateOf(t: Task, reports: TaskReport[], today: string): { text: string; cls: string; late: boolean } {
  if (t.closed_at) return { text: "已結案", cls: "bg-muted text-muted-foreground", late: false };
  if (t.status === "done") return { text: "完成", cls: STATUS_META.done.cls, late: false };
  if (t.status === "blocked") return { text: "卡住了", cls: STATUS_META.blocked.cls, late: false };
  if (t.kind === "daily") {
    if (t.start_date > today) return { text: `${md(t.start_date)} 開始`, cls: STATUS_META.todo.cls, late: false };
    if (t.end_date < today) return { text: "期間結束", cls: STATUS_META.todo.cls, late: false };
    // 昨天（期間內）沒回報 → 紅
    const y = addDays(today, -1);
    const missY = y >= t.start_date && !reports.some((r) => r.task_id === t.id && r.report_date === y);
    const todayR = reports.find((r) => r.task_id === t.id && r.report_date === today);
    if (todayR) return { text: "今天已回報", cls: STATUS_META.done.cls, late: false };
    return missY
      ? { text: `${md(y)} 沒回報`, cls: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200", late: true }
      : { text: "今天還沒回報", cls: STATUS_META.todo.cls, late: false };
  }
  const due = dueText(t.end_date, today);
  if (due.overdue) return { text: due.text, cls: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200", late: true };
  if (t.status === "scheduled" && t.scheduled_at) {
    const w = utcToTaipeiWall(t.scheduled_at);
    return { text: `已排 ${md(w.slice(0, 10))} ${w.slice(11, 16)}`, cls: STATUS_META.scheduled.cls, late: false };
  }
  return { text: `還沒排・${due.text}`, cls: due.urgent ? STATUS_META.blocked.cls : STATUS_META.todo.cls, late: false };
}

/**
 * 交辦事項總表（老闆）：每人一張卡、清單、每日回報表、新增／修改交辦。
 * spec：docs/specs/交辦事項-跟催與總表.md
 */
export function OwnerTasks() {
  const { me } = useAppData();
  const qc = useQueryClient();
  const tasksQ = useOwnerTasks(me.id);
  const tasks = useMemo(() => tasksQ.data ?? [], [tasksQ.data]);
  const people = useTaskPeople(me.id).data;
  const taskIds = useMemo(() => tasks.map((t) => t.id), [tasks]);
  const reportsData = useTaskReports(taskIds).data;
  const reports = useMemo(() => reportsData ?? [], [reportsData]);
  const today = taipeiTodayStr();
  const [filter, setFilter] = useState<Filter>("open");
  const [who, setWho] = useState<string | null>(null);
  const [editing, setEditing] = useState<Task | "new" | null>(null);
  // 推播點進來：/tasks?open=<id>
  const params = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(() => params.get("open"));
  const refresh = () => qc.invalidateQueries({ queryKey: TASKS_KEY });

  const open = (t: Task) => !t.closed_at && t.status !== "done";
  const byPerson = useMemo(() => {
    const m = new Map<string, { total: number; unscheduled: number; late: number; blocked: number; unseen: number }>();
    for (const t of tasks) {
      const unseenDone = !open(t) && isUnseen(t, reports);
      if (!open(t) && !unseenDone) continue;
      const s = m.get(t.contact_id) ?? { total: 0, unscheduled: 0, late: 0, blocked: 0, unseen: 0 };
      if (unseenDone) {
        s.unseen++;
        m.set(t.contact_id, s);
        continue;
      }
      s.total++;
      if (t.kind !== "daily" && t.status === "todo") s.unscheduled++;
      if (t.status === "blocked") s.blocked++;
      if (stateOf(t, reports, today).late) s.late++;
      if (isUnseen(t, reports)) s.unseen++;
      m.set(t.contact_id, s);
    }
    return m;
  }, [tasks, reports, today]);

  const shown = tasks
    // 剛完成、老闆還沒看過的，也留在「未完成」讓她看到
    .filter((t) => (filter === "open" ? open(t) || isUnseen(t, reports) : filter === "done" ? !open(t) : true))
    .filter((t) => !who || t.contact_id === who)
    // 有新回報的、逾期的排前面，其他照截止日
    .sort((a, b) => {
      const ua = isUnseen(a, reports) ? 0 : 1;
      const ub = isUnseen(b, reports) ? 0 : 1;
      if (ua !== ub) return ua - ub;
      return a.end_date.localeCompare(b.end_date);
    });
  const nameOf = (id: string) => people?.names.get(id) ?? "";

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="交辦事項"
        description="交辦給老師、員工的事：每天要回報的、期限前要做完的，進度都在這裡。"
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus className="size-4" />
            交辦
          </Button>
        }
      />

      {tasksQ.isLoading ? (
        <ListSkeleton rows={4} />
      ) : tasksQ.error ? (
        <ErrorState message={(tasksQ.error as Error).message} />
      ) : tasks.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title="還沒有交辦事項"
          description="按右上「交辦」：例如考前兩週每天測 5 題、這週內帶小孩檢查眼睛。對方要有 ExecCal 帳號才收得到。"
        />
      ) : (
        <div className="space-y-4">
          {byPerson.size > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {[...byPerson].map(([cid, s]) => (
                <button
                  key={cid}
                  type="button"
                  onClick={() => setWho(who === cid ? null : cid)}
                  className={cn(
                    "rounded-lg border p-2.5 text-left transition-colors hover:bg-accent",
                    who === cid && "border-primary ring-1 ring-primary",
                  )}
                >
                  <div className="flex items-center justify-between font-medium">
                    {nameOf(cid) || "（人物）"}
                    {s.unseen > 0 && <span className="rounded-full bg-destructive px-1.5 text-xs leading-5 text-white">新 {s.unseen}</span>}
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    進行中 {s.total}
                    {s.unscheduled > 0 && `｜還沒排 ${s.unscheduled}`}
                    {s.late > 0 && <span className="text-destructive">｜逾期／沒回報 {s.late}</span>}
                    {s.blocked > 0 && <span className="text-amber-700">｜卡住 {s.blocked}</span>}
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="flex gap-1.5">
            {(
              [
                ["open", "未完成"],
                ["done", "已完成"],
                ["all", "全部"],
              ] as const
            ).map(([k, label]) => (
              <Button key={k} size="sm" variant={filter === k ? "default" : "outline"} onClick={() => setFilter(k)}>
                {label}
              </Button>
            ))}
            {who && (
              <Button size="sm" variant="ghost" onClick={() => setWho(null)}>
                只看 {nameOf(who)} ✕
              </Button>
            )}
          </div>

          {shown.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">這裡沒有交辦</p>
          ) : (
            <div className="space-y-2">
              {shown.map((t) => (
                <TaskRow
                  key={t.id}
                  task={t}
                  reports={reports.filter((r) => r.task_id === t.id)}
                  person={nameOf(t.contact_id)}
                  today={today}
                  expanded={openId === t.id}
                  onToggle={() => setOpenId(openId === t.id ? null : t.id)}
                  onEdit={() => setEditing(t)}
                  onChanged={refresh}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {editing && (
        <TaskForm
          task={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      )}
    </div>
  );
}

function TaskRow({
  task: t,
  reports,
  person,
  today,
  expanded,
  onToggle,
  onEdit,
  onChanged,
}: {
  task: Task;
  reports: TaskReport[];
  person: string;
  today: string;
  expanded: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const st = stateOf(t, reports, today);
  const unseen = isUnseen(t, reports);
  const latest = reports[0];
  const [busy, setBusy] = useState(false);
  const [redo, setRedo] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);

  // 展開＝看過了
  useEffect(() => {
    if (expanded && unseen) {
      void ownerTaskAction(t.id, "seen").then((r) => r.ok && onChanged());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);

  async function op(o: "close" | "reopen" | "stop" | "resume" | "redo", note?: string) {
    setBusy(true);
    const r = await ownerTaskAction(t.id, o, note);
    setBusy(false);
    if (!r.ok) return toast.error(r.error);
    toast.success(
      { close: "已結案", reopen: "已重新打開", stop: "不再提醒對方", resume: "恢復提醒", redo: "已退回，對方會收到通知" }[o],
    );
    setRedo(null);
    onChanged();
  }

  return (
    <div className={cn("rounded-lg border bg-card", unseen && "border-primary/60")}>
      <button type="button" onClick={onToggle} className="flex w-full items-start gap-2 p-3 text-left">
        {expanded ? <ChevronDown className="mt-0.5 size-4 shrink-0" /> : <ChevronRight className="mt-0.5 size-4 shrink-0" />}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">
              {KIND_META[t.kind].emoji} {t.title}
            </span>
            {unseen && <span className="rounded-full bg-destructive px-1.5 text-xs leading-5 text-white">新</span>}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>交給 {person}</span>
            {t.student_names.length > 0 && <span>・{t.student_names.join("、")}</span>}
            <span>・{t.kind === "daily" ? `${md(t.start_date)}～${md(t.end_date)} 每天` : `${mdw(t.end_date)} 前`}</span>
            <span className={cn("rounded px-1.5 py-0.5", st.cls)}>{st.text}</span>
          </div>
          {t.kind === "daily" && latest && (
            <div className="text-sm">
              最新 {md(latest.report_date)}：{reportSummary(latest)}
              {latest.comment && <span className="text-muted-foreground">・{latest.comment}</span>}
            </div>
          )}
          {t.kind !== "daily" && (t.status === "done" || t.status === "blocked") && (
            <div className="text-sm">
              {t.status === "blocked" ? `卡住：${t.blocked_reason}` : t.reply || "已完成"}
              {t.kind === "purchase" && t.actual_cost != null && (
                <span className="text-muted-foreground">
                  ・花費 {t.actual_cost.toLocaleString()}
                  {t.budget != null && `／預算 ${t.budget.toLocaleString()}`}
                </span>
              )}
            </div>
          )}
        </div>
      </button>

      {expanded && (
        <div className="space-y-3 border-t px-3 pt-2 pb-3">
          {t.detail && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{t.detail}</p>}
          {t.kind === "daily" ? (
            <DailyTable task={t} reports={reports} today={today} />
          ) : (
            <div className="space-y-1.5 text-sm">
              {t.scheduled_at && (
                <div>
                  排在：{mdw(utcToTaipeiWall(t.scheduled_at).slice(0, 10))} {utcToTaipeiWall(t.scheduled_at).slice(11, 16)}
                </div>
              )}
              {t.kind === "purchase" && (
                <div>
                  預算 {t.budget != null ? t.budget.toLocaleString() : "—"}・實際 {t.actual_cost != null ? t.actual_cost.toLocaleString() : "—"}
                </div>
              )}
              {t.reply && <div>回覆：{t.reply}</div>}
              {t.done_at && <div className="text-muted-foreground">完成於 {utcToTaipeiWall(t.done_at).replace("T", " ")}</div>}
              <PhotoStrip paths={t.photos} size={72} />
            </div>
          )}

          {redo !== null ? (
            <div className="space-y-2 rounded-md border p-2">
              <Textarea value={redo} onChange={(e) => setRedo(e.target.value)} rows={2} placeholder="要對方再做什麼（會推播給對方）" />
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => op("redo", redo)}>
                  退回
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRedo(null)}>
                  取消
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {t.closed_at ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => op("reopen")}>
                  重新打開
                </Button>
              ) : (
                <>
                  <Button size="sm" disabled={busy} onClick={() => op("close")}>
                    結案
                  </Button>
                  {(t.status === "done" || t.kind === "daily") && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setRedo("")}>
                      退回重做
                    </Button>
                  )}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => op(t.stop_reminding ? "resume" : "stop")}>
                    {t.stop_reminding ? "恢復提醒" : "不用再提醒"}
                  </Button>
                  <Button size="sm" variant="outline" onClick={onEdit}>
                    修改
                  </Button>
                </>
              )}
              {confirmDel ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    const r = await deleteTaskAction(t.id);
                    setBusy(false);
                    if (!r.ok) return toast.error(r.error);
                    toast.success("已刪除（排進行事曆的行程會留著）");
                    onChanged();
                  }}
                >
                  確定刪除（回報也會刪掉）
                </Button>
              ) : (
                <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirmDel(true)}>
                  刪除
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 每日回報表：期間內到今天為止每一天一列，沒回報的標紅 */
function DailyTable({ task: t, reports, today }: { task: Task; reports: TaskReport[]; today: string }) {
  const last = t.end_date < today ? t.end_date : today;
  const days: string[] = [];
  for (let d = last; d >= t.start_date && days.length < 60; d = addDays(d, -1)) days.push(d);
  if (!days.length) return <p className="text-sm text-muted-foreground">{mdw(t.start_date)} 才開始</p>;
  const got = reports.filter((r) => r.did).length;
  return (
    <div className="space-y-2">
      <div className="text-sm text-muted-foreground">
        已回報 {reports.length}／{days.length} 天（有做 {got} 天）
        {t.report_template === "practice" && (() => {
          const tot = reports.reduce((s, r) => s + (r.total_q ?? 0), 0);
          const cor = reports.reduce((s, r) => s + (r.correct_q ?? 0), 0);
          return tot ? `・累計 ${tot} 題對 ${cor}（${Math.round((cor / tot) * 100)}%）` : "";
        })()}
      </div>
      <div className="divide-y rounded-md border">
        {days.map((d) => {
          const r = reports.find((x) => x.report_date === d);
          return (
            <div key={d} className="space-y-1 p-2 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="w-20 shrink-0 font-medium">{mdw(d)}</span>
                {r ? (
                  <span className={cn(!r.did && "text-amber-700")}>{reportSummary(r)}</span>
                ) : (
                  <span className="text-destructive">{d === today ? "今天還沒回報" : "沒回報"}</span>
                )}
                {r && !r.owner_seen_at && <span className="rounded-full bg-destructive px-1.5 text-xs leading-5 text-white">新</span>}
              </div>
              {r?.comment && <p className="text-muted-foreground">{r.comment}</p>}
              {r && <PhotoStrip paths={r.photos} size={64} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------- 新增／修改 ----------------

function TaskForm({ task, onClose, onSaved }: { task: Task | null; onClose: () => void; onSaved: () => void }) {
  const { me, ownedCalendars } = useAppData();
  const people = useTaskPeople(me.id).data;
  const today = taipeiTodayStr();
  const [kind, setKind] = useState<TaskKind>(task?.kind ?? "daily");
  const [contactId, setContactId] = useState(task?.contact_id ?? "");
  const [kids, setKids] = useState<string[]>(task?.student_contact_ids ?? []);
  const [title, setTitle] = useState(task?.title ?? "");
  const [detail, setDetail] = useState(task?.detail ?? "");
  const [start, setStart] = useState(task?.start_date ?? today);
  const [end, setEnd] = useState(task?.end_date ?? addDays(today, kind === "daily" ? 13 : 4));
  const [template, setTemplate] = useState(task?.report_template ?? "practice");
  const [budget, setBudget] = useState(task?.budget != null ? String(task.budget) : "");
  const [calendarId, setCalendarId] = useState<string>(task?.calendar_id ?? "");
  const [busy, setBusy] = useState(false);

  // 排進哪個行事曆：沒選過就挑名字有小孩名字的分類，否則第一個
  const autoCal = useMemo(() => {
    const kidNames = kids.map((k) => people?.names.get(k) ?? "").filter(Boolean);
    return (
      ownedCalendars.find((c) => kidNames.some((n) => c.name.includes(n)))?.id ?? ownedCalendars[0]?.id ?? ""
    );
  }, [kids, people, ownedCalendars]);
  const cal = calendarId || autoCal;

  async function save() {
    setBusy(true);
    const input: TaskInput = {
      id: task?.id,
      kind,
      contactId,
      studentIds: kids,
      calendarId: kind === "daily" ? null : cal || null,
      title,
      detail,
      startDate: kind === "daily" ? start : (task?.start_date ?? today),
      endDate: end,
      reportTemplate: template,
      budget: kind === "purchase" && budget !== "" ? Number(budget) : null,
    };
    const r = await saveTaskAction(input);
    setBusy(false);
    if (!r.ok) return toast.error(r.error);
    toast.success(task ? "已修改" : "已交辦，對方會收到通知");
    onSaved();
    onClose();
  }

  const noPeople = people && people.assignable.length === 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{task ? "修改交辦" : "交辦一件事"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {!task && (
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(KIND_META) as TaskKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setKind(k);
                    setEnd(addDays(today, k === "daily" ? 13 : 4));
                  }}
                  className={cn(
                    "rounded-lg border p-2 text-center text-sm transition-colors",
                    kind === k ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
                  )}
                >
                  <div className="text-lg">{KIND_META[k].emoji}</div>
                  {KIND_META[k].label}
                </button>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">{KIND_META[kind].hint}</p>

          <label className="block space-y-1">
            <span className="text-sm font-medium">交給誰</span>
            {noPeople ? (
              <p className="text-sm text-amber-700">
                還沒有可以交辦的人。到「人物管理」幫老師或員工建立登入帳號，他們才收得到交辦。
              </p>
            ) : (
              <select className={selectCls} value={contactId} onChange={(e) => setContactId(e.target.value)}>
                <option value="">請選擇</option>
                {people?.assignable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
          </label>

          {people && people.family.length > 0 && (
            <div className="space-y-1">
              <span className="text-sm font-medium">哪個小孩（選填）</span>
              <div className="flex flex-wrap gap-1.5">
                {people.family.map((f) => {
                  const on = kids.includes(f.id);
                  return (
                    <Button
                      key={f.id}
                      type="button"
                      size="sm"
                      variant={on ? "default" : "outline"}
                      onClick={() => setKids(on ? kids.filter((x) => x !== f.id) : [...kids, f.id])}
                    >
                      {f.name}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          <label className="block space-y-1">
            <span className="text-sm font-medium">事項</span>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                kind === "daily" ? "例：考前每天測 5 題數學" : kind === "deadline" ? "例：帶妹妹檢查眼睛、拿散瞳劑" : "例：耶誕活動採購"
              }
            />
          </label>

          {kind === "daily" ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <label className="block min-w-0 space-y-1">
                  <span className="text-sm font-medium">從</span>
                  <Input type="date" className="w-full min-w-0 appearance-none" value={start} onChange={(e) => setStart(e.target.value)} />
                </label>
                <label className="block min-w-0 space-y-1">
                  <span className="text-sm font-medium">到</span>
                  <Input type="date" className="w-full min-w-0 appearance-none" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
                </label>
              </div>
              <div className="space-y-1">
                <span className="text-sm font-medium">每天要回報什麼</span>
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" variant={template === "practice" ? "default" : "outline"} onClick={() => setTemplate("practice")}>
                    練習題（題數、答對）
                  </Button>
                  <Button type="button" variant={template === "check" ? "default" : "outline"} onClick={() => setTemplate("check")}>
                    只要勾有沒有做
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">兩種都可以附照片、寫一句老師的看法。</p>
              </div>
            </>
          ) : (
            <>
              <label className="block space-y-1">
                <span className="text-sm font-medium">截止日</span>
                <Input type="date" className="w-full min-w-0 appearance-none" value={end} min={today} onChange={(e) => setEnd(e.target.value)} />
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-medium">對方排進哪個行事曆</span>
                <select className={selectCls} value={cal} onChange={(e) => setCalendarId(e.target.value)}>
                  {ownedCalendars.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-muted-foreground">對方按「排進行事曆」時，行程建在這裡，你看得到。</span>
              </label>
              {kind === "purchase" && (
                <label className="block space-y-1">
                  <span className="text-sm font-medium">預算（元，選填）</span>
                  <Input inputMode="numeric" value={budget} onChange={(e) => setBudget(e.target.value.replace(/\D/g, ""))} />
                </label>
              )}
            </>
          )}

          <label className="block space-y-1">
            <span className="text-sm font-medium">補充說明（選填）</span>
            <Textarea
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              rows={3}
              placeholder={kind === "purchase" ? "例：要買的東西、找老師的條件、場地" : "例：題目從講義第 3 單元出"}
            />
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={save} disabled={busy || !contactId || !title.trim()}>
            {busy ? "存檔中…" : task ? "存修改" : "交辦"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
