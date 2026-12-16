"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { CalendarCheck, Loader2, Plus } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Chips, Choice, Count, Field, Section, Text, TimeRange } from "./fields";
import { PhotoField, initPhotos, type PhotoState } from "./photos";
import {
  MASTERY_LEVELS,
  SUBJECTS,
  asLesson,
  checkLesson,
  emptyFeedback,
  emptyLesson,
  hoursText,
  spanMinutes,
  type LessonContent,
  type StudentFeedback,
} from "@/lib/tutor";
import {
  saveReport,
  useTeacherLessonsOn,
  useTutorReports,
  useUnits,
  type TutorProfile,
  type TutorReport,
} from "@/lib/client/tutor";
import { taipeiTodayStr, utcToTaipeiWall } from "@/lib/date";
import type { Lesson } from "@/components/teach/teach-view";
import { cn } from "@/lib/utils";

/**
 * 專科老師上課紀錄（數學…）：點單元 → 每個小孩點掌握程度、填練習卷題數、寫卡住的地方 → 送出。
 * 敘述收在「補充」；選了日期後，若行事曆那天有這位老師的課，可一鍵帶入時間並連到那堂課。
 * spec：docs/specs/老師回饋-結構化評分.md
 */
export function LessonForm({
  profile,
  userId,
  report,
  lesson,
  onDone,
}: {
  profile: TutorProfile;
  userId: string;
  report?: TutorReport | null;
  /** 從「我的課」按「填上課紀錄」帶進來的那堂課（新紀錄才用） */
  lesson?: Lesson | null;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const subjects = profile.subjects.length ? profile.subjects : [...SUBJECTS];
  const allStudentIds = profile.students.map((s) => s.id);
  const nameOf = (id: string) => profile.students.find((s) => s.id === id)?.name ?? "學生";

  const pre = !report && lesson ? lesson : null;
  const preIds = pre ? profile.students.filter((s) => pre.subject_names.includes(s.name)).map((s) => s.id) : [];
  const [date, setDate] = useState(
    report?.report_date ?? (pre ? utcToTaipeiWall(pre.starts_at).slice(0, 10) : taipeiTodayStr()),
  );
  const [subject, setSubject] = useState(report?.subject ?? (subjects.length === 1 ? subjects[0] : ""));
  const [start, setStart] = useState(
    report?.start_time?.slice(0, 5) ?? (pre ? utcToTaipeiWall(pre.starts_at).slice(11, 16) : ""),
  );
  const [end, setEnd] = useState(report?.end_time?.slice(0, 5) ?? (pre ? utcToTaipeiWall(pre.ends_at).slice(11, 16) : ""));
  const initIds = report?.student_ids ?? (preIds.length ? preIds : allStudentIds);
  const [studentIds, setStudentIds] = useState<string[]>(initIds);
  const [eventId, setEventId] = useState<string | null>(report?.event_id ?? pre?.event_id ?? null);
  const [content, setContent] = useState<LessonContent>(() =>
    report ? asLesson(report.content) : emptyLesson(initIds),
  );
  const [newUnit, setNewUnit] = useState("");
  const [saving, setSaving] = useState(false);
  const [photos, setPhotos] = useState<PhotoState>(() => initPhotos(content.photos, "lesson"));
  // 家長建好的課本單元清單（沒建就只能手打）
  const unitOptions = useUnits(profile.ownerId).data?.get(subject) ?? [];
  const unitChips = [...unitOptions, ...content.units.filter((u) => !unitOptions.includes(u))];

  const lessonsQ = useTeacherLessonsOn(date, true);
  const lessons = lessonsQ.data ?? [];

  // 每個小孩以前寫過的「卡住的地方」（新的在前、不重複），點一下帶入
  const pastQ = useTutorReports({ mine: profile.contactId });
  const pastStuck = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const r of pastQ.data ?? []) {
      if (r.kind !== "lesson" || r.id === report?.id) continue;
      for (const f of asLesson(r.content).students) {
        const s = f.stuck.trim();
        if (!s) continue;
        const list = m.get(f.id) ?? [];
        if (!list.includes(s) && list.length < 6) list.push(s);
        m.set(f.id, list);
      }
    }
    return m;
  }, [pastQ.data, report?.id]);

  const setStudents = (ids: string[]) => {
    setStudentIds(ids);
    // 回饋卡跟著勾選的學生走：新勾的補一張、取消的拿掉
    setContent((c) => ({
      ...c,
      students: ids.map((id) => c.students.find((f) => f.id === id) ?? emptyFeedback(id)),
    }));
  };
  const setFeedback = (id: string, patch: Partial<StudentFeedback>) =>
    setContent((c) => ({ ...c, students: c.students.map((f) => (f.id === id ? { ...f, ...patch } : f)) }));
  const addUnit = () => {
    const u = newUnit.trim();
    if (u && !content.units.includes(u)) setContent({ ...content, units: [...content.units, u] });
    setNewUnit("");
  };

  const minutes = spanMinutes(start, end);

  async function submit() {
    // 輸入框裡打了單元但沒按「加入」也算
    const typed = newUnit.trim();
    const final = typed && !content.units.includes(typed) ? { ...content, units: [...content.units, typed] } : content;
    const problem = checkLesson({ subject, date, start, end, studentIds, content: final, studentName: nameOf });
    if (problem) return void toast.error(problem);
    setSaving(true);
    const res = await saveReport({
      id: report?.id,
      profile,
      authorId: userId,
      kind: "lesson",
      reportDate: date,
      subject,
      start,
      end,
      mode: studentIds.length >= 2 ? "1 對 2" : "1 對 1",
      studentIds,
      eventId,
      prevEventId: report?.event_id ?? null,
      prevEventNoteId: report?.event_note_id ?? null,
      content: final as unknown as Record<string, unknown>,
      newPhotos: photos.added.map((file) => ({ file, section: "lesson" as const })),
      removedPaths: photos.removed,
      minutes,
      minutesByCategory: {},
      studentName: nameOf,
    });
    setSaving(false);
    if (res.error) return void toast.error(res.error);
    if (res.warning) toast.warning(res.warning);
    else toast.success(report ? "已更新紀錄" : "已送出紀錄，家長看得到了");
    await qc.invalidateQueries({ queryKey: ["tutor"] });
    await qc.invalidateQueries({ queryKey: ["teach"] });
    onDone();
  }

  return (
    <div className="space-y-4">
      <div className="space-y-4 rounded-xl border bg-card p-3">
        <Field label="上課日期" required>
          <Input
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setEventId(null);
            }}
            className="h-11 text-base"
          />
        </Field>
        {/* 那天行事曆上有這位老師的課 → 一鍵帶入 */}
        {lessons.length > 0 && (
          <div className="space-y-1.5">
            {lessons.map((l) => {
              const s = utcToTaipeiWall(l.starts_at).slice(11, 16);
              const e = utcToTaipeiWall(l.ends_at).slice(11, 16);
              const on = eventId === l.event_id;
              return (
                <button
                  key={l.event_id}
                  type="button"
                  onClick={() => {
                    setStart(s);
                    setEnd(e);
                    setEventId(on ? null : l.event_id);
                    const ids = profile.students.filter((st) => l.subject_names.includes(st.name)).map((st) => st.id);
                    if (!on && ids.length) setStudents(ids);
                  }}
                  className={
                    "flex min-h-11 w-full items-center gap-2 rounded-lg border px-3 text-left text-sm " +
                    (on ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30" : "border-dashed hover:bg-accent")
                  }
                >
                  <CalendarCheck className="size-4 shrink-0 text-emerald-600" />
                  {on ? "已連到行事曆：" : "帶入行事曆的課："}
                  <span className="font-medium">
                    {s}–{e} {l.title}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <Field label="上課時間" required hint={minutes ? `共 ${hoursText(minutes)}` : undefined}>
          <TimeRange
            start={start}
            end={end}
            onChange={(s, e) => {
              setStart(s);
              setEnd(e);
            }}
          />
        </Field>
        {subjects.length > 1 && (
          <Field label="科目" required>
            <Choice options={subjects} value={subject} onChange={setSubject} />
          </Field>
        )}
        <Field label="上課學生" required>
          <Chips options={allStudentIds} value={studentIds} onChange={setStudents} labelOf={nameOf} />
        </Field>
        <Field label="今天上的單元" required hint="可以選多個">
          {unitChips.length > 0 && (
            <Chips
              options={unitChips}
              value={content.units}
              onChange={(units) => setContent({ ...content, units })}
            />
          )}
          <div className="flex gap-2 pt-1">
            <Input
              value={newUnit}
              onChange={(e) => setNewUnit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addUnit();
                }
              }}
              placeholder="例：單元八 活動 1、2"
              className="h-11 flex-1 text-base"
            />
            <Button type="button" variant="outline" className="h-11" onClick={addUnit} disabled={!newUnit.trim()}>
              <Plus className="size-4" />
              加入
            </Button>
          </div>
        </Field>
      </div>

      {content.students.map((f) => {
        const right = f.solo + f.hinted + f.shown;
        const past = (pastStuck.get(f.id) ?? []).filter((s) => s !== f.stuck.trim());
        return (
          <div key={f.id} className="space-y-4 rounded-xl border bg-card p-3">
            <div className="font-semibold">{nameOf(f.id)}</div>
            <Field label="掌握程度" required>
              <div className="grid gap-1.5">
                {MASTERY_LEVELS.map((m) => {
                  const on = f.mastery === m.level;
                  return (
                    <button
                      key={m.level}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setFeedback(f.id, { mastery: on ? null : m.level })}
                      className={cn(
                        "flex min-h-12 items-center gap-3 rounded-lg border px-3 py-2 text-left transition",
                        on ? "border-primary bg-primary/10" : "hover:bg-accent",
                      )}
                    >
                      <span
                        className={cn(
                          "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-bold",
                          on ? "bg-primary text-primary-foreground" : "bg-muted",
                        )}
                      >
                        {m.level}
                      </span>
                      <span className="min-w-0">
                        <span className={cn("block font-medium", on && "text-primary")}>{m.label}</span>
                        <span className="block text-xs text-muted-foreground">{m.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </Field>
            <Field label="練習卷" hint="沒有練習卷就跳過">
              <div className="space-y-1.5">
                <Count label="共幾題" value={f.total} onChange={(total) => setFeedback(f.id, { total })} />
                {f.total > 0 && (
                  <>
                    <Count label="獨立答對" value={f.solo} onChange={(solo) => setFeedback(f.id, { solo })} />
                    <Count label="提示後答對" value={f.hinted} onChange={(hinted) => setFeedback(f.id, { hinted })} />
                    <Count label="示範後答對" value={f.shown} onChange={(shown) => setFeedback(f.id, { shown })} />
                    <div className={cn("text-sm", right > f.total ? "text-red-600" : "text-muted-foreground")}>
                      總答對 {right}／{f.total}
                      {right > f.total && "（比總題數多，請再確認）"}
                    </div>
                  </>
                )}
              </div>
            </Field>
            <Field label="卡住的地方">
              <Text value={f.stuck} onChange={(stuck) => setFeedback(f.id, { stuck })} placeholder="例：單位換算，一星期要換算成 7 天" />
              {past.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <span className="self-center text-xs text-muted-foreground">以前寫過：</span>
                  {past.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setFeedback(f.id, { stuck: s })}
                      className="min-h-9 rounded-full border border-dashed px-3 text-left text-sm hover:bg-accent"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </Field>
            <Field label="考前要加強">
              <Text value={f.examFocus} onChange={(examFocus) => setFeedback(f.id, { examFocus })} placeholder="例：題目沒給的條件要自己換算" />
            </Field>
          </div>
        );
      })}

      <div className="space-y-4 rounded-xl border bg-card p-3">
        <Field label="下次接著做">
          <Text value={content.nextStep} onChange={(nextStep) => setContent({ ...content, nextStep })} placeholder="例：兩步驟題再練一回" />
        </Field>
      </div>

      <Section title="請家裡幫忙練（選填）" filled={content.homePractice ? "已填" : undefined} defaultOpen={!!content.homePractice}>
        <Text
          value={content.homePractice}
          onChange={(homePractice) => setContent({ ...content, homePractice })}
          placeholder="例：每天 2 題兩步驟應用題"
        />
      </Section>
      <Section title="補充（選填）" filled={content.extra ? "已填" : undefined} defaultOpen={!!content.extra}>
        <Text multiline value={content.extra} onChange={(extra) => setContent({ ...content, extra })} placeholder="想寫再寫" />
      </Section>

      <div className="space-y-2 rounded-xl border bg-card p-3">
        <div className="font-semibold">
          練習卷照片 <span className="text-xs font-normal text-muted-foreground">選填，可多張</span>
        </div>
        <PhotoField state={photos} onChange={setPhotos} />
      </div>

      <div className="sticky bottom-0 flex gap-2 bg-background/95 py-3 backdrop-blur">
        <Button variant="outline" className="h-12 flex-1" onClick={onDone} disabled={saving}>
          取消
        </Button>
        <Button className="h-12 flex-[2] text-base" onClick={() => void submit()} disabled={saving}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          {report ? "儲存修改" : "送出紀錄"}
        </Button>
      </div>
    </div>
  );
}
