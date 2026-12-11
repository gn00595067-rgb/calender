"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, X, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ackNoteItemAction } from "@/lib/actions/notes";
import {
  HANDOFF_KINDS,
  isHandoff,
  KIND_META,
  subjectRank,
  type ItemDraft,
  type ItemKind,
  type NoteItemView,
} from "@/lib/note-items";
import type { PersonLite } from "@/lib/learning";
import { cn } from "@/lib/utils";

/**
 * 老師回饋的學習項目＋交接清單（0044）：整理確認用的編輯器、已存項目的顯示（家長可勾）。
 * spec：docs/specs/老師回饋-交接清單與週整理.md
 */

const KIND_COLOR: Record<ItemKind, string> = {
  learn: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
  talent: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200",
  bring: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200",
  sign: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200",
  care: "bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-950 dark:text-fuchsia-200",
  done: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
};

export function KindBadge({ kind, className }: { kind: ItemKind; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap",
        KIND_COLOR[kind],
        className,
      )}
    >
      {KIND_META[kind].emoji} {KIND_META[kind].short}
    </span>
  );
}

const selectCls = "h-9 rounded-md border bg-background px-2 text-sm text-foreground";

/** 整理確認：每筆可改種類、小孩、科目、內容，可刪、可加 */
export function ItemsEditor({
  items,
  onChange,
  subjects,
}: {
  items: ItemDraft[];
  onChange: (items: ItemDraft[]) => void;
  subjects: PersonLite[];
}) {
  const update = (i: number, patch: Partial<ItemDraft>) =>
    onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const remove = (i: number) => onChange(items.filter((_, j) => j !== i));
  const add = (kind: ItemKind) =>
    onChange([...items, { kind, studentId: null, subject: "", content: "", weekendCheck: false }]);

  const learnIdx = items.map((it, i) => [it, i] as const).filter(([it]) => !isHandoff(it.kind));
  const handIdx = items.map((it, i) => [it, i] as const).filter(([it]) => isHandoff(it.kind));

  const studentSelect = (it: ItemDraft, i: number) =>
    subjects.length > 1 && (
      <select
        value={it.studentId ?? ""}
        onChange={(e) => update(i, { studentId: e.target.value || null })}
        className={selectCls}
        aria-label="哪個小孩"
      >
        <option value="">都有</option>
        {subjects.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    );

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <p className="text-sm font-semibold">📘 學習（本週整理會用到）</p>
        {learnIdx.length === 0 && <p className="text-xs text-muted-foreground">沒有整理出學習項目。</p>}
        {learnIdx.map(([it, i]) => (
          <div key={i} className="flex flex-wrap items-center gap-1.5 rounded-md border bg-background p-1.5">
            <select
              value={it.kind}
              onChange={(e) => update(i, { kind: e.target.value as ItemKind })}
              className={selectCls}
              aria-label="種類"
            >
              <option value="learn">學習</option>
              <option value="talent">才藝</option>
            </select>
            {studentSelect(it, i)}
            <Input
              value={it.subject}
              onChange={(e) => update(i, { subject: e.target.value })}
              placeholder={it.kind === "talent" ? "鋼琴" : "科目"}
              className="h-9 w-20"
            />
            <Input
              value={it.content}
              onChange={(e) => update(i, { content: e.target.value })}
              placeholder={it.kind === "talent" ? "練哪一首、哪一段、多久" : "做了什麼，例：數習 p.93"}
              className="h-9 min-w-40 flex-1"
            />
            <button type="button" onClick={() => remove(i)} className="p-1 text-muted-foreground hover:text-destructive" aria-label="刪除">
              <X className="size-4" />
            </button>
          </div>
        ))}
        <div className="flex gap-1.5">
          <Button type="button" size="sm" variant="ghost" onClick={() => add("learn")}>
            <Plus className="size-3.5" />學習
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => add("talent")}>
            <Plus className="size-3.5" />才藝
          </Button>
        </div>
      </div>

      <div className="space-y-1.5">
        <p className="text-sm font-semibold">📋 交接給家長（家長會收到通知、一項一項勾）</p>
        {handIdx.length === 0 && <p className="text-xs text-muted-foreground">沒有要交接的事。</p>}
        {handIdx.map(([it, i]) => (
          <div key={i} className="flex flex-wrap items-center gap-1.5 rounded-md border bg-background p-1.5">
            <select
              value={it.kind}
              onChange={(e) => update(i, { kind: e.target.value as ItemKind })}
              className={selectCls}
              aria-label="種類"
            >
              {HANDOFF_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_META[k].emoji} {KIND_META[k].short}
                </option>
              ))}
            </select>
            {studentSelect(it, i)}
            <Input
              value={it.content}
              onChange={(e) => update(i, { content: e.target.value })}
              placeholder="例：明天帶回磅秤"
              className="h-9 min-w-40 flex-1"
            />
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={it.weekendCheck}
                onChange={(e) => update(i, { weekendCheck: e.target.checked })}
              />
              週末檢查
            </label>
            <button type="button" onClick={() => remove(i)} className="p-1 text-muted-foreground hover:text-destructive" aria-label="刪除">
              <X className="size-4" />
            </button>
          </div>
        ))}
        <div className="flex flex-wrap gap-1.5">
          {HANDOFF_KINDS.map((k) => (
            <Button key={k} type="button" size="sm" variant="ghost" onClick={() => add(k)}>
              <Plus className="size-3.5" />
              {KIND_META[k].short}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">「明早提醒」會在隔天早上 6:50 再推播給家長一次。</p>
      </div>
    </div>
  );
}

/** 已存的項目轉回草稿（老師按「修改」時） */
export function toDrafts(items: NoteItemView[]): ItemDraft[] {
  return items.map((i) => ({
    kind: i.kind,
    studentId: i.student_contact_id,
    subject: i.subject,
    content: i.content,
    weekendCheck: i.weekend_check,
  }));
}

/** 勾選框（家長）；老師看到的是「家長已看」 */
export function AckBox({
  item,
  canAck,
  invalidate = true,
}: {
  item: Pick<NoteItemView, "id" | "kind" | "acked_at">;
  canAck: boolean;
  invalidate?: boolean;
}) {
  const qc = useQueryClient();
  const [pending, start] = useTransition();
  const acked = !!item.acked_at;
  if (!canAck)
    return acked ? (
      <span className="shrink-0 text-xs text-emerald-700 dark:text-emerald-400">家長已看 ✓</span>
    ) : null;
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await ackNoteItemAction(item.id, !acked);
          if (!res.ok) {
            toast.error(res.error);
            return;
          }
          if (invalidate) await qc.invalidateQueries({ queryKey: ["note-items"] });
        })
      }
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium touch:px-3 touch:py-2",
        acked
          ? "border-emerald-600 bg-emerald-600 text-white"
          : "border-input bg-background text-foreground hover:bg-muted",
      )}
    >
      {acked && <Check className="size-3.5" />}
      {KIND_META[item.kind].ack}
    </button>
  );
}

