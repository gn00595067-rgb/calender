"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, GraduationCap, Printer } from "lucide-react";
import { PageHeader } from "@/components/app/page-header";
import { EmptyState, ListSkeleton } from "@/components/app/states";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useLearningFeed, type LearningEntry, type LearningGroup } from "@/lib/client/learning";
import { teacherLabel } from "@/lib/learning";
import { ProgressBlock } from "@/components/calendar/notes-section";
import { taipeiTodayStr, D } from "@/lib/date";
import { cn } from "@/lib/utils";
import { AiSummary } from "@/components/learning/ai-summary";
import { WeekView } from "@/components/learning/week-view";

/** yyyy-MM 加減 n 個月 */
function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthRange(ym: string): { start: string; end: string } {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${ym}-01`, end: `${ym}-${String(last).padStart(2, "0")}` };
}

/**
 * 學習回饋：選小孩＋月份，依老師（科目）看每堂課的回饋與統計。
 * spec：docs/specs/學習回饋-依小孩拆分與統整.md
 */
export default function LearningPage() {
  // 讀網址 ?tab=week（交接卡、週日推播連過來），需包 Suspense
  return (
    <Suspense>
      <LearningPageInner />
    </Suspense>
  );
}

function LearningPageInner() {
  const router = useRouter();
  const tab = useSearchParams().get("tab") === "week" ? "week" : "month";
  const setTab = (t: "week" | "month") => router.replace(t === "week" ? "/learning?tab=week" : "/learning");
  const thisMonth = taipeiTodayStr().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const { start, end } = monthRange(month);
  const { data, isLoading } = useLearningFeed(start, end);
  // 可以複選（Peggy 11/24：一起看兩個小孩的差異）；空＝預設回饋最多的那位
  const [picks, setPicks] = useState<string[]>([]);
  // 點老師卡片只看那位老師（Peggy 11/24：找某老師某天不用一直往下拉）；再點一次取消
  const [teacherKey, setTeacherKey] = useState<string | null>(null);

  const children = data?.children ?? [];
  // 預設選回饋最多的小孩；換月份後原本選的不在名單就改回預設
  const validPicks = picks.filter((id) => children.some((c) => c.id === id));
  const defaultId =
    [...children].sort(
      (a, b) => countEntries(data?.groupsByChild.get(b.id)) - countEntries(data?.groupsByChild.get(a.id)),
    )[0]?.id ?? null;
  const selected = validPicks.length ? validPicks : defaultId ? [defaultId] : [];
  const childId = selected[0] ?? null;
  const compare = selected.length >= 2;
  const toggle = (id: string) =>
    setPicks((cur) => {
      const base = cur.filter((x) => children.some((c) => c.id === x));
      const now = base.length ? base : defaultId ? [defaultId] : [];
      if (now.includes(id)) return now.length > 1 ? now.filter((x) => x !== id) : now;
      return [...now, id];
    });
  const groups = (childId && data?.groupsByChild.get(childId)) || [];
  const withEntries = groups.filter((g) => g.entries.length > 0 && (!teacherKey || g.key === teacherKey));

  const [y, m] = month.split("-").map(Number);
  const childName = selected.map((id) => children.find((c) => c.id === id)?.name ?? "").join("、");

  return (
    <div className={cn("mx-auto", compare ? "max-w-6xl" : "max-w-3xl")}>
      {/* 這頁直式列印（全站預設橫式給週行程表用） */}
      <style>{"@media print { @page { size: A4 portrait; margin: 12mm; } }"}</style>
      <PageHeader
        title="學習回饋"
        description="每個小孩各科的上課堂數與老師回饋"
        actions={
          childId ? (
            // Peggy 11/19：主要自己看，能匯出列印更好 → 印目前選的小孩這個月
            <Button variant="outline" onClick={() => window.print()}>
              <Printer className="size-4" />
              列印／存 PDF
            </Button>
          ) : undefined
        }
      />

      {/* 本週整理（0044：老師回饋整理出的學習項目）／每月回饋 */}
      <div className="mb-4 inline-flex rounded-lg border p-0.5 print:hidden">
        {(
          [
            ["week", "本週整理"],
            ["month", "每月回饋"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={cn(
              "rounded-md px-4 py-1.5 text-sm font-medium transition",
              tab === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "week" ? (
        <WeekView />
      ) : (
      <>
      {/* 月份 */}
      <div className="mb-3 flex items-center gap-2">
        <Button variant="outline" size="icon" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="上個月">
          <ChevronLeft className="size-4" />
        </Button>
        <Button variant="outline" onClick={() => setMonth(thisMonth)} disabled={month === thisMonth}>
          本月
        </Button>
        <Button variant="outline" size="icon" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="下個月">
          <ChevronRight className="size-4" />
        </Button>
        <span className="ml-1 text-lg font-semibold">
          {y} 年 {m} 月
        </span>
      </div>

      {isLoading ? (
        <ListSkeleton rows={4} />
      ) : children.length === 0 ? (
        <EmptyState
          icon={GraduationCap}
          title="這個月沒有上課紀錄"
          description="行程設了主角（小孩）與老師（或有付鐘點費）就會統計在這裡；在行程的「回饋與筆記」填寫回饋。"
        />
      ) : (
        <>
          {/* 小孩 */}
          <p className="mb-1.5 text-xs text-muted-foreground print:hidden">可以點多個，並排比較</p>
          <div className="mb-4 flex flex-wrap gap-2">
            {children.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => toggle(c.id)}
                aria-pressed={selected.includes(c.id)}
                className={cn(
                  "rounded-full border px-4 py-1.5 text-sm font-medium transition",
                  selected.includes(c.id) ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
                )}
              >
                {c.name}
              </button>
            ))}
          </div>

          <div id="print-area">
          {/* 列印時的標題（畫面上已有月份與小孩按鈕） */}
          <h1 className="mb-3 hidden text-xl font-bold print:block">
            {childName} {y} 年 {m} 月 學習回饋
          </h1>
          {compare ? (
            <CompareView
              ids={selected}
              names={selected.map((id) => children.find((c) => c.id === id)?.name ?? "")}
              groupsByChild={data!.groupsByChild}
              teacherKey={teacherKey}
              onPickTeacher={setTeacherKey}
            />
          ) : (
          <>
          {/* 統計：每位老師上課幾堂、回饋幾則 */}
          <div className="mb-6 grid gap-2 sm:grid-cols-2 print:grid-cols-2">
            {groups.map((g) => (
              <button
                type="button"
                key={g.key}
                onClick={() => setTeacherKey(teacherKey === g.key ? null : g.key)}
                aria-pressed={teacherKey === g.key}
                className={cn(
                  "flex items-center justify-between rounded-lg border bg-card px-3 py-2 text-left hover:bg-accent",
                  teacherKey === g.key && "border-primary ring-2 ring-primary/30",
                  teacherKey && teacherKey !== g.key && "opacity-50",
                )}
              >
                <span className="truncate text-sm font-medium">
                  {g.teacher ? teacherLabel(g.teacher) : "其他（未指定老師）"}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {g.teacher && `上課 ${g.classCount} 堂 · `}
                  <span className={cn(g.entries.length > 0 && "font-semibold text-foreground")}>
                    回饋 {g.entries.length} 則
                  </span>
                </span>
              </button>
            ))}
          </div>

          {withEntries.length === 0 ? (
            <EmptyState title="這個月還沒有回饋" description="在行程詳情的「回饋與筆記」填寫後會出現在這裡。" />
          ) : (
            <div className="space-y-6">
              {withEntries.map((g) => (
                <GroupSection key={`${g.key}-${month}-${childId}`} group={g} childName={childName} />
              ))}
            </div>
          )}
          </>
          )}
          </div>
        </>
      )}
      </>
      )}
    </div>
  );
}

function countEntries(groups: LearningGroup[] | undefined): number {
  return (groups ?? []).reduce((n, g) => n + g.entries.length, 0);
}

function GroupSection({ group, childName }: { group: LearningGroup; childName: string }) {
  const label = group.teacher ? teacherLabel(group.teacher) : "其他（未指定老師）";
  return (
    <section>
      <h2 className="mb-2 flex flex-wrap items-center gap-2 text-base font-semibold">
        {label}
        <Badge variant="secondary">{group.entries.length} 則</Badge>
        <span className="ml-auto" />
        <AiSummary teacher={label} items={group.entries.map((entry) => ({ child: childName, entry }))} />
      </h2>
      <ol className="relative space-y-3 border-l pl-4">
        {group.entries.map((e) => (
          <li key={e.noteId} className="relative rounded-lg border bg-card p-3 print:break-inside-avoid">
            <span className="absolute -left-[21px] top-4 size-2 rounded-full bg-primary" />
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">{D.date(e.eventStart)}</span>
              <span>{e.eventTitle}</span>
              {group.teacher && e.authorName !== group.teacher.name && <span>· {e.authorName} 代填</span>}
              {e.unsplit && (
                <Badge variant="outline" className="text-amber-700">
                  未依小孩拆開
                </Badge>
              )}
            </div>
            {e.progressLabel && <ProgressBlock text={e.progressLabel} />}
            {e.shared && (
              <p className="mt-1.5 hidden whitespace-pre-wrap text-sm text-muted-foreground print:block">
                共同內容：{e.shared}
              </p>
            )}
            {e.shared && (
              <details className="mt-1.5 text-sm text-muted-foreground print:hidden">
                <summary className="cursor-pointer select-none text-xs">共同內容（教學概念等）</summary>
                <p className="mt-1 whitespace-pre-wrap">{e.shared}</p>
              </details>
            )}
            <p className="mt-1.5 whitespace-pre-wrap text-sm">{e.content}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * 並排比較（選兩個以上小孩）：依老師分組，每一堂課一列，各小孩的回饋放同一列不同欄。
 */
function CompareView({
  ids,
  names,
  groupsByChild,
  teacherKey,
  onPickTeacher,
}: {
  ids: string[];
  names: string[];
  groupsByChild: Map<string, LearningGroup[]>;
  teacherKey: string | null;
  onPickTeacher: (k: string | null) => void;
}) {
  // 老師（key）→ 每堂回饋（noteId）→ 各小孩內容
  const teachers = new Map<
    string,
    {
      label: string;
      counts: Map<string, { classes: number; notes: number }>;
      rows: Map<string, { entry: LearningEntry; byChild: Map<string, LearningEntry> }>;
    }
  >();
  ids.forEach((cid) => {
    for (const g of groupsByChild.get(cid) ?? []) {
      let t = teachers.get(g.key);
      if (!t) {
        t = { label: g.teacher ? teacherLabel(g.teacher) : "其他（未指定老師）", counts: new Map(), rows: new Map() };
        teachers.set(g.key, t);
      }
      t.counts.set(cid, { classes: g.classCount, notes: g.entries.length });
      for (const e of g.entries) {
        const r = t.rows.get(e.noteId) ?? { entry: e, byChild: new Map() };
        r.byChild.set(cid, e);
        t.rows.set(e.noteId, r);
      }
    }
  });
  const cols = { gridTemplateColumns: `8rem repeat(${ids.length}, minmax(0, 1fr))` };
  const list = [...teachers.entries()];
  return (
    <div className="space-y-8">
      {/* 老師：點一位只看他 */}
      <div className="flex flex-wrap gap-2 print:hidden">
        {list.map(([k, t]) => (
          <button
            key={k}
            type="button"
            onClick={() => onPickTeacher(teacherKey === k ? null : k)}
            aria-pressed={teacherKey === k}
            className={cn(
              "rounded-full border px-3 py-1 text-sm",
              teacherKey === k ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {list.filter(([k]) => !teacherKey || k === teacherKey).map(([k, t]) => (
        <section key={k} className="print:break-inside-avoid">
          <h2 className="mb-2 flex flex-wrap items-center gap-2 text-base font-semibold">
            {t.label}
            <span className="ml-auto" />
            <AiSummary
              key={`${k}-${ids.join()}`}
              teacher={t.label}
              items={[...t.rows.values()].flatMap((r) =>
                ids.flatMap((cid, i) => {
                  const e = r.byChild.get(cid);
                  return e ? [{ child: names[i], entry: e }] : [];
                }),
              )}
            />
          </h2>
          <div className="overflow-x-auto rounded-lg border">
            <div className="grid min-w-[560px] border-b bg-muted/40 text-sm font-medium" style={cols}>
              <div className="px-2 py-1.5" />
              {ids.map((cid, i) => {
                const c = t.counts.get(cid);
                return (
                  <div key={cid} className="border-l px-2 py-1.5">
                    {names[i]}
                    <span className="ml-1 text-xs font-normal text-muted-foreground">
                      {c ? `上課 ${c.classes} 堂 · 回饋 ${c.notes} 則` : "沒有這門課"}
                    </span>
                  </div>
                );
              })}
            </div>
            {[...t.rows.values()]
              .sort((a, b) => a.entry.eventStart.localeCompare(b.entry.eventStart))
              .map(({ entry, byChild }) => (
                <div key={entry.noteId} className="grid min-w-[560px] border-b text-sm last:border-b-0" style={cols}>
                  <div className="px-2 py-2 text-xs text-muted-foreground">
                    <div className="font-semibold text-foreground">{D.date(entry.eventStart).slice(5)}</div>
                    {entry.progressLabel && <div className="mt-1">進度：{entry.progressLabel}</div>}
                    {entry.unsplit && <div className="mt-1 text-amber-700">未依小孩拆開</div>}
                  </div>
                  {ids.map((cid) => {
                    const e = byChild.get(cid);
                    return (
                      <div key={cid} className="whitespace-pre-wrap border-l px-2 py-2">
                        {e ? e.content : <span className="text-muted-foreground">—</span>}
                      </div>
                    );
                  })}
                </div>
              ))}
            {t.rows.size === 0 && <div className="px-2 py-2 text-sm text-muted-foreground">這個月還沒有回饋</div>}
          </div>
        </section>
      ))}
    </div>
  );
}
