import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { AccessibleCalendar } from "@/types/domain";
import type { ShareRole } from "@/lib/constants";

/**
 * 取得目前使用者可存取的所有行事曆（自己擁有 + 被分享），並標註有效角色。
 * 依賴 RLS：使用者只會看到自己有權存取的列。
 * 以兩段查詢取代 join 內嵌，避免手寫型別未含 Relationships 造成的型別問題。
 */
export async function getAccessibleCalendars(
  userId: string,
): Promise<AccessibleCalendar[]> {
  const supabase = await createClient();

  const [ownedRes, sharesRes] = await Promise.all([
    supabase
      .from("calendars")
      .select("*")
      .eq("owner_id", userId)
      .order("position", { ascending: true })
      .order("created_at", { ascending: true }),
    supabase
      .from("calendar_shares")
      .select("calendar_id, role")
      .eq("member_id", userId)
      // 只看空檔的分類不放進行事曆畫面（讀不到內容），只在「幫排行程」頁用（0030）
      // 用車預約（0042）也一樣：讀不到內容，只在「預約用車」頁用
      .not("role", "in", "(freebusy,booker)"),
  ]);

  const owned: AccessibleCalendar[] = (ownedRes.data ?? []).map((c) => ({
    ...c,
    effectiveRole: "owner",
    isOwned: true,
  }));
  const ownedIds = new Set(owned.map((c) => c.id));

  const shares = (sharesRes.data ?? []).filter(
    (s) => !ownedIds.has(s.calendar_id),
  );

  let shared: AccessibleCalendar[] = [];
  if (shares.length > 0) {
    const roleById = new Map<string, ShareRole>(
      shares.map((s) => [s.calendar_id, s.role as ShareRole]),
    );
    const { data: sharedCals } = await supabase
      .from("calendars")
      .select("*")
      .in("id", [...roleById.keys()]);

    const ownerIds = [...new Set((sharedCals ?? []).map((c) => c.owner_id))];
    const { data: owners } = ownerIds.length
      ? await supabase.from("profiles").select("id, display_name").in("id", ownerIds)
      : { data: [] as { id: string; display_name: string }[] };
    const ownerName = new Map((owners ?? []).map((p) => [p.id, p.display_name]));

    shared = (sharedCals ?? []).map((c) => ({
      ...c,
      effectiveRole: roleById.get(c.id) ?? "viewer",
      isOwned: false,
      ownerName: ownerName.get(c.owner_id) || undefined,
    }));
  }

  return [...owned, ...shared];
}
