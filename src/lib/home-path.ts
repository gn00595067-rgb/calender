import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

/** 記住首頁的 cookie：值為「使用者 id|路徑」，換帳號登入就對不上、會重查 */
export const HOME_COOKIE = "execcal_home";
/** 首頁很少變（改「本人」或分享身分時才會），記 7 天 */
export const HOME_COOKIE_MAX_AGE = 60 * 60 * 24 * 7;
const HOME_PATHS = new Set(["/week-sheet", "/propose", "/book-driver", "/calendar"]);

/** 從 cookie 取出這個使用者記住的首頁；沒有或不是本人的就回 null */
export function readHomeCookie(value: string | undefined, userId: string): string | null {
  if (!value) return null;
  const [uid, path] = value.split("|");
  return uid === userId && HOME_PATHS.has(path) ? path : null;
}

/**
 * 登入後／打開 App 的第一頁：行事曆主人（人物裡有自己勾「本人」的，如 Peggy）先看週行程表，
 * 其他人（豪哥、家教）照舊看月曆。（Elsa 11/11：Peggy姐開啟第一個頁面要是週行程表）
 */
export async function resolveHomePath(
  supabase: SupabaseClient<Database>,
  userId: string,
): Promise<string> {
  const { data, error } = await supabase
    .from("contacts")
    .select("id")
    .eq("owner_id", userId)
    .eq("is_self", true)
    .limit(1);
  // 0015 前沒有 is_self → 照舊月曆
  if (!error && data?.length) return "/week-sheet";
  // 只有「只看空檔」身分（秘書）：沒有自己的分類、也沒有其他分享 → 直接進幫排行程（0030）
  const [{ count: own }, { data: shares }] = await Promise.all([
    supabase.from("calendars").select("id", { count: "exact", head: true }).eq("owner_id", userId),
    supabase.from("calendar_shares").select("role").eq("member_id", userId),
  ]);
  const roles = (shares ?? []).map((s) => s.role);
  if (!own && roles.length > 0 && roles.every((r) => r === "freebusy")) return "/propose";
  // 只有「用車預約」身分（公司財務人員）→ 直接進預約用車（0042）
  if (!own && roles.length > 0 && roles.every((r) => r === "booker")) return "/book-driver";
  return "/calendar";
}
