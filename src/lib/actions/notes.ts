"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { notifyOwnerOfNote } from "@/lib/note-notify";
import { isHandoff, itemDateFor, itemDraftSchema, type ItemDraft } from "@/lib/note-items";
import { getAuthed, fail, type ActionResult } from "./helpers";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

const partSchema = z.object({
  /** 哪個小孩；null＝共同內容 */
  subjectId: z.uuid().nullable(),
  content: z.string().trim().min(1).max(4000),
});

/** 拆分確認時學到的別名（原文寫 Rick、對應到哥哥 → 哥哥多一個別名 Rick） */
const aliasSchema = z.object({
  contactId: z.uuid(),
  alias: z.string().trim().min(1).max(40),
});

/** 一則回饋最多幾張照片（家庭老師 12/16：8 張不夠，作業常一次十幾頁） */
const MAX_NOTE_PHOTOS = 30;
const photoPath = z.string().regex(/^n\/[0-9a-f-]{36}\/[\w.-]{1,80}$/);

const noteSchema = z.object({
  eventId: z.uuid(),
  content: z.string().trim().min(1, { error: "請輸入回饋內容" }).max(4000),
  /** 課程進度（當天教學進度與章節） */
  progressLabel: z.string().trim().max(1000, { error: "課程進度最多 1000 字" }).optional().nullable(),
  /** 依小孩拆分的段落（多個主角時）；未提供＝不拆 */
  parts: z.array(partSchema).max(10).optional(),
  learnAliases: z.array(aliasSchema).max(10).optional(),
  /** 學習項目＋交接清單（0044）；未提供＝沒整理 */
  items: z.array(itemDraftSchema).max(60).optional(),
  /** 照片（0045）：前端已上傳到 tutor-files 的 n/<行程 id>/… */
  photos: z
    .array(photoPath)
    .max(MAX_NOTE_PHOTOS, { error: `照片最多 ${MAX_NOTE_PHOTOS} 張` })
    .optional(),
});

/** 修改自己寫的回饋（家庭老師 12/16：送出後只能刪掉重寫）；不重推播 */
const updateSchema = z.object({
  noteId: z.uuid(),
  content: z.string().trim().min(1, { error: "請輸入回饋內容" }).max(4000),
  progressLabel: z.string().trim().max(1000, { error: "課程進度最多 1000 字" }).optional().nullable(),
  /** 已依小孩拆開的回饋：改完的各段（未提供＝沒拆過，不動） */
  parts: z.array(partSchema).max(10).optional(),
  photos: z.array(photoPath).max(MAX_NOTE_PHOTOS, { error: `照片最多 ${MAX_NOTE_PHOTOS} 張` }),
});

const itemsSchema = z.object({
  noteId: z.uuid(),
  items: z.array(itemDraftSchema).max(60),
  /** false＝不推播（家教填報修改紀錄時重寫項目，不要再推一次） */
  notify: z.boolean().optional(),
});

const partsSchema = z.object({
  noteId: z.uuid(),
  parts: z.array(partSchema).max(10),
  learnAliases: z.array(aliasSchema).max(10).optional(),
});

type DB = SupabaseClient<Database>;

/** 覆寫某則回饋的拆分段落；回傳錯誤訊息或 null */
async function writeParts(
  supabase: DB,
  noteId: string,
  parts: z.infer<typeof partSchema>[],
): Promise<string | null> {
  const { error: delErr } = await supabase.from("note_parts").delete().eq("note_id", noteId);
  if (delErr) return partsError(delErr.message);
  if (parts.length === 0) return null;
  const { error } = await supabase.from("note_parts").insert(
    parts.map((p, i) => ({
      note_id: noteId,
      subject_contact_id: p.subjectId,
      content: p.content,
      position: i,
    })),
  );
  return error ? partsError(error.message) : null;
}

function partsError(message: string): string {
  // 尚未套 0017：note_parts 表不存在
  if (/note_parts/.test(message) && /exist|schema cache/i.test(message))
    return "依小孩拆分需先套用資料庫更新（0017），回饋本身已存好";
  return message;
}

/**
 * 覆寫某則回饋的學習項目＋交接清單（0044）；回傳錯誤訊息或 null。
 * 日期用行程那天（台北）：明早提醒＝隔天。家長已勾過的不會因為老師重存而消失——重存只在老師改內容時發生，屆時重勾。
 */
async function writeItems(
  supabase: DB,
  noteId: string,
  items: ItemDraft[],
): Promise<string | null> {
  const { data: note, error: nErr } = await supabase
    .from("event_notes")
    .select("event_id, events!inner(starts_at)")
    .eq("id", noteId)
    .maybeSingle();
  if (nErr || !note) return itemsError(nErr?.message ?? "找不到這則回饋");
  const startsAt = (note.events as unknown as { starts_at: string }).starts_at;
  const lessonDate = new Date(startsAt).toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" });
  const { error: delErr } = await supabase.from("note_items").delete().eq("note_id", noteId);
  if (delErr) return itemsError(delErr.message);
  if (items.length === 0) return null;
  const { error } = await supabase.from("note_items").insert(
    items.map((it, i) => ({
      note_id: noteId,
      event_id: note.event_id,
      kind: it.kind,
      student_contact_id: it.studentId,
      subject: it.subject,
      content: it.content,
      item_date: itemDateFor(it.kind, lessonDate),
      weekend_check: it.weekendCheck,
      position: i,
    })),
  );
  return error ? itemsError(error.message) : null;
}

function itemsError(message: string): string {
  // 尚未套 0044：note_items 表不存在
  if (/note_items/.test(message) && /exist|schema cache/i.test(message))
    return "交接清單需先套用資料庫更新（0044），回饋本身已存好";
  return message;
}

