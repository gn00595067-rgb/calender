"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Clock, Copy, Printer } from "lucide-react";
import { PageHeader } from "@/components/app/page-header";
import { EmptyState, ListSkeleton } from "@/components/app/states";
import { Button } from "@/components/ui/button";
import {
  hoursText,
  lessonType,
  summarize,
  titleTypeMismatch,
  useLessonHours,
  type TeacherHours,
} from "@/lib/client/lesson-hours";
import { teacherLabel } from "@/lib/learning";
import { taipeiTodayStr, D } from "@/lib/date";
import { cn } from "@/lib/utils";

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

const dayLabel = (iso: string) => `${D.dateShort(iso)}（${D.weekday(iso).replace("週", "")}）`;

/** 貼 LINE 用的純文字（同 Phoenix 手算那張的格式） */
function toText(g: TeacherHours, monthNum: number): string {
  const s = summarize(g.lessons);
  return [
    `${g.teacher.name} 老師 ${monthNum} 月 時數加總`,
    "",
    ...s.types.map((t) => `${t.type}：${hoursText(t.minutes)} 小時（${t.count} 堂）`),
    `${monthNum} 月份總計時數：${hoursText(s.minutes)} 小時`,
    "",
    "日期｜時間｜課程類型｜時數",
    ...g.lessons.map(
      (l) =>
        `${dayLabel(l.startsAt)}｜${D.time(l.startsAt)}-${D.time(l.endsAt)}｜${lessonType(l.students.length)}（${l.students.join("、")}）｜${hoursText(l.minutes)} 小時`,
    ),
  ].join("\n");
}

/**
 * 上課時數：每位老師每月上了幾堂、一對幾、幾小時，不含金額（家庭老師也能看、能核對）。
 * spec：docs/specs/上課時數.md
 */
export default function LessonHoursPage() {
  const thisMonth = taipeiTodayStr().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const { start, end } = monthRange(month);
  const { data = [], isLoading } = useLessonHours(start, end);
  const [teacherId, setTeacherId] = useState<string | null>(null);
  const [y, m] = month.split("-").map(Number);
  const shown = data.filter((g) => !teacherId || g.teacher.id === teacherId);

  async function copy(g: TeacherHours) {
    try {
      await navigator.clipboard.writeText(toText(g, m));
      toast.success("已複製，可以直接貼到 LINE");
    } catch {
      toast.error("這個瀏覽器不能複製，請改用列印或截圖");
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <style>{"@media print { @page { size: A4 portrait; margin: 12mm; } }"}</style>
      <PageHeader
        title="上課時數"
        description="每位老師每月上了幾堂、一對幾、幾小時（不含金額）"
        actions={
          <Button variant="outline" onClick={() => window.print()} className="print:hidden">
            <Printer className="size-4" />
            列印
          </Button>
        }
      />

      {/* 月份 */}
      <div className="mb-3 flex items-center gap-2 print:hidden">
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
      ) : data.length === 0 ? (
        <EmptyState
          icon={Clock}
          title="這個月沒有上課紀錄"
          description="行程設了主角（小孩），相關人物裡有老師（稱謂含老師／家教／教練）就會算在這裡。"
        />
      ) : (
        <>
          {data.length > 1 && (
            <div className="mb-4 flex flex-wrap gap-2 print:hidden">
              {data.map((g) => (
                <button
                  key={g.teacher.id}
                  type="button"
                  onClick={() => setTeacherId(teacherId === g.teacher.id ? null : g.teacher.id)}
                  aria-pressed={teacherId === g.teacher.id}
                  className={cn(
                    "rounded-full border px-3 py-1.5 text-sm transition",
                    teacherId === g.teacher.id ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
                  )}
                >
                  {g.teacher.name}（{g.lessons.length} 堂）
                </button>
              ))}
            </div>
          )}

          <div className="space-y-4">
            {shown.map((g) => {
              const s = summarize(g.lessons);
              return (
                <section key={g.teacher.id} className="rounded-xl border bg-card p-4 print:break-inside-avoid">
                  <div className="mb-2 flex items-start gap-2">
                    <div>
                      <h2 className="font-bold">{teacherLabel(g.teacher)}</h2>
                      <p className="text-xs text-muted-foreground">
                        {y} 年 {m} 月・{s.count} 堂
                      </p>
                    </div>
                    <Button size="sm" variant="outline" className="ml-auto print:hidden" onClick={() => copy(g)}>
                      <Copy className="size-3.5" />
                      複製文字
                    </Button>
                  </div>

                  <div className="mb-3 flex flex-wrap gap-2 text-sm">
                    {s.types.map((t) => (
                      <span key={t.type} className="rounded-md bg-muted px-2.5 py-1">
                        {t.type}：<b>{hoursText(t.minutes)}</b> 小時・{t.count} 堂
                      </span>
                    ))}
                    <span className="rounded-md bg-primary/10 px-2.5 py-1 font-semibold text-primary">
                      合計 {hoursText(s.minutes)} 小時
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-left text-xs text-muted-foreground">
                          <th className="py-1.5 pr-2 font-normal">日期</th>
                          <th className="py-1.5 pr-2 font-normal">時間</th>
                          <th className="py-1.5 pr-2 font-normal">課程類型</th>
                          <th className="py-1.5 text-right font-normal">時數</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.lessons.map((l, i) => (
                          // 各別上的行程拆成每人一列，同一個 eventId 會出現多次
                          <tr key={`${l.eventId}-${i}`} className="border-b last:border-0 align-top">
                            <td className="whitespace-nowrap py-1.5 pr-2">{dayLabel(l.startsAt)}</td>
                            <td className="whitespace-nowrap py-1.5 pr-2">
                              {D.time(l.startsAt)}–{D.time(l.endsAt)}
                            </td>
                            <td className="py-1.5 pr-2">
                              {lessonType(l.students.length)}（{l.students.join("、")}）
                              <div className="text-xs text-muted-foreground">{l.title}</div>
                              {titleTypeMismatch(l.title, l.students.length) && (
                                <div className="text-xs text-amber-700">
                                  標題寫「{titleTypeMismatch(l.title, l.students.length)}」，主角有 {l.students.length} 位，請核對
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap py-1.5 text-right">{hoursText(l.minutes)} 小時</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
