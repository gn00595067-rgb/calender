import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { MODEL, type ContactRow } from "@/lib/voice/parse-event";
import { driverFromRow, DRIVER_TRIPS } from "@/lib/driver";
import { taipeiDateEndExclusiveUtcISO, taipeiDateStartUtcISO, D } from "@/lib/date";
import {
  HM,
  buildTripsSystemPrompt,
  buildTripsUserMessage,
  tripsOutputSchema,
  type DayEvent,
} from "@/lib/driver-import";

/**
 * 司機：把手打的接送清單（一天）交給 Claude 整理成「一趟一列」，並對到這天的既有行程。
 * 只解析、不寫資料庫；前端預覽確認後才存。spec：docs/specs/司機-貼上接送清單匯入.md
 */

export const runtime = "nodejs";

const bodySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  text: z.string().trim().min(1).max(3000),
  calendars: z
    .array(z.object({ id: z.string(), name: z.string() }))
    .min(1)
    .max(50),
});

/** HH:mm（台北） */
const hm = (iso: string) => D.time(iso);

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

  // 人物走 shared_contacts（家庭老師讀不到家長的人物表，0034）；0034 前退回查表
  const contactsP = Promise.resolve(supabase.rpc("shared_contacts", { p_ids: null })).then(
    async (r) =>
      (r.error
        ? ((
            await supabase
              .from("contacts")
              .select("id, name, role_label, is_family, is_self, aliases")
              .order("name")
          ).data ?? [])
        : (r.data ?? [])) as ContactRow[],
  );
  const eventsP = supabase
    .from("events")
    .select(
      "id, calendar_id, title, location, starts_at, ends_at, all_day, needs_driver, driver_trip, driver_pickup_minutes, driver_pickup_location, driver_dropoff_location, driver_note",
    )
    .gte("starts_at", taipeiDateStartUtcISO(body.date))
    .lt("starts_at", taipeiDateEndExclusiveUtcISO(body.date))
    .order("starts_at");
  const [contacts, evRes] = await Promise.all([contactsP, eventsP]);
  if (evRes.error) {
    console.error("[driver/parse-trips] events", evRes.error.message);
    return NextResponse.json({ error: "讀不到這天的行程，請稍後再試" }, { status: 500 });
  }
  const rows = evRes.data ?? [];
  const nameById = new Map(contacts.map((c) => [c.id, c.name]));
  const subjects = new Map<string, string[]>();
  if (rows.length) {
    const { data: ecs } = await supabase
      .from("event_contacts")
      .select("event_id, contact_id")
      .eq("role", "subject")
      .in(
        "event_id",
        rows.map((r) => r.id),
      );
    for (const ec of ecs ?? []) {
      const n = nameById.get(ec.contact_id);
      if (!n) continue;
      subjects.set(ec.event_id, [...(subjects.get(ec.event_id) ?? []), n]);
    }
  }
  const dayEvents: DayEvent[] = rows.map((r) => {
    const drv = driverFromRow(r);
    return {
      id: r.id,
      calendarId: r.calendar_id,
      title: r.title,
      location: r.location,
      start: hm(r.starts_at),
      end: hm(r.ends_at),
      allDay: r.all_day,
      subjectNames: subjects.get(r.id) ?? [],
      driver: drv
        ? `${DRIVER_TRIPS.find((t) => t.value === drv.trip)?.label}，提早 ${drv.pickupMinutes} 分，從 ${drv.pickupLocation || "家"}`
        : null,
    };
  });

  const client = new Anthropic();
  let out: z.infer<typeof tripsOutputSchema>;
  try {
    const message = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(tripsOutputSchema) },
      system: buildTripsSystemPrompt({ calendars: body.calendars, contacts }),
      messages: [
        {
          role: "user",
          content: buildTripsUserMessage(
            `${body.date}（${D.weekday(taipeiDateStartUtcISO(body.date))}）`,
            dayEvents,
            body.text,
          ),
        },
      ],
    });
    if (message.stop_reason === "refusal" || !message.parsed_output) {
      throw new Error(`無法解析（stop_reason=${message.stop_reason}）`);
    }
    out = message.parsed_output;
  } catch (err) {
    console.error("[driver/parse-trips]", err);
    const msg = err instanceof Error ? err.message : String(err);
    const serviceDown = /credit balance|overloaded|rate.?limit|529|billing/i.test(msg);
    return NextResponse.json(
      {
        error: serviceDown
          ? "整理服務暫時無法使用，請稍後再試或手動新增"
          : "整理失敗，請檢查清單後再試一次",
      },
      { status: 502 },
    );
  }

  // 不在清單的 id 丟掉、時間格式不對退回 null；一筆既有行程只對一列
  const validCal = new Set(body.calendars.map((c) => c.id));
  const validEvent = new Set(dayEvents.map((e) => e.id));
  const usedEvent = new Set<string>();
  const time = (v: string | null) => (v && HM.test(v) ? v : null);
  const trips = out.trips
    .map((t) => {
      const match =
        t.matchEventId && validEvent.has(t.matchEventId) && !usedEvent.has(t.matchEventId)
          ? t.matchEventId
          : null;
      if (match) usedEvent.add(match);
      return {
        goTime: time(t.goTime),
        returnTime: time(t.returnTime),
        from: t.from?.trim() || null,
        to: t.to?.trim() || null,
        backTo: t.backTo?.trim() || null,
        passengerIds: t.passengerIds.filter((id) => nameById.has(id)),
        passengerText: t.passengerText.trim(),
        title: t.title.trim() || "接送",
        note: t.note?.trim() || null,
        matchEventId: match,
        calendarId: t.calendarId && validCal.has(t.calendarId) ? t.calendarId : null,
        sourceLines: t.sourceLines,
      };
    })
    .filter((t) => t.goTime || t.returnTime);

  return NextResponse.json({ trips, events: dayEvents });
}
