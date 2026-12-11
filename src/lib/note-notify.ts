import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPushToUser } from "@/lib/push";
import { handoffSummary, isHandoff, KIND_META, type ItemKind } from "@/lib/note-items";

/** 家長＝分類擁有者＋被分享「編輯」的人（例如爸爸）；交接清單推給他們 */
export async function parentsOfCalendar(sb: SupabaseClient, calendarId: string, ownerId: string): Promise<string[]> {
  const { data } = await sb
    .from("calendar_shares")
    .select("member_id")
    .eq("calendar_id", calendarId)
    .eq("role", "editor")
    .not("member_id", "is", null);
  return [...new Set([ownerId, ...(data ?? []).map((r) => r.member_id as string)])];
}

/**
 * 有人寫了學習回饋 → 推播給行事曆擁有者（Peggy 11/24：老師寫完回饋要在桌面跳通知）。
 * 擁有者自己寫的不推。推播失敗不影響回饋本身。
 */
export async function notifyOwnerOfNote(noteId: string): Promise<void> {
  try {
    const admin = createAdminClient();
    const { data: n } = await admin
      .from("event_notes")
      .select("id, author_id, content, created_at, events!inner(title, starts_at, calendar_id, calendars!inner(owner_id))")
      .eq("id", noteId)
      .maybeSingle();
    if (!n) return;
    const ev = n.events as unknown as {
      title: string;
      starts_at: string;
      calendar_id: string;
      calendars: { owner_id: string };
    };
    const ownerId = ev.calendars.owner_id;
    if (!ownerId) return;
    const { data: p } = await admin.from("profiles").select("display_name").eq("id", n.author_id).maybeSingle();
    const day = new Date(ev.starts_at).toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" });
    const md = `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

    // 有交接清單（0044）→ 推「今日交接」給家長（擁有者＋編輯者，作者本人除外）
    const { data: items } = await admin
      .from("note_items")
      .select("kind, content")
      .eq("note_id", n.id)
      .order("position");
    const handoff = (items ?? []).filter((i) => isHandoff(i.kind as ItemKind));
    if (handoff.length) {
      const parents = (await parentsOfCalendar(admin, ev.calendar_id, ownerId)).filter(
        (id) => id !== n.author_id,
      );
      const first = handoff
        .slice(0, 3)
        .map((i) => `${KIND_META[i.kind as ItemKind].emoji}${i.content}`)
        .join(" ");
      for (const uid of parents) {
        await sendPushToUser(admin, uid, {
          title: `${p?.display_name || "老師"}的今日交接：${handoffSummary(handoff.map((i) => i.kind as ItemKind))}`,
          body: `${md} ${first}`,
          tag: `handoff-${n.id}`,
          url: `/week-sheet?handoff=1`,
        });
      }
      return;
    }

    if (ownerId === n.author_id) return;
    const text = n.content.replace(/\s+/g, " ").trim();
    await sendPushToUser(admin, ownerId, {
      title: `${p?.display_name || "老師"} 寫了學習回饋`,
      body: `${md} ${ev.title}｜${text.length > 60 ? `${text.slice(0, 60)}…` : text}`,
      tag: `note-${n.id}`,
      url: `/calendar?date=${day}&view=day`,
    });
  } catch (e) {
    console.error("[note notify]", e);
  }
}