/** 把學到的別名加進人物（已有就略過；不是自己的人物或尚未套 0017 時靜默略過） */
async function learnAliases(supabase: DB, items: z.infer<typeof aliasSchema>[]) {
  for (const { contactId, alias } of items) {
    const { data } = await supabase
      .from("contacts")
      .select("*")
      .eq("id", contactId)
      .maybeSingle();
    if (!data || !Array.isArray(data.aliases)) continue;
    const lower = alias.toLowerCase();
    if (data.name.toLowerCase() === lower) continue;
    if (data.aliases.some((a) => a.toLowerCase() === lower)) continue;
    await supabase
      .from("contacts")
      .update({ aliases: [...data.aliases, alias] })
      .eq("id", contactId);
  }
}

export async function createNoteAction(
  input: unknown,
): Promise<ActionResult<{ partsWarning: string | null }>> {
  const parsed = noteSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入有誤");
  try {
    const { supabase, user } = await getAuthed();
    const { data: note, error } = await supabase
      .from("event_notes")
      .insert({
        event_id: parsed.data.eventId,
        author_id: user.id,
        content: parsed.data.content,
        progress_label: parsed.data.progressLabel ?? null,
        // 沒照片就不帶這欄：0045 未套用前照常能存
        ...(parsed.data.photos?.length
          ? { photos: parsed.data.photos.filter((p) => p.startsWith(`n/${parsed.data.eventId}/`)) }
          : {}),
      })
      .select("id")
      .single();
    if (error || !note) return fail(error?.message ?? "新增失敗");
    let partsWarning: string | null = null;
    if (parsed.data.parts?.length) {
      partsWarning = await writeParts(supabase, note.id, parsed.data.parts);
    }
    if (parsed.data.items?.length) {
      const w = await writeItems(supabase, note.id, parsed.data.items);
      if (w) partsWarning = partsWarning ? `${partsWarning}；${w}` : w;
    }
    if (parsed.data.learnAliases?.length) await learnAliases(supabase, parsed.data.learnAliases);
    // 不是擁有者寫的 → 推播給擁有者（Peggy 11/24）；有交接清單時改推「今日交接」給家長
    await notifyOwnerOfNote(note.id);
    revalidatePath("/", "layout");
    return { ok: true, data: { partsWarning } };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失敗");
  }
}

export async function updateNoteAction(input: unknown): Promise<ActionResult> {
  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入有誤");
  try {
    const { supabase, user } = await getAuthed();
    const { data: note } = await supabase
      .from("event_notes")
      .select("event_id, author_id")
      .eq("id", parsed.data.noteId)
      .maybeSingle();
    if (!note) return fail("找不到這則回饋");
    if (note.author_id !== user.id) return fail("只能修改自己寫的回饋");
    const { error } = await supabase
      .from("event_notes")
      .update({
        content: parsed.data.content,
        progress_label: parsed.data.progressLabel ?? null,
        // 只認這個行程資料夾的照片
        photos: parsed.data.photos.filter((p) => p.startsWith(`n/${note.event_id}/`)),
      })
      .eq("id", parsed.data.noteId);
    if (error) return fail(error.message);
    if (parsed.data.parts) {
      const err = await writeParts(supabase, parsed.data.noteId, parsed.data.parts);
      if (err) return fail(err);
    }
    revalidatePath("/", "layout");
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失敗");
  }
}

/** 已存的回饋補拆／重拆（只有作者可以，RLS 把關） */
export async function saveNotePartsAction(input: unknown): Promise<ActionResult> {
  const parsed = partsSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入有誤");
  try {
    const { supabase } = await getAuthed();
    const err = await writeParts(supabase, parsed.data.noteId, parsed.data.parts);
    if (err) return fail(err);
    if (parsed.data.learnAliases?.length) await learnAliases(supabase, parsed.data.learnAliases);
    revalidatePath("/", "layout");
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失敗");
  }
}

export async function deleteNoteAction(id: string): Promise<ActionResult> {
  if (!z.uuid().safeParse(id).success) return fail("參數有誤");
  try {
    const { supabase } = await getAuthed();
    // 照片（0045）一起刪；查不到欄位（未套用）就略過
    const { data: note } = await supabase.from("event_notes").select("*").eq("id", id).maybeSingle();
    const { error } = await supabase.from("event_notes").delete().eq("id", id);
    if (error) return fail(error.message);
    if (note?.photos?.length) await supabase.storage.from("tutor-files").remove(note.photos);
    revalidatePath("/", "layout");
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失敗");
  }
}

/** 已存的回饋補整理／重整學習項目與交接清單（只有作者，RLS 把關） */
export async function saveNoteItemsAction(input: unknown): Promise<ActionResult> {
  const parsed = itemsSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "輸入有誤");
  try {
    const { supabase } = await getAuthed();
    const err = await writeItems(supabase, parsed.data.noteId, parsed.data.items);
    if (err) return fail(err);
    // 補整理出交接清單 → 一樣推「今日交接」給家長
    if (parsed.data.notify !== false && parsed.data.items.some((i) => isHandoff(i.kind)))
      await notifyOwnerOfNote(parsed.data.noteId);
    revalidatePath("/", "layout");
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失敗");
  }
}

/** 家長勾「已簽／已提醒／知道了」或取消（只有擁有者、編輯者；資料庫函式把關） */
export async function ackNoteItemAction(id: string, ack: boolean): Promise<ActionResult> {
  if (!z.uuid().safeParse(id).success) return fail("參數有誤");
  try {
    const { supabase } = await getAuthed();
    const { data, error } = await supabase.rpc("ack_note_item", { p_id: id, p_ack: ack });
    if (error) return fail(itemsError(error.message));
    if (!data) return fail("只有家長可以勾選");
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失敗");
  }
}
