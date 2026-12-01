import "server-only";
import { createClient } from "@/lib/supabase/server";
import { resolveHomePath } from "@/lib/home-path";

/** 首頁路徑（判斷規則見 resolveHomePath）；一般由 proxy 先處理，這裡是備援 */
export async function homePath(): Promise<string> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return "/login";
  return resolveHomePath(supabase, user.id);
}
