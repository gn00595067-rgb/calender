import { NextResponse } from "next/server";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { parseFast } from "@/lib/ai-fast";
import { createClient } from "@/lib/supabase/server";
import { MODEL } from "@/lib/voice/parse-event";
import { matchSubject } from "@/lib/note-split";
import {
  organizeBodySchema,
  organizeOutputSchema,
  organizeSystemPrompt,
  type ItemDraft,
} from "@/lib/note-items";

/**
 * 老師回饋 → 學習項目＋交接清單（老闆 12/10）。只回傳草稿、不寫資料庫；
 * 老師在回饋框確認（可改、刪、加）後隨回饋一起存。
 * spec：docs/specs/老師回饋-交接清單與週整理.md
 */

export const runtime = "nodejs";

export async function POST(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "未登入" }, { status: 401 });

  let body: z.infer<typeof organizeBodySchema>;
  try {
    body = organizeBodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "輸入格式不正確" }, { status: 400 });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "伺服器尚未設定 ANTHROPIC_API_KEY" }, { status: 500 });
  }

  const text = [body.progress && `課程進度：${body.progress}`, body.content].filter(Boolean).join("\n\n");
  try {
    const message = await parseFast<z.infer<typeof organizeOutputSchema>>({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: "low", format: betaZodOutputFormat(organizeOutputSchema) },
      system: organizeSystemPrompt(body.subjects),
      messages: [{ role: "user", content: text }],
    });
    if (message.stop_reason === "refusal" || !message.parsed_output) {
      throw new Error(`無法整理（stop_reason=${message.stop_reason}）`);
    }
    const ids = new Set(body.subjects.map((s) => s.id));
    const items: ItemDraft[] = message.parsed_output.items
      .filter((i) => i.content.trim())
      .map((i) => ({
        kind: i.kind,
        studentId: ids.has(i.studentId) ? i.studentId : i.studentId ? matchSubject(i.studentId, body.subjects) : null,
        subject: i.subject.trim().slice(0, 40),
        content: i.content.trim().slice(0, 500),
        weekendCheck: i.weekendCheck,
      }));
    return NextResponse.json({ items });
  } catch (err) {
    console.error("[notes/organize]", err);
    return NextResponse.json({ error: "自動整理失敗，可以直接存回饋" }, { status: 502 });
  }
}
