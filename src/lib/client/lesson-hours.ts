"use client";

import { useQuery } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { fetchSafeContacts } from "@/lib/client/shared-contacts";
import { pickTeacher, type PersonLite } from "@/lib/learning";
import { taipeiDateEndExclusiveUtcISO, taipeiDateStartUtcISO } from "@/lib/date";

/**
 * 上課時數（不含金額）：區間內每位老師的每堂課、型式（一對幾）與時數。
 * 只讀行程，不讀費用（家庭老師讀不到費用）。spec：docs/specs/上課時數.md
 */

export interface Lesson {
  eventId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  minutes: number;
  students: string[];
}

export interface TeacherHours {
  teacher: PersonLite;
  lessons: Lesson[];
}

/** .in() 參數太多時分批查（URL 長度上限） */
async function inChunks<T>(ids: string[], fn: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 150) out.push(...(await fn(ids.slice(i, i + 150))));
  return out;
}

export function useLessonHours(start: string, end: string) {
  return useQuery({
    queryKey: ["lesson-hours", start, end],
    queryFn: async (): Promise<TeacherHours[]> => {
      const supabase = createClient();
      const { data: evRows, error } = await supabase
        .from("events")
        // 用 *：0041 前沒有 lesson_mode，列出欄位會查詢失敗
        .select("*")
        .gte("starts_at", taipeiDateStartUtcISO(start))
        .lt("starts_at", taipeiDateEndExclusiveUtcISO(end))
        .eq("all_day", false)
        .order("starts_at");
      if (error) throw new Error(error.message);
      const events = evRows ?? [];
      const ids = events.map((e) => e.id);
      if (ids.length === 0) return [];

      const [links, fins] = await Promise.all([
        inChunks(ids, async (c) =>
          (await supabase.from("event_contacts").select("event_id, contact_id, role").in("event_id", c)).data ?? [],
        ),
        // 看不到費用的人（家庭老師）這裡拿到空的，老師改靠相關人物稱謂
        inChunks(ids, async (c) =>
          (await supabase.from("finance_records").select("event_id, contact_id").in("event_id", c)).data ?? [],
        ),
      ]);
      const contacts = await inChunks([...new Set(links.map((l) => l.contact_id))], (c) => fetchSafeContacts(c));
      const byId = new Map(contacts.map((c) => [c.id, c]));
      const person = (id: string): PersonLite[] => {
        const c = byId.get(id);
        return c ? [{ id: c.id, name: c.name, role_label: c.role_label }] : [];
      };

      const groups = new Map<string, TeacherHours>();
      for (const ev of events) {
        const evLinks = links.filter((l) => l.event_id === ev.id);
        // 家長本人當主角（例：跟老師通電話）不是上課
        const students = evLinks
          .filter((l) => l.role === "subject" && !byId.get(l.contact_id)?.is_self)
          .flatMap((l) => person(l.contact_id));
        if (students.length === 0) continue;
        const participants = evLinks.filter((l) => l.role !== "subject").flatMap((l) => person(l.contact_id));
        const teacher = pickTeacher(
          fins.filter((f) => f.event_id === ev.id && f.contact_id).map((f) => f.contact_id!),
          participants,
        );
        if (!teacher) continue;
        let g = groups.get(teacher.id);
        if (!g) groups.set(teacher.id, (g = { teacher, lessons: [] }));
        const minutes = Math.max(0, Math.round((+new Date(ev.ends_at) - +new Date(ev.starts_at)) / 60000));
        // 各別上（0041）：拆成每人一堂 1對1、時間平分（Phoenix 12/2：兩小時內哥哥妹妹各上一小時）
        const separate = (ev as { lesson_mode?: string | null }).lesson_mode === "separate" && students.length > 1;
        const groupsOf = separate ? students.map((s) => [s]) : [students];
        for (const ss of groupsOf) {
          g.lessons.push({
            eventId: ev.id,
            title: ev.title,
            startsAt: ev.starts_at,
            endsAt: ev.ends_at,
            minutes: separate ? Math.round(minutes / students.length) : minutes,
            students: ss.map((s) => s.name),
          });
        }
      }
      return [...groups.values()].sort((a, b) => b.lessons.length - a.lessons.length);
    },
  });
}

const CN_NUM = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

/** 主角人數 → 「一對二」 */
export function lessonType(n: number): string {
  return `一對${CN_NUM[n] ?? n}`;
}

/** 分鐘 → 「1.5」 */
export function hoursText(minutes: number): string {
  return (Math.round((minutes / 60) * 100) / 100).toFixed(minutes % 30 === 0 ? 1 : 2);
}

/** 依型式加總（一對一、一對二…依人數排序） */
export function summarize(lessons: Lesson[]) {
  const by = new Map<number, { count: number; minutes: number }>();
  for (const l of lessons) {
    const k = l.students.length;
    const v = by.get(k) ?? { count: 0, minutes: 0 };
    v.count++;
    v.minutes += l.minutes;
    by.set(k, v);
  }
  const types = [...by.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([n, v]) => ({ type: lessonType(n), ...v }));
  return { types, minutes: lessons.reduce((s, l) => s + l.minutes, 0), count: lessons.length };
}

const CN_DIGIT: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 };

/** 標題寫的「一對N」跟主角人數對不上時回傳標題寫的（核對用），否則 null */
export function titleTypeMismatch(title: string, students: number): string | null {
  const m = /[一1]\s*對\s*([一二三四五六1-6])/.exec(title);
  if (!m) return null;
  return CN_DIGIT[m[1]] !== students ? lessonType(CN_DIGIT[m[1]]) : null;
}
