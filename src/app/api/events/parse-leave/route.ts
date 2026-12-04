import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { MODEL, WALL, buildDateTable, type ContactRow } from "@/lib/voice/parse-event";
import { buildLeaveSystemPrompt, leaveOutputSchema } from "@/lib/leave-import";
import { holidayReference } from "@/lib/holidays-server";

/**
 * 人員請假訊息 → 請假區間＋補班／可安排選項（只解析、不寫資料庫）。
 * spec：docs/specs/請假補班-貼上訊息.md
 */

export const runtime = "nodejs";

const bodySchema = z.object({
  text: z.string().trim().min(1).max(4000),
  nowWall: z.string().regex(WALL),
  nowHuman: z.string().min(1).max(60),
});

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^\d{2}:\d{2}$/;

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
    return NextResponse.json({ error: "輸入格式不正確（訊息最多 4000 字）" }, { status: 400 });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "伺服器尚未設定 ANTHROPIC_API_KEY" }, { status: 500 });
  }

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

  const holidays = await holidayReference(Number(body.nowWall.slice(0, 4)));
  let out: z.infer<typeof leaveOutputSchema>;
  try {
    const message = await new Anthropic().beta.messages.parse({
      model: MODEL,
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(leaveOutputSchema) },
      system: buildLeaveSystemPrompt({ contacts }),
      messages: [
        {
          role: "user",
          content: `現在時間（台北）：${body.nowHuman}
日期對照表（週一到週日；日期一律從這裡查，不要自己推算）：
${buildDateTable(body.nowWall)}

國定假日（「小年夜到初二」這類說法從這裡查）：
${holidays || "（讀不到）"}

訊息：
${body.text}`,
        },
      ],
    });
    if (message.stop_reason === "refusal" || !message.parsed_output) {
      throw new Error(`無法解析（stop_reason=${message.stop_reason}）`);
    }
    out = message.parsed_output;
  } catch (err) {
    console.error("[events/parse-leave]", err);
    const msg = err instanceof Error ? err.message : String(err);
    const serviceDown = /credit balance|overloaded|rate.?limit|529|billing/i.test(msg);
    return NextResponse.json(
      { error: serviceDown ? "整理服務暫時無法使用，請稍後再試" : "整理失敗，請檢查訊息後再試一次" },
      { status: 502 },
    );
  }

  const byId = new Map(contacts.map((c) => [c.id, c]));
  const family = new Set(contacts.filter((c) => c.is_family).map((c) => c.id));
  const okRange = (a: string, b: string) => YMD.test(a) && YMD.test(b) && a <= b;
  const person = byId.get(out.personId) && !byId.get(out.personId)!.is_family ? out.personId : "";
  return NextResponse.json({
    person: person ? byId.get(person)!.name : out.person.trim(),
    personId: person,
    leaves: out.leaves
      .filter((l) => okRange(l.from, l.to))
      .map((l) => ({ from: l.from, to: l.to, reason: l.reason.trim(), source: l.source.trim() })),
    options: out.options
      .filter((o) => okRange(o.from, o.to) && o.title.trim())
      .map((o) => {
        const start = HM.test(o.start) ? o.start : "";
        const end = HM.test(o.end) ? o.end : "";
        return {
          title: o.title.trim(),
          kind: o.kind,
          from: o.from,
          to: o.to,
          start,
          end: start && end > start ? end : "",
          subjectIds: o.subjectIds.filter((id) => family.has(id)),
          source: o.source.trim(),
        };
      }),
  });
}
