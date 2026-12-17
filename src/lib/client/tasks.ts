"use client";

import { useQuery } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import type { Tables } from "@/types/database";
import { addDays } from "@/lib/tasks";
import { taipeiTodayStr } from "@/lib/date";

/**
 * 交辦事項（0047）的讀取；權限由 RLS 把關（老闆看自己交辦的、對方看交給自己的）。
 * 寫入一律走 src/lib/actions/tasks.ts。
 */

export type Task = Tables<"tasks">;
export type TaskReport = Tables<"task_reports">;

const MISSING = "交辦事項需先套用資料庫更新（0047）";
function friendly(msg: string): string {
  if (/does not exist|schema cache|Could not find/i.test(msg)) return MISSING;
  return msg;
}

export const TASKS_KEY = ["tasks"] as const;

/** 老闆：自己交辦的（未結案全部＋最近 60 天結案的） */
export function useOwnerTasks(ownerId: string | null) {
  return useQuery({
    queryKey: [...TASKS_KEY, "owner", ownerId],
    enabled: !!ownerId,
    // 對方回報、老闆結案都是在別台手機做的：切回畫面就重抓
    refetchOnWindowFocus: true,
    staleTime: 0,
    queryFn: async (): Promise<Task[]> => {
      const since = `${addDays(taipeiTodayStr(), -60)}T00:00:00Z`;
      const { data, error } = await createClient()
        .from("tasks")
        .select("*")
        .eq("owner_id", ownerId!)
        .or(`closed_at.is.null,closed_at.gte.${since}`)
        .order("end_date", { ascending: true })
        .limit(500);
      if (error) throw new Error(friendly(error.message));
      return data ?? [];
    },
  });
}

/** 被交辦的人：交給我的（未結案的，加上最近 3 天完成的，讓「完成」可以復原） */
export function useMyTasks(userId: string | null) {
  return useQuery({
    queryKey: [...TASKS_KEY, "mine", userId],
    enabled: !!userId,
    // 對方回報、老闆結案都是在別台手機做的：切回畫面就重抓
    refetchOnWindowFocus: true,
    staleTime: 0,
    queryFn: async (): Promise<Task[]> => {
      const { data, error } = await createClient()
        .from("tasks")
        .select("*")
        .eq("assignee_id", userId!)
        .is("closed_at", null)
        .order("end_date", { ascending: true })
        .limit(200);
      if (error) throw new Error(friendly(error.message));
      const cut = Date.now() - 3 * 86_400_000;
      return (data ?? []).filter((t) => t.status !== "done" || (t.done_at && Date.parse(t.done_at) > cut));
    },
  });
}

/** 一批交辦的每日回報 */
export function useTaskReports(taskIds: string[]) {
  return useQuery({
    queryKey: [...TASKS_KEY, "reports", taskIds],
    enabled: taskIds.length > 0,
    // 對方回報、老闆結案都是在別台手機做的：切回畫面就重抓
    refetchOnWindowFocus: true,
    staleTime: 0,
    queryFn: async (): Promise<TaskReport[]> => {
      const { data, error } = await createClient()
        .from("task_reports")
        .select("*")
        .in("task_id", taskIds)
        .order("report_date", { ascending: false })
        .limit(2000);
      if (error) throw new Error(friendly(error.message));
      return data ?? [];
    },
  });
}

export interface AssignableContact {
  id: string;
  name: string;
  /** 老師帳號（/teach）或員工帳號 */
  kind: "teacher" | "staff";
}

/** 老闆：可以交辦的人（自己的人物、有連登入帳號）＋可以選的小孩（家人） */
export function useTaskPeople(ownerId: string | null) {
  return useQuery({
    queryKey: [...TASKS_KEY, "people", ownerId],
    enabled: !!ownerId,
    queryFn: async () => {
      const { data, error } = await createClient()
        .from("contacts")
        .select("id, name, is_family, teacher_user_id, staff_user_id")
        .eq("owner_id", ownerId!)
        .order("name");
      if (error) throw new Error(friendly(error.message));
      const rows = (data ?? []) as {
        id: string;
        name: string;
        is_family: boolean;
        teacher_user_id?: string | null;
        staff_user_id?: string | null;
      }[];
      const assignable: AssignableContact[] = rows
        .filter((c) => c.teacher_user_id || c.staff_user_id)
        .map((c) => ({ id: c.id, name: c.name, kind: c.teacher_user_id ? "teacher" : "staff" }));
      const family = rows.filter((c) => c.is_family).map((c) => ({ id: c.id, name: c.name }));
      const names = new Map(rows.map((c) => [c.id, c.name]));
      return { assignable, family, names };
    },
  });
}

/** 老闆：還沒看過的回報＋狀態變更數（選單上的數字） */
export function useUnseenTaskCount(ownerId: string | null) {
  return useQuery({
    queryKey: [...TASKS_KEY, "unseen", ownerId],
    enabled: !!ownerId,
    refetchInterval: 5 * 60_000,
    queryFn: async (): Promise<number> => {
      const sb = createClient();
      const [a, b] = await Promise.all([
        sb
          .from("tasks")
          .select("id", { count: "exact", head: true })
          .eq("owner_id", ownerId!)
          .is("owner_seen_at", null)
          .not("status_changed_at", "is", null)
          .in("status", ["done", "blocked"]),
        sb
          .from("task_reports")
          .select("id, tasks!inner(owner_id)", { count: "exact", head: true })
          .eq("tasks.owner_id", ownerId!)
          .is("owner_seen_at", null),
      ]);
      // 0047 未套用 → 0，不要讓選單壞掉
      return (a.error ? 0 : (a.count ?? 0)) + (b.error ? 0 : (b.count ?? 0));
    },
  });
}