/** 一則回饋底下：學習（依小孩）＋交接清單 */
export function ItemsView({
  items,
  subjects,
  canAck,
}: {
  items: NoteItemView[];
  subjects: PersonLite[];
  canAck: boolean;
}) {
  const nameOf = (id: string | null) =>
    id ? (subjects.find((s) => s.id === id)?.name ?? "") : subjects.length > 1 ? "都有" : "";
  const learn = items
    .filter((i) => !isHandoff(i.kind))
    .sort((a, b) => subjectRank(a.subject, a.kind) - subjectRank(b.subject, b.kind));
  const hand = items.filter((i) => isHandoff(i.kind));
  // 學習依小孩分組：都有的放前面
  const groups = new Map<string, NoteItemView[]>();
  for (const i of learn) {
    const k = i.student_contact_id ?? "";
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  return (
    <div className="mt-2 space-y-2">
      {learn.length > 0 && (
        <div className="space-y-1 rounded-md bg-sky-50/60 px-2.5 py-1.5 dark:bg-sky-950/30">
          <p className="text-xs font-semibold text-muted-foreground">📘 學習</p>
          {[...groups.entries()]
            .sort(([a], [b]) => (a ? 1 : 0) - (b ? 1 : 0))
            .map(([sid, arr]) => (
              <p key={sid} className="text-sm">
                {nameOf(sid || null) && <span className="mr-1 font-semibold">{nameOf(sid || null)}</span>}
                {arr.map((i, n) => (
                  <span key={i.id}>
                    {n > 0 && <span className="text-muted-foreground">｜</span>}
                    {i.kind === "talent" && "🎹"}
                    {i.subject && <span className="text-muted-foreground">{i.subject} </span>}
                    {i.content}
                  </span>
                ))}
              </p>
            ))}
        </div>
      )}
      {hand.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-semibold text-muted-foreground">📋 交接給家長</p>
          {hand.map((i) => (
            <div key={i.id} className="flex items-center gap-2 rounded-md border px-2 py-1.5">
              <KindBadge kind={i.kind} />
              <span className="min-w-0 flex-1 text-sm">
                {i.student_contact_id && <span className="mr-1 font-semibold">{nameOf(i.student_contact_id)}</span>}
                {i.content}
                {i.weekend_check && <span className="ml-1 text-xs text-violet-700 dark:text-violet-300">（週末檢查）</span>}
              </span>
              <AckBox item={i} canAck={canAck} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
