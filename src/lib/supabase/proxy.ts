import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/types/database";
import {
  HOME_COOKIE,
  HOME_COOKIE_MAX_AGE,
  readHomeCookie,
  resolveHomePath,
} from "@/lib/home-path";

/**
 * 不需登入即可存取的公開路徑前綴。
 * /api/cron：排程呼叫（自帶 CRON_SECRET 驗證）；/sw.js、/manifest：手機安裝與推播要能直接抓。
 */
const PUBLIC_PATHS = ["/login", "/auth", "/api/cron", "/sw.js", "/manifest.webmanifest"];

/**
 * 在每個請求刷新 Supabase session（寫回 cookie），並保護需登入的路由。
 * Next 16：Middleware 已更名為 Proxy，功能相同。
 */
export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  // 尚未設定環境變數時，直接放行（避免本機未接 Supabase 就整站 500）。
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ) {
    return supabaseResponse;
  }

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // 重要：createServerClient 與 getClaims 之間不要插入其他邏輯，以免 session 隨機登出。
  // getClaims 在本機用公鑰驗 JWT（專案是 ES256），不必每個請求都問一次登入伺服器；
  // 過期時一樣會刷新 session。頁面內要完整使用者資料的地方仍用 getUser。
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub ?? null;
  const user = userId ? { id: userId } : null;

  const pathname = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("redirect", pathname);
    return NextResponse.redirect(url);
  }

  if (user && pathname === "/login") {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }

  // 打開 App（/）：直接轉到這個人的首頁，不必再進根頁面查一次。
  // 首頁記在 cookie；第一次（或換帳號）才查資料庫。
  if (user && pathname === "/") {
    const remembered = readHomeCookie(request.cookies.get(HOME_COOKIE)?.value, user.id);
    const home = remembered ?? (await resolveHomePath(supabase, user.id));
    const url = request.nextUrl.clone();
    url.pathname = home;
    const res = NextResponse.redirect(url);
    // 帶上剛刷新的 session cookie
    supabaseResponse.cookies.getAll().forEach((c) => res.cookies.set(c));
    if (!remembered) {
      res.cookies.set(HOME_COOKIE, `${user.id}|${home}`, {
        maxAge: HOME_COOKIE_MAX_AGE,
        path: "/",
        sameSite: "lax",
        httpOnly: true,
        secure: request.nextUrl.protocol === "https:",
      });
    }
    return res;
  }

  return supabaseResponse;
}
