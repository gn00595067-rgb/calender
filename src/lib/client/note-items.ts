"use client";

import { useQuery } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { fetchSafeContacts } from "@/lib/client/shared-contacts";
import { addDaysStr, HANDOFF_KINDS, type ItemKind, type NoteItemView } from "@/lib/note-items";
import { taipeiTodayStr } from "@/lib/date";

/**
 * 老師回饋的學習項目＋交接清單（0044）。表還沒建（未套 0044）一律當作沒有，不讓畫面壞掉。
 * spec：docs/specs/老師回饋-交接清單與週整理.md
 */

const COLS =
  "id, note_id, event_id, kind, student_contact_id, subject, content, item_date, weekend_check, position, acked_at, acked_by";

/** 幾則回饋各自的項目 */
export function useNoteItems(noteIds: string[]) {
  const ids = [...noteIds].sort();
  return useQuery({
    queryKey: ["note-items", ids],
    enabled: ids.length > 0,
    queryFn: async (): Promise<Map<string, NoteItemView[]>> => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("note_items")
        .select(COLS)
        .in("note_id", ids)
        .order("position");
      const map = new Map<string, NoteItemView[]>();
      if (error) return map;
      for (const r of (data ?? []) as NoteItemView[]) {
        const arr = map.get(r.note_id);
        if (arr) arr.push(r);
        else map.set(r.note_id, [r]);
      }
      return map;
    },
  });
}

export interface HandoffEntry extends NoteItemView {
  eventTitle: string;
  eventStart: string;
  calendarId: string;
  studentName: string | null;
}

/**
 * 今日交接卡：最近 7 天（含明早提醒）還沒勾的交接項目，加上今天已勾的（讓家長看得到剛勾完）。
 * 只回傳自己能勾的（擁有者／編輯者的分類）——由呼叫端用 calendarId 篩。
 */
export function useHandoffInbox() {
  return useQuery({
    queryKey: ["note-items", "inbox"],
    refetchInterval: 5 * 60_000,
    queryFn: async (): Promise<HandoffEntry[]> => {
      const supabase = createClient();
      const today = taipeiTodayStr();
      const { data, error } = await supabase
        .from("note_items")
        .select(`${COLS}, events!inner(title, starts_at, calendar_id)`)
        .in("kind", [...HANDOFF_KINDS])
        .gte("item_date", addDaysStr(today, -7))
        .lte("item_date", addDaysStr(today, 1))
        .order("item_date")
        .order("position");
      if (error) return [];
      const rows = (data ?? []) as unknown as (NoteItemView & {
        events: { title: string; starts_at: string; calendar_id: string };
      })[];
      const todayStart = new Date(`${today}T00:00:00+08:00`).getTime();
      const keep = rows.filter((r) => !r.acked_at || new Date(r.acked_at).getTime() >= todayStart);
      const studentIds = [...new Set(keep.map((r) => r.student_contact_id).filter((x): x is string => !!x))];
      const names = new Map((await fetchSafeContacts(studentIds)).map((c) => [c.id, c.name]));
      return keep.map(({ events, ...r }) => ({
        ...r,
        eventTitle: events.title,
        eventStart: events.starts_at,
        calendarId: events.calendar_id,
        studentName: r.student_contact_id ? (names.get(r.student_contact_id) ?? null) : null,
      }));
    },
  });
}

export interface WeekItems {
  items: (NoteItemView & { eventTitle: string; eventStart: string; calendarId: string })[];
  children: { id: string; name: string }[];
}

/** 本週整理：一週內所有項目（依 item_date），與有學習紀錄的小孩 */
export function useWeekItems(start: string, end: string) {
  return useQuery({
    queryKey: ["note-items", "week", start, end],
    queryFn: async (): Promise<WeekItems> => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("note_items")
        .select(`${COLS}, events!inner(title, starts_at, calendar_id)`)
        .gte("item_date", start)
        .lte("item_date", end)
        .order("item_date")
        .order("position");
      if (error) return { items: [], children: [] };
      const rows = (data ?? []) as unknown as (NoteItemView & {
        events: { title: string; starts_at: string; calendar_id: string };
      })[];
      const eventIds = [...new Set(rows.map((r) => r.event_id))];
      const { data: links } = eventIds.length
        ? await supabase
            .from("event_contacts")
            .select("event_id, contact_id")
            .eq("role", "subject")
            .in("event_id", eventIds)
        : { data: [] as { event_id: string; contact_id: string }[] };
      const subjByEvent = new Map<string, string[]>();
      for (const l of links ?? []) subjByEvent.set(l.event_id, [...(subjByEvent.get(l.event_id) ?? []), l.contact_id]);
      const childIds = new Set<string>();
      for (const r of rows) {
        if (r.kind !== "learn" && r.kind !== "talent") continue;
        if (r.student_contact_id) childIds.add(r.student_contact_id);
        else for (const id of subjByEvent.get(r.event_id) ?? []) childIds.add(id);
      }
      const cts = await fetchSafeContacts([...childIds]);
      return {
        items: rows.map(({ events, ...r }) => ({
          ...r,
          kind: r.kind as ItemKind,
          eventSubjects: subjByEvent.get(r.event_id) ?? [],
          eventTitle: events.title,
          eventStart: events.starts_at,
          calendarId: events.calendar_id,
        })),
        children: cts.map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
  });
}
