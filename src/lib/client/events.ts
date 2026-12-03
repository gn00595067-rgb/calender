"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { useAppData } from "@/components/app/app-data";
import { driverFromRow, type DriverInfo, type DriverTrip } from "@/lib/driver";
import type { ProposalRow } from "@/lib/client/proposals";
import { fetchSafeContacts } from "@/lib/client/shared-contacts";

/** 視圖用行程（含精簡關聯） */
export interface CalEvent {
  id: string;
  calendar_id: string;
  /** 登錄者（老師身分只能改／刪自己登錄的） */
  creator_id: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  is_important: boolean;
  recurrence_rule: string | null;
  recurrence_group_id: string | null;
  reminder_minutes: number | null;
  /** 第二個提醒（0022 前為 null） */
  reminder2_minutes: number | null;
  /** 全部相關者（主角＋相關人物），供顯示與搜尋相容 */
  contactNames: string[];
  /** 主角（誰的行程） */
  subjectNames: string[];
  /** 相關人物（拜訪／參與／對象） */
  participantNames: string[];
  tagNames: string[];
  finance: {
    direction: "expense" | "income";
    amount: number;
    is_settled: boolean;
    /** 上課形式快照（1對1／1對2…）；未用收費方案為 null */
    lesson_label: string | null;
    /** 這堂含的加收（如交通費）；無則 null */
    extra_fee: number | null;
    extra_label: string | null;
  }[];
  noteCount: number;
  noteAuthorIds: string[];
  /** 司機接送設定；不需要司機為 null */
  driver: DriverInfo | null;
  /** 估算車程與「該出門了」（0027）；沒估算過為 null */
  travel: TravelInfo | null;
  /** 上課方式（0041）：separate＝各別上（每位主角各 1對1，時間平分）；null＝一起上 */
  lessonMode?: "separate" | null;
  /** 老師的規則（0030）：人物名字 → 規則；只放有寫的 */
  contactRules?: Record<string, string>;
  /** 待審核的提議（0030）：只在擁有者的月曆上用虛線顯示，不是正式行程 */
  proposal?: ProposalRow;
}

export type TravelInfo = {
  minutes: number;
  origin: string | null;
  /** 該出門了：開始前幾分鐘推播；null＝不提醒 */
  leaveMinutes: number | null;
};

/** 行程原始列（events 表 Row） */
type EventRowLite = {
  id: string;
  calendar_id: string;
  creator_id: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  is_important: boolean;
  recurrence_rule: string | null;
  recurrence_group_id: string | null;
  reminder_minutes: number | null;
  // 0022 第二個提醒（套 migration 前查不到）
  reminder2_minutes?: number | null;
  // 0009 司機接送（套 migration 前查不到）
  needs_driver?: boolean;
  driver_trip?: DriverTrip | null;
  driver_pickup_minutes?: number | null;
  driver_pickup_location?: string | null;
  driver_dropoff_location?: string | null;
  driver_note?: string | null;
  // 0042 乘客姓名
  driver_passenger?: string | null;
  // 0027 車程估算與出門提醒
  travel_minutes?: number | null;
  travel_origin?: string | null;
  leave_minutes?: number | null;
  // 0041 上課方式
  lesson_mode?: string | null;
};

