import { NextResponse } from "next/server";
import { parseFast } from "@/lib/ai-fast";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { MODEL, WALL, buildDateTable, type ContactRow } from "@/lib/voice/parse-event";
import { buildMessageSystemPrompt, messageOutputSchema } from "@/lib/message-import";

/**
 * 貼上訊息 → 一筆主行程＋幾筆準備事項（只解析、不寫資料庫；前端預覽確認後才存）。
 * spec：docs/specs/貼上訊息建立行程.md
 */

export const runtime = "nodejs";

const bodySchema = z.object({
  text: z.string().trim().min(1).max(4000),
  calendars: z
    .array(z.object({ id: z.string(), name: z.string() }))
    .min(1)
    .max(50),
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

  // 人物走 shared_contacts（家庭老師讀不到家長人物表，0034）；0034 前退回查表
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

  let out: z.infer<typeof messageOutputSchema>;
  try {
    const message = await parseFast<z.infer<typeof messageOutputSchema>>({
      model: MODEL,
      max_tokens: 8000,
      output_config: { effort: "low", format: betaZodOutputFormat(messageOutputSchema) },
      system: buildMessageSystemPrompt({ calendars: body.calendars, contacts }),
      messages: [
        {
          role: "user",
          content: `現在時間（台北）：${body.nowHuman}
日期對照表（週一到週日；日期一律從這裡查，不要自己推算）：
${buildDateTable(body.nowWall)}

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
    console.error("[events/parse-message]", err);
    const msg = err instanceof Error ? err.message : String(err);
    const serviceDown = /credit balance|overloaded|rate.?limit|529|billing/i.test(msg);
    return NextResponse.json(
      {
        error: serviceDown
          ? "整理服務暫時無法使用，請稍後再試或手動新增"
          : "整理失敗，請檢查訊息後再試一次",
      },
      { status: 502 },
    );
  }

  // 不在清單的 id 丟掉、日期時間格式不對退回空白
  const validCal = new Set(body.calendars.map((c) => c.id));
  const validContact = new Set(contacts.filter((c) => c.is_family).map((c) => c.id));
  const m = out.main;
  if (!YMD.test(m.date)) {
    return NextResponse.json({ error: "訊息裡找不到主要行程的日期，請手動新增" }, { status: 422 });
  }
  const start = HM.test(m.start) ? m.start : "";
  const end = HM.test(m.end) ? m.end : "";
  return NextResponse.json({
    main: {
      title: m.title.trim() || "行程",
      date: m.date,
      start,
      end: start && end > start ? end : "",
      location: m.location.trim(),
      calendarId: validCal.has(m.calendarId) ? m.calendarId : body.calendars[0].id,
      subjectIds: m.subjectIds.filter((id) => validContact.has(id)),
      notes: m.notes.map((n) => n.trim()).filter(Boolean),
    },
    // 議程拆成多筆（休息不列）；格式不對的丟掉
    sessions: (out.sessions ?? [])
      .filter((x) => x.title.trim() && YMD.test(x.date) && HM.test(x.start))
      .map((x) => ({
        title: x.title.trim(),
        date: x.date,
        start: x.start,
        end: HM.test(x.end) && x.end > x.start ? x.end : "",
      }))
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)),
    preps: out.preps
      .filter((p) => YMD.test(p.date) && p.title.trim())
      .map((p) => ({
        title: p.title.trim(),
        date: p.date,
        time: HM.test(p.time) ? p.time : "",
        source: p.source.trim(),
      }))
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)),
  });
}
