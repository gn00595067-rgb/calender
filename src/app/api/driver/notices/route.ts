import { NextResponse } from "next/server";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { parseFast } from "@/lib/ai-fast";
import { createClient } from "@/lib/supabase/server";
import { MODEL, type ContactRow } from "@/lib/voice/parse-event";
import { D, taipeiDateStartUtcISO, taipeiTodayStr } from "@/lib/date";
import { driveMinutes, geocode, mapsConfigured, type LatLng } from "@/lib/travel";
import {
  buildNoticesSystemPrompt,
  buildNoticesUserMessage,
  noticesOutputSchema,
} from "@/lib/driver-notices";
import { fromZonedTime } from "date-fns-tz";

/**
 * 通知相關的人：一天的安排 → 每個要配合司機的人各一段訊息，加上要確認的地方、順路建議。
 * 只產生文字、不寫資料庫。spec：docs/specs/司機-通知相關的人.md
 */

export const runtime = "nodejs";

const bodySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  text: z.string().trim().min(1).max(3000),
});

const dayLabel = (ds: string) => {
  const iso = taipeiDateStartUtcISO(ds);
  return `${D.dateShort(iso)}（${D.weekday(iso).replace("週", "")}）`;
};

type Place = { name: string; address: string; lat: number | null; lng: number | null };

export async function POST(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "未登入" }, { status: 401 });

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "輸入格式不正確" }, { status: 400 });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "伺服器尚未設定 ANTHROPIC_API_KEY" }, { status: 500 });
  }

  // 人物同 parse-trips：走 shared_contacts，0034 前退回查表
  const r = await supabase.rpc("shared_contacts", { p_ids: null });
  const contacts = (
    r.error
      ? ((
          await supabase
            .from("contacts")
            .select("id, name, role_label, is_family, is_self, aliases")
            .order("name")
        ).data ?? [])
      : (r.data ?? [])
  ) as ContactRow[];

  let out: z.infer<typeof noticesOutputSchema>;
  try {
    const message = await parseFast<z.infer<typeof noticesOutputSchema>>({
      model: MODEL,
      max_tokens: 6000,
      output_config: { effort: "low", format: betaZodOutputFormat(noticesOutputSchema) },
      system: buildNoticesSystemPrompt({ contacts }),
      messages: [
        {
          role: "user",
          content: buildNoticesUserMessage(dayLabel(body.date), dayLabel(taipeiTodayStr()), body.text),
        },
      ],
    });
    if (message.stop_reason === "refusal" || !message.parsed_output) {
      throw new Error(`無法解析（stop_reason=${message.stop_reason}）`);
    }
    out = message.parsed_output;
  } catch (err) {
    console.error("[driver/notices]", err);
    const msg = err instanceof Error ? err.message : String(err);
    const serviceDown = /credit balance|overloaded|rate.?limit|529|billing/i.test(msg);
    return NextResponse.json(
      { error: serviceDown ? "整理服務暫時無法使用，請稍後再試" : "產生通知失敗，請再試一次" },
      { status: 502 },
    );
  }

  const validContact = new Set(contacts.map((c) => c.id));
  const people = out.people
    .filter((p) => p.message.trim())
    .map((p) => ({
      name: p.name.trim() || "（未命名）",
      contactId: p.contactId && validContact.has(p.contactId) ? p.contactId : null,
      kind: p.kind,
      message: p.message.trim(),
    }));

  const nearest = await Promise.all(
    out.nearestFirst
      .filter((n) => n.places.length >= 2)
      .slice(0, 3)
      .map((n) => rankNearest(supabase, n, body.date)),
  );

  return NextResponse.json({ people, checks: out.checks, nearest });
}

/**
 * 「哪個比較近就先送哪個」：從出發地開到各目的地的車程，近的排前面。
 * 名稱先找常用地點（家、總經理家），找不到再丟 Google 查。
 */
async function rankNearest(
  supabase: Awaited<ReturnType<typeof createClient>>,
  n: { from: string; places: string[]; time: string | null },
  date: string,
): Promise<{ from: string; ranked: { place: string; minutes: number; km: number }[]; error?: string }> {
  if (!mapsConfigured()) return { from: n.from, ranked: [], error: "車程估算還沒開通，請自己判斷順序" };
  const { data } = await supabase.from("places").select("name, address, lat, lng");
  const places = (data ?? []) as Place[];
  const resolve = async (text: string): Promise<LatLng | string> => {
    const p = places.find((x) => x.name === text.trim());
    if (p?.lat != null && p.lng != null) return { lat: p.lat, lng: p.lng };
    if (!p && text.trim().length <= 6 && !/\d/.test(text)) return `「${text}」不是地址，請到「設定 → 常用地點」加上`;
    const g = await geocode(p?.address ?? text);
    return g ? g.loc : `找不到「${text}」`;
  };
  try {
    const from = await resolve(n.from);
    if (typeof from === "string") return { from: n.from, ranked: [], error: from };
    // 模型偶爾給 9:30，補成 09:30
    const hm = n.time?.match(/^(\d{1,2}):(\d{2})$/);
    const departure = hm
      ? fromZonedTime(`${date}T${hm[1].padStart(2, "0")}:${hm[2]}`, "Asia/Taipei")
      : null;
    const ranked: { place: string; minutes: number; km: number }[] = [];
    for (const place of n.places) {
      const to = await resolve(place);
      if (typeof to === "string") return { from: n.from, ranked: [], error: to };
      ranked.push({ place, ...(await driveMinutes(from, to, departure)) });
    }
    ranked.sort((a, b) => a.minutes - b.minutes);
    return { from: n.from, ranked };
  } catch (err) {
    console.error("[driver/notices] nearest", err);
    return { from: n.from, ranked: [], error: "車程查詢失敗，請自己判斷順序" };
  }
}