/** 將行程原始列補上人物／標籤／財務／回饋數等關聯 */
export async function enrichEvents(rows: EventRowLite[]): Promise<CalEvent[]> {
  if (rows.length === 0) return [];
  const supabase = createClient();
  const ids = rows.map((e) => e.id);

  const [ecRes, etRes, finRes, noteRes] = await Promise.all([
    supabase
      .from("event_contacts")
      .select("event_id, contact_id, role")
      .in("event_id", ids),
    supabase.from("event_tags").select("event_id, tag_id").in("event_id", ids),
    supabase
      .from("finance_records")
      // 用 * 而非列欄位：0008 前的庫沒有 lesson_label，列出會查詢失敗
      .select("*")
      .in("event_id", ids),
    supabase.from("event_notes").select("event_id, author_id").in("event_id", ids),
  ]);

  const contactIds = [...new Set((ecRes.data ?? []).map((r) => r.contact_id))];
  const tagIds = [...new Set((etRes.data ?? []).map((r) => r.tag_id))];

  const [safeContacts, tagsRes] = await Promise.all([
    // 不含錢的欄位（家庭老師讀不到人物表整列，0034）
    fetchSafeContacts(contactIds),
    tagIds.length
      ? supabase.from("tags").select("id, name").in("id", tagIds)
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ]);
  const contactsRes = { data: safeContacts };
  const rulesById = new Map(
    safeContacts.filter((c) => c.rules?.trim()).map((c) => [c.id, c.rules!.trim()]),
  );
  const rulesByEvent = new Map<string, Record<string, string>>();

  const contactName = new Map((contactsRes.data ?? []).map((c) => [c.id, c.name]));
  const tagName = new Map((tagsRes.data ?? []).map((t) => [t.id, t.name]));

  function pushInto<V>(map: Map<string, V[]>, key: string, val: V) {
    const arr = map.get(key);
    if (arr) arr.push(val);
    else map.set(key, [val]);
  }

  const subjectsByEvent = new Map<string, string[]>();
  const participantsByEvent = new Map<string, string[]>();
  for (const r of ecRes.data ?? []) {
    const n = contactName.get(r.contact_id);
    if (!n) continue;
    const rule = rulesById.get(r.contact_id);
    if (rule) rulesByEvent.set(r.event_id, { ...rulesByEvent.get(r.event_id), [n]: rule });
    if (r.role === "subject") pushInto(subjectsByEvent, r.event_id, n);
    else pushInto(participantsByEvent, r.event_id, n);
  }
  const tagsByEvent = new Map<string, string[]>();
  for (const r of etRes.data ?? []) {
    const n = tagName.get(r.tag_id);
    if (n) pushInto(tagsByEvent, r.event_id, n);
  }
  const finByEvent = new Map<string, CalEvent["finance"]>();
  for (const r of finRes.data ?? []) {
    if (!r.event_id) continue;
    pushInto(finByEvent, r.event_id, {
      direction: r.direction,
      amount: r.amount,
      is_settled: r.is_settled,
      lesson_label: r.lesson_label ?? null,
      extra_fee: r.extra_fee ?? null,
      extra_label: r.extra_label ?? null,
    });
  }
  const noteCount = new Map<string, number>();
  const noteAuthors = new Map<string, Set<string>>();
  for (const r of noteRes.data ?? []) {
    noteCount.set(r.event_id, (noteCount.get(r.event_id) ?? 0) + 1);
    const set = noteAuthors.get(r.event_id) ?? new Set<string>();
    set.add(r.author_id);
    noteAuthors.set(r.event_id, set);
  }

  return rows.map((e) => ({
    id: e.id,
    calendar_id: e.calendar_id,
    creator_id: e.creator_id,
    title: e.title,
    description: e.description,
    location: e.location,
    starts_at: e.starts_at,
    ends_at: e.ends_at,
    all_day: e.all_day,
    is_important: e.is_important,
    recurrence_rule: e.recurrence_rule,
    recurrence_group_id: e.recurrence_group_id,
    reminder_minutes: e.reminder_minutes,
    reminder2_minutes: e.reminder2_minutes ?? null,
    subjectNames: subjectsByEvent.get(e.id) ?? [],
    participantNames: participantsByEvent.get(e.id) ?? [],
    contactNames: [
      ...(subjectsByEvent.get(e.id) ?? []),
      ...(participantsByEvent.get(e.id) ?? []),
    ],
    tagNames: tagsByEvent.get(e.id) ?? [],
    contactRules: rulesByEvent.get(e.id),
    finance: finByEvent.get(e.id) ?? [],
    noteCount: noteCount.get(e.id) ?? 0,
    noteAuthorIds: [...(noteAuthors.get(e.id) ?? [])],
    driver: driverFromRow(e),
    travel:
      e.travel_minutes == null
        ? null
        : { minutes: e.travel_minutes, origin: e.travel_origin ?? null, leaveMinutes: e.leave_minutes ?? null },
    lessonMode: e.lesson_mode === "separate" ? "separate" : null,
  }));
}

export async function fetchEventsInRange(
  startIso: string,
  endIso: string,
  calendarIds: string[],
): Promise<CalEvent[]> {
  if (calendarIds.length === 0) return [];
  const supabase = createClient();

  const { data: events, error } = await supabase
    .from("events")
    .select("*")
    .in("calendar_id", calendarIds)
    .lt("starts_at", endIso)
    .gt("ends_at", startIso)
    .order("starts_at", { ascending: true });
  if (error) throw new Error(error.message);
  return enrichEvents(events ?? []);
}

/** 讀取指定 UTC 區間內、目前顯示中分類的行程 */
export function useCalendarEvents(
  startIso: string,
  endIso: string,
  opts?: { keepPrevious?: boolean },
) {
  const { visibleIds } = useAppData();
  const ids = [...visibleIds].sort();
  return useQuery({
    queryKey: ["events", startIso, endIso, ids],
    queryFn: () => fetchEventsInRange(startIso, endIso, ids),
    // 月曆往下接週時，舊的先留著，不要整個閃成載入中
    placeholderData: opts?.keepPrevious ? keepPreviousData : undefined,
  });
}

/** 重複系列裡每一筆的開始時間（編輯時顯示「到哪天、共幾次」與延長重複用） */
export function useSeriesStarts(groupId: string | null) {
  return useQuery({
    queryKey: ["events", "series", groupId],
    enabled: !!groupId,
    queryFn: async (): Promise<string[]> => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("events")
        .select("starts_at")
        .eq("recurrence_group_id", groupId!)
        .order("starts_at", { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => r.starts_at);
    },
  });
}
