"use client";

import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MessageSquare, Trash2, Scissors, Loader2, ChevronRight, Languages, Undo2, ListChecks, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useAppData } from "@/components/app/app-data";
import { MyTasks } from "@/components/tasks/my-tasks";
import { useEventNotes, useNoteContext, type NotePartView, type NoteView } from "@/lib/client/notes";
import {
  createNoteAction,
  deleteNoteAction,
  saveNoteItemsAction,
  saveNotePartsAction,
  updateNoteAction,
} from "@/lib/actions/notes";
import { useNoteItems } from "@/lib/client/note-items";
import type { HomeworkCheck, ItemDraft } from "@/lib/note-items";
import { imageForAi, removeFiles, uploadFile } from "@/lib/client/tutor";
import { PhotoField, PhotoGrid, type PhotoState } from "@/components/tutor/photos";
import { ItemsEditor, ItemsView, toDrafts } from "./note-items-ui";
import { teacherLabel, type NotePartDraft, type PersonLite } from "@/lib/learning";
import { looksEnglish } from "@/lib/note-translate";
import { D } from "@/lib/date";
import { looksNonLesson } from "@/lib/rate-plans";

/** AI 拆分結果（確認前的草稿） */
interface SplitDraft {
  shared: string;
  children: { subjectId: string | null; nameInText: string; content: string }[];
}

type AliasLearn = { contactId: string; alias: string };

async function requestSplit(content: string, subjects: PersonLite[]): Promise<SplitDraft> {
  const res = await fetch("/api/notes/split", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content,
      subjects: subjects.map((s) => ({ id: s.id, name: s.name, aliases: s.aliases ?? [] })),
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "自動拆分失敗");
  return json as SplitDraft;
}

/** 學習項目＋交接清單（0044）：AI 整理的草稿 */
async function requestOrganize(
  content: string,
  progress: string,
  subjects: PersonLite[],
  photos: File[] = [],
): Promise<{ items: ItemDraft[]; homework: HomeworkCheck[] }> {
  // 照片（聯絡簿、作業）縮小後一起給 AI 看，最多 4 張
  const images = (await Promise.all(photos.slice(0, 4).map(imageForAi))).filter(
    (x): x is NonNullable<typeof x> => !!x,
  );
  const res = await fetch("/api/notes/organize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content,
      progress,
      subjects: subjects.map((s) => ({ id: s.id, name: s.name, aliases: s.aliases ?? [] })),
      images,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "自動整理失敗");
  return { items: json.items as ItemDraft[], homework: (json.homework ?? []) as HomeworkCheck[] };
}

const NO_PHOTOS: PhotoState = { kept: [], removed: [], added: [] };
/** 一則回饋最多幾張照片（跟 createNoteAction／updateNoteAction 一致） */
const MAX_PHOTOS = 30;

/** 照片先傳到 n/<行程>/…（看得到行程的人才看得到）；回傳成功的路徑與失敗張數 */
async function uploadNotePhotos(eventId: string, files: File[]): Promise<{ paths: string[]; failed: number }> {
  const paths: string[] = [];
  let failed = 0;
  for (const f of files) {
    const path = `n/${eventId}/${crypto.randomUUID()}.jpg`;
    const err = await uploadFile(path, f);
    if (err) failed++;
    else paths.push(path);
  }
  return { paths, failed };
}

async function requestTranslate(
  content: string,
  subjects: PersonLite[],
): Promise<{ progress: string; feedback: string }> {
  const res = await fetch("/api/notes/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content,
      subjects: subjects.map((s) => ({ name: s.name, aliases: s.aliases ?? [] })),
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "翻譯失敗");
  return json;
}

export function NotesSection({
  eventId,
  canAdd,
  canSplitOthers = false,
  title = "",
}: {
  eventId: string;
  canAdd: boolean;
  /** 家長（擁有者／編輯者）可以把別人寫的回饋依小孩拆開（0037） */
  canSplitOthers?: boolean;
  /** 行程標題：用來判斷是不是上課（開會、吃飯就不顯示課程進度／學習回饋） */
  title?: string;
}) {
  const { me } = useAppData();
  const { data: notes = [], isLoading } = useEventNotes(eventId);
  const { data: ctx } = useNoteContext(
    eventId,
    notes.map((n) => n.id),
  );
  const subjects = ctx?.subjects ?? [];
  const teacher = ctx?.teacher ?? null;
  // 是上課才顯示「課程進度／學習回饋」：有老師，或有小孩當主角而且標題不像開會吃飯（Peggy 11/10）
  const isLesson = !!teacher || (subjects.length > 0 && !looksNonLesson(title));
  // 兩個以上小孩一起上課 → 回饋要依小孩拆開
  const multi = subjects.length >= 2;
  const qc = useQueryClient();
  const router = useRouter();
  const [content, setContent] = useState("");
  const [progress, setProgress] = useState("");
  const [pending, startTransition] = useTransition();
  const [splitting, setSplitting] = useState(false);
  const [translating, setTranslating] = useState(false);
  /** 翻譯前的原文（可還原） */
  const [original, setOriginal] = useState<{ content: string; progress: string } | null>(null);
  /** 正在確認的拆分：new＝新回饋；否則為既有回饋 id */
  const [review, setReview] = useState<{ target: "new" | string; draft: SplitDraft } | null>(
    null,
  );
  /** 學習項目＋交接清單的草稿：new＝新回饋（和拆分一起確認）；否則為既有回饋 id（補整理／修改） */
  const [itemsDraft, setItemsDraft] = useState<{ target: "new" | string; items: ItemDraft[] } | null>(
    null,
  );
  const [organizing, setOrganizing] = useState<"new" | string | null>(null);
  /** 新回饋附的照片（聯絡簿、作業；0045），存檔時才上傳 */
  const [photos, setPhotos] = useState<PhotoState>(NO_PHOTOS);
  /** 聯絡簿上的回家功課 vs 回饋有沒有提到（AI 讀照片） */
  const [homework, setHomework] = useState<HomeworkCheck[]>([]);
  const { data: itemsByNote } = useNoteItems(notes.map((n) => n.id));

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["notes", eventId] }),
      qc.invalidateQueries({ queryKey: ["note-context", eventId] }),
      qc.invalidateQueries({ queryKey: ["events"] }),
      qc.invalidateQueries({ queryKey: ["learning"] }),
      qc.invalidateQueries({ queryKey: ["note-items"] }),
    ]);
    router.refresh();
  };

  const saveNew = (parts?: NotePartDraft[], learn?: AliasLearn[]) => {
    if (photos.added.length > MAX_PHOTOS) return void toast.error(`照片最多 ${MAX_PHOTOS} 張`);
    startTransition(async () => {
      // 照片先傳；失敗的略過並提醒
      const { paths, failed } = await uploadNotePhotos(eventId, photos.added);
      if (failed) toast.warning(`${failed} 張照片沒傳上去（格式不支援或網路問題），其他照常存`);
      const res = await createNoteAction({
        eventId,
        content: content.trim(),
        progressLabel: progress.trim() || null,
        parts,
        learnAliases: learn,
        items: itemsDraft?.target === "new" ? cleanItems(itemsDraft.items) : undefined,
        photos: paths.length ? paths : undefined,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setContent("");
      setProgress("");
      setOriginal(null);
      setReview(null);
      setItemsDraft(null);
      setPhotos(NO_PHOTOS);
      setHomework([]);
      if (res.data.partsWarning) toast.warning(res.data.partsWarning);
      else toast.success(parts?.length ? "已新增回饋，並依小孩拆開" : "已新增回饋");
      await refresh();
    });
  };

  const split = async (target: "new" | string, text: string) => {
    setSplitting(true);
    try {
      const draft = await requestSplit(text, subjects);
      setReview({ target, draft });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "自動拆分失敗");
      // 新回饋拆分失敗：仍讓使用者可以整篇存
      if (target === "new") setReview({ target, draft: { shared: text, children: [] } });
    } finally {
      setSplitting(false);
    }
  };

  // 英文課堂日誌 → 中文：共同內容進「課程進度」、每位學生的評語進回饋
  const translate = async () => {
    setTranslating(true);
    try {
      const out = await requestTranslate(content.trim(), subjects);
      setOriginal({ content, progress });
      const toProgress = !progress.trim() && out.progress;
      if (toProgress) setProgress(out.progress);
      setContent(
        [toProgress ? "" : out.progress, out.feedback].filter(Boolean).join("\n\n") || content,
      );
      toast.success("已翻成中文，看過再送出");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "翻譯失敗");
    } finally {
      setTranslating(false);
    }
  };

  const undoTranslate = () => {
    if (!original) return;
    setContent(original.content);
    setProgress(original.progress);
    setOriginal(null);
  };

  /** 整理出學習項目＋交接清單；失敗回 null（照樣可以存回饋） */
  const organize = async (text: string, prog: string, files: File[] = []): Promise<ItemDraft[] | null> => {
    try {
      const out = await requestOrganize(text, prog, subjects, files);
      setHomework(out.homework);
      return out.items;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "自動整理失敗");
      return null;
    }
  };

  // 上課的回饋：同時拆小孩（多個小孩時）和整理學習／交接，一起確認後才存
  const submit = async () => {
    const text = content.trim();
    if (!text) return;
    if (!isLesson) {
      saveNew();
      return;
    }
    setOrganizing("new");
    const [items] = await Promise.all([
      organize(text, progress.trim(), photos.added),
      multi ? split("new", text) : Promise.resolve(),
    ]);
    setOrganizing(null);
    if (items?.length) setItemsDraft({ target: "new", items });
    // 一個小孩、也沒整理出東西 → 直接存
    else if (!multi) saveNew();
  };

  /** 既有回饋：補整理（作者） */
  const organizeExisting = async (noteId: string, text: string, prog: string | null) => {
    setOrganizing(noteId);
    const items = await organize(text, prog ?? "");
    setOrganizing(null);
    if (!items) return;
    setItemsDraft({ target: noteId, items });
    if (items.length === 0) toast.info("沒有整理出學習或交接項目，可以自己加");
  };

  const saveExistingItems = (noteId: string, items: ItemDraft[]) => {
    startTransition(async () => {
      const res = await saveNoteItemsAction({ noteId, items: cleanItems(items) });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setItemsDraft(null);
      toast.success("已存學習項目與交接清單");
      await refresh();
    });
  };

  const confirmReview = (parts: NotePartDraft[], learn: AliasLearn[]) => {
    if (!review) return;
    if (review.target === "new") {
      saveNew(parts, learn);
      return;
    }
    const noteId = review.target;
    startTransition(async () => {
      const res = await saveNotePartsAction({ noteId, parts, learnAliases: learn });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setReview(null);
      toast.success("已依小孩拆開");
      await refresh();
    });
  };

  const remove = (id: string) => {
    startTransition(async () => {
      const res = await deleteNoteAction(id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      await refresh();
    });
  };

  const nameOf = (id: string | null) => subjects.find((s) => s.id === id)?.name ?? "（已刪除的人物）";
  /** 正在修改的回饋 id */
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5 text-sm font-semibold">
        <MessageSquare className="size-4" />
        {isLesson ? "回饋與筆記" : "筆記"}
        {notes.length > 0 && (
          <span className="text-muted-foreground">（{notes.length}）</span>
        )}
        {isLesson && (
        <Link
          href="/learning"
          className="ml-auto inline-flex items-center text-xs font-normal text-primary hover:underline"
        >
          學習回饋總整理
          <ChevronRight className="size-3.5" />
        </Link>
        )}
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">載入中…</p>
      ) : notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">尚無回饋。</p>
      ) : (
        <ul className="space-y-2">
          {notes.map((n) => {
            const parts = ctx?.partsByNote.get(n.id) ?? [];
            const mine = n.author_id === me.id;
            return (
              <li key={n.id} className="rounded-lg border bg-card p-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                  {/* 署名：那堂課的老師；輸入的帳號不同時標「代填」 */}
                  {teacher ? (
                    <>
                      <span className="font-medium text-foreground">{teacherLabel(teacher)}</span>
                      {n.authorName !== teacher.name && <span>· {n.authorName} 代填</span>}
                    </>
                  ) : (
                    <span className="font-medium text-foreground">{n.authorName}</span>
                  )}
                  <span>{D.full(n.created_at)}</span>
                  {mine && editing !== n.id && (
                    <span className="ml-auto flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setReview(null);
                          setItemsDraft(null);
                          setEditing(n.id);
                        }}
                        className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-muted-foreground hover:bg-accent hover:text-foreground"
                        disabled={pending}
                      >
                        <Pencil className="size-3.5" />
                        修改
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (confirm("確定刪除這則回饋？照片、學習與交接項目會一起刪掉。")) remove(n.id);
                        }}
                        className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive"
                        aria-label="刪除回饋"
                        disabled={pending}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </span>
                  )}
                </div>

                {editing === n.id ? (
                  <NoteEditor
                    note={n}
                    eventId={eventId}
                    isLesson={isLesson}
                    parts={parts}
                    nameOf={nameOf}
                    hasItems={(itemsByNote?.get(n.id)?.length ?? 0) > 0}
                    onCancel={() => setEditing(null)}
                    onSaved={async () => {
                      setEditing(null);
                      await refresh();
                    }}
                  />
                ) : (
                <>

                {n.progress_label && <ProgressBlock text={n.progress_label} />}
                {n.photos.length > 0 && (
                  <div className="mt-1.5">
                    <PhotoGrid paths={n.photos} />
                  </div>
                )}

                {review?.target === n.id ? (
                  <SplitReview
                    subjects={subjects}
                    draft={review.draft}
                    pending={pending}
                    onConfirm={confirmReview}
                    onCancel={() => setReview(null)}
                  />
                ) : parts.length > 0 ? (
                  <SplitView parts={parts} nameOf={nameOf} />
                ) : (
                  <>
                    <p className="mt-1.5 whitespace-pre-wrap text-sm">{n.content}</p>
                    {multi && (mine || canSplitOthers) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="mt-2"
                        disabled={splitting || pending}
                        onClick={() => void split(n.id, n.content)}
                      >
                        {splitting ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Scissors className="size-4" />
                        )}
                        依小孩拆開（{subjects.map((s) => s.name).join("、")}）
                      </Button>
                    )}
                  </>
                )}

                {itemsDraft?.target === n.id ? (
                  <div className="mt-2 space-y-2 rounded-md border bg-muted/30 p-2">
                    <ItemsEditor
                      items={itemsDraft.items}
                      onChange={(items) => setItemsDraft({ target: n.id, items })}
                      subjects={subjects}
                    />
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="ghost" size="sm" onClick={() => setItemsDraft(null)} disabled={pending}>
                        取消
                      </Button>
                      <Button type="button" size="sm" onClick={() => saveExistingItems(n.id, itemsDraft.items)} disabled={pending}>
                        {pending && <Loader2 className="size-4 animate-spin" />}
                        儲存
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    {(itemsByNote?.get(n.id)?.length ?? 0) > 0 && (
                      <ItemsView items={itemsByNote!.get(n.id)!} subjects={subjects} canAck={canSplitOthers} />
                    )}
                    {mine && isLesson && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="mt-1 h-8 px-2 text-xs text-muted-foreground"
                        disabled={organizing !== null || pending}
                        onClick={() => {
                          const cur = itemsByNote?.get(n.id) ?? [];
                          if (cur.length) setItemsDraft({ target: n.id, items: toDrafts(cur) });
                          else void organizeExisting(n.id, n.content, n.progress_label);
                        }}
                      >
                        {organizing === n.id ? <Loader2 className="size-3.5 animate-spin" /> : <ListChecks className="size-3.5" />}
                        {(itemsByNote?.get(n.id)?.length ?? 0) > 0 ? "修改學習／交接項目" : "整理學習與交接項目"}
                      </Button>
                    )}
                  </>
                )}
                </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* 交辦事項（0047）：被交辦的人寫回饋前，先看到今天要回報、還沒排的交辦 */}
      {canAdd && isLesson && <MyTasks userId={me.id} mode="today" />}

      {canAdd &&
        (review?.target === "new" ? (
          <div className="rounded-lg border bg-muted/30 p-3">
            <SplitReview
              subjects={subjects}
              draft={review.draft}
              pending={pending}
              onConfirm={confirmReview}
              onSaveWhole={() => saveNew()}
              onCancel={() => {
                setReview(null);
                setItemsDraft(null);
              }}
              extra={
                itemsDraft?.target === "new" && (
                  <div className="space-y-3">
                    <HomeworkBox homework={homework} />
                    <ItemsEditor
                      items={itemsDraft.items}
                      onChange={(items) => setItemsDraft({ target: "new", items })}
                      subjects={subjects}
                    />
                  </div>
                )
              }
            />
          </div>
        ) : itemsDraft?.target === "new" ? (
          <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
            <p className="text-sm font-medium">確認整理好的內容，送出後家長會收到通知</p>
            <HomeworkBox homework={homework} />
            <ItemsEditor
              items={itemsDraft.items}
              onChange={(items) => setItemsDraft({ target: "new", items })}
              subjects={subjects}
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setItemsDraft(null)} disabled={pending}>
                返回修改
              </Button>
              <Button type="button" size="sm" onClick={() => saveNew()} disabled={pending}>
                {pending && <Loader2 className="size-4 animate-spin" />}
                確認送出
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
            {isLesson && (
              <Textarea
                value={progress}
                onChange={(e) => setProgress(e.target.value)}
                placeholder="課程進度（選填）：當天教學進度與章節，例：公里和公尺的單位換算"
                rows={progress.includes("\n") ? 4 : 2}
              />
            )}
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={
                isLesson
                  ? "學習回饋：學生當堂表現與理解度（例：單位換算熟練，進位偶爾漏掉）"
                  : "筆記：例：要帶的東西、談了什麼"
              }
              rows={content.includes("\n") ? 6 : 2}
            />
            {isLesson && (
              <details className="rounded-md border bg-background px-2 py-1.5" open={photos.added.length > 0}>
                <summary className="cursor-pointer text-sm text-muted-foreground">
                  📷 附照片（聯絡簿、作業，最多 {MAX_PHOTOS} 張）{photos.added.length > 0 && `：${photos.added.length} 張`}
                </summary>
                <div className="mt-2 space-y-1">
                  <PhotoField state={photos} onChange={setPhotos} />
                  <p className="text-xs text-muted-foreground">
                    拍聯絡簿：系統會讀出「回家功課」，對照回饋有沒有提到，並提醒家長簽名。照片家長看得到。
                  </p>
                </div>
              </details>
            )}
            {original ? (
              <button
                type="button"
                onClick={undoTranslate}
                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
              >
                <Undo2 className="size-3.5" />
                還原英文原文
              </button>
            ) : (
              looksEnglish(content) && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  看起來是英文
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void translate()}
                    disabled={translating || pending || splitting}
                  >
                    {translating ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Languages className="size-4" />
                    )}
                    {translating ? "翻譯中…" : "翻成中文"}
                  </Button>
                </div>
              )
            )}
            {isLesson && (
              <p className="text-xs text-muted-foreground">
                {multi && `這堂課有 ${subjects.map((s) => s.name).join("、")}，送出後會自動依小孩拆開；`}
                可以直接貼上原本要傳 LINE 的那段，系統會整理出學習項目和「交接給家長」（明天要帶的、聯絡簿要簽…），確認後才存。
              </p>
            )}
            <div className="flex justify-end">
              <Button
                onClick={() => void submit()}
                disabled={pending || splitting || translating || organizing !== null || !content.trim()}
                className="shrink-0"
              >
                {(splitting || organizing === "new") && <Loader2 className="size-4 animate-spin" />}
                {splitting || organizing === "new" ? "整理中…" : isLesson ? "送出回饋" : "儲存筆記"}
              </Button>
            </div>
          </div>
        ))}
    </div>
  );
}

/**
 * 修改自己寫的回饋（家庭老師 12/16）：課程進度、內容（拆過的就逐段改）、照片增刪。
 * 不重推播；學習／交接項目另外用「修改學習／交接項目」改。
 */
function NoteEditor({
  note,
  eventId,
  isLesson,
  parts,
  nameOf,
  hasItems,
  onCancel,
  onSaved,
}: {
  note: NoteView;
  eventId: string;
  isLesson: boolean;
  parts: NotePartView[];
  nameOf: (id: string | null) => string;
  hasItems: boolean;
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const [progress, setProgress] = useState(note.progress_label ?? "");
  const [content, setContent] = useState(note.content);
  const [segs, setSegs] = useState(() => parts.map((p) => ({ subjectId: p.subject_contact_id, content: p.content })));
  const [photos, setPhotos] = useState<PhotoState>(() => ({
    kept: note.photos.map((path) => ({ path, section: "lesson" as const })),
    removed: [],
    added: [],
  }));
  const [saving, setSaving] = useState(false);
  const split = parts.length > 0;
  const rowsOf = (t: string) => Math.min(12, Math.max(3, t.split("\n").length + 1));
  const photoCount = photos.kept.length - photos.removed.length + photos.added.length;

  async function save() {
    const kept = segs.map((s) => ({ ...s, content: s.content.trim() })).filter((s) => s.content);
    // 拆過的回饋：原文跟著各段重組，搜尋、推播摘要才一致
    const text = split
      ? kept.map((s) => (s.subjectId ? `${nameOf(s.subjectId)}：${s.content}` : s.content)).join("\n\n")
      : content.trim();
    if (!text) return void toast.error("回饋內容不能是空的；要整則拿掉請按刪除");
    if (photoCount > MAX_PHOTOS) return void toast.error(`照片最多 ${MAX_PHOTOS} 張`);
    setSaving(true);
    const { paths, failed } = await uploadNotePhotos(eventId, photos.added);
    const res = await updateNoteAction({
      noteId: note.id,
      content: text,
      progressLabel: progress.trim() || null,
      parts: split ? kept : undefined,
      photos: [...photos.kept.map((p) => p.path).filter((p) => !photos.removed.includes(p)), ...paths],
    });
    if (!res.ok) {
      setSaving(false);
      // 存不進去 → 剛傳的照片清掉，不留沒人用的檔案
      if (paths.length) await removeFiles(paths);
      return void toast.error(res.error);
    }
    if (photos.removed.length) await removeFiles(photos.removed);
    if (failed) toast.warning(`${failed} 張照片沒傳上去（格式不支援或網路問題），其他照常存`);
    else toast.success(hasItems ? "已修改；學習／交接項目沒有跟著改，需要的話按下面「修改學習／交接項目」" : "已修改");
    setSaving(false);
    await onSaved();
  }

  return (
    <div className="mt-2 space-y-2">
      {isLesson && (
        <Textarea
          value={progress}
          onChange={(e) => setProgress(e.target.value)}
          placeholder="課程進度（選填）"
          rows={progress.includes("\n") ? 4 : 2}
        />
      )}
      {split ? (
        segs.map((s, i) => (
          <div key={i} className="space-y-1 rounded-md border-l-4 border-primary/60 pl-2">
            <span className="text-xs text-muted-foreground">{s.subjectId ? nameOf(s.subjectId) : "共同內容"}</span>
            <Textarea
              value={s.content}
              onChange={(e) => setSegs((arr) => arr.map((x, j) => (j === i ? { ...x, content: e.target.value } : x)))}
              rows={rowsOf(s.content)}
            />
          </div>
        ))
      ) : (
        <Textarea value={content} onChange={(e) => setContent(e.target.value)} rows={rowsOf(content)} />
      )}
      <div className="rounded-md border bg-background px-2 py-1.5">
        <p className="mb-1.5 text-sm text-muted-foreground">
          📷 照片 {photoCount} 張（最多 {MAX_PHOTOS} 張；點 × 拿掉，存檔才生效）
        </p>
        <PhotoField state={photos} onChange={setPhotos} />
      </div>
      <p className="text-xs text-muted-foreground">要補充就直接接在後面寫。修改不會再通知家長一次。</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          取消
        </Button>
        <Button type="button" size="sm" onClick={() => void save()} disabled={saving}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          儲存修改
        </Button>
      </div>
    </div>
  );
}

/** 課程進度（當天教學進度與章節） */
export function ProgressBlock({ text }: { text: string }) {
  return (
    <div className="mt-1.5 rounded-md bg-muted/50 px-2.5 py-1.5 text-sm">
      <span className="text-xs font-medium text-muted-foreground">課程進度</span>
      <p className="whitespace-pre-wrap">{text}</p>
    </div>
  );
}

/** 已拆分的回饋：共同內容（淡色）＋每個小孩一段 */
function SplitView({
  parts,
  nameOf,
}: {
  parts: NotePartView[];
  nameOf: (id: string | null) => string;
}) {
  return (
    <div className="mt-1.5 space-y-2">
      {parts.map((p) =>
        p.subject_contact_id ? (
          <div key={p.id} className="rounded-md border-l-4 border-primary/60 bg-muted/30 px-2.5 py-1.5">
            <Badge variant="secondary" className="mb-1">
              {nameOf(p.subject_contact_id)}
            </Badge>
            <p className="whitespace-pre-wrap text-sm">{p.content}</p>
          </div>
        ) : (
          <p key={p.id} className="whitespace-pre-wrap text-sm text-muted-foreground">
            {p.content}
          </p>
        ),
      )}
    </div>
  );
}

/** 拆分確認：每段可改內容、改對應的小孩；確認後才存 */
function SplitReview({
  subjects,
  draft,
  pending,
  onConfirm,
  onSaveWhole,
  onCancel,
  extra,
}: {
  subjects: PersonLite[];
  draft: SplitDraft;
  pending: boolean;
  onConfirm: (parts: NotePartDraft[], learn: AliasLearn[]) => void;
  onSaveWhole?: () => void;
  onCancel: () => void;
  /** 一起確認的其他內容（學習項目＋交接清單） */
  extra?: ReactNode;
}) {
  const [shared, setShared] = useState(draft.shared);
  // 只剩一段沒對應、也只剩一個小孩沒被選 → 用刪去法帶入（如 Rick＝哥哥 已知，Iris 就是妹妹）
  const [children, setChildren] = useState(() => {
    const unassigned = draft.children.filter((c) => !c.subjectId);
    const unused = subjects.filter((s) => !draft.children.some((c) => c.subjectId === s.id));
    if (unassigned.length !== 1 || unused.length !== 1) return draft.children;
    return draft.children.map((c) => (c.subjectId ? c : { ...c, subjectId: unused[0].id }));
  });
  const missing = children.some((c) => !c.subjectId);
  const rowsOf = (t: string) => Math.min(10, Math.max(2, t.split("\n").length + 1));

  const confirm = () => {
    const parts: NotePartDraft[] = [
      ...(shared.trim() ? [{ subjectId: null, content: shared.trim() }] : []),
      ...children
        .filter((c) => c.content.trim())
        .map((c) => ({ subjectId: c.subjectId, content: c.content.trim() })),
    ];
    // 原文稱呼（如 Rick）不是本名也不是已知別名 → 記成別名，下次自動認得
    const learn: AliasLearn[] = children.flatMap((c) => {
      const s = subjects.find((x) => x.id === c.subjectId);
      const alias = c.nameInText.trim();
      if (!s || !alias || alias.length > 20 || alias === s.name) return [];
      if ((s.aliases ?? []).some((a) => a.toLowerCase() === alias.toLowerCase())) return [];
      return [{ contactId: s.id, alias }];
    });
    onConfirm(parts, learn);
  };

  return (
    <div className="mt-2 space-y-3">
      <p className="text-sm font-medium">確認依小孩拆開的內容</p>
      {children.length === 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          沒有拆出各小孩的段落，可直接整篇存。
        </p>
      )}
      <div className="space-y-1">
        <span className="text-xs text-muted-foreground">共同內容（每個小孩都看得到）</span>
        <Textarea value={shared} onChange={(e) => setShared(e.target.value)} rows={rowsOf(shared)} />
      </div>
      {children.map((c, i) => (
        <div key={i} className="space-y-1 rounded-md border-l-4 border-primary/60 pl-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            這段是
            <select
              value={c.subjectId ?? ""}
              onChange={(e) =>
                setChildren((arr) =>
                  arr.map((x, j) => (j === i ? { ...x, subjectId: e.target.value || null } : x)),
                )
              }
              className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
            >
              <option value="">（請選擇）</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            {c.nameInText && <span>原文寫「{c.nameInText}」</span>}
          </div>
          <Textarea
            value={c.content}
            onChange={(e) =>
              setChildren((arr) => arr.map((x, j) => (j === i ? { ...x, content: e.target.value } : x)))
            }
            rows={rowsOf(c.content)}
          />
        </div>
      ))}
      {missing && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          有段落還沒選是哪個小孩；選好後系統會記住（例如 Rick＝哥哥），下次自動對應。
        </p>
      )}
      {extra && <div className="border-t pt-3">{extra}</div>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
          取消
        </Button>
        {onSaveWhole && (
          <Button type="button" variant="outline" size="sm" onClick={onSaveWhole} disabled={pending}>
            不拆，整篇存
          </Button>
        )}
        {children.length > 0 && (
          <Button type="button" size="sm" onClick={confirm} disabled={pending || missing}>
            {pending && <Loader2 className="size-4 animate-spin" />}
            確認儲存
          </Button>
        )}
      </div>
    </div>
  );
}

/** 存檔前去掉空白的項目 */
function cleanItems(items: ItemDraft[]): ItemDraft[] {
  return items
    .map((i) => ({ ...i, subject: i.subject.trim(), content: i.content.trim() }))
    .filter((i) => i.content);
}

/** 聯絡簿上的回家功課 vs 回饋有沒有提到（AI 讀照片）；沒提到的已加成「請關心」 */
function HomeworkBox({ homework }: { homework: HomeworkCheck[] }) {
  if (!homework.length) return null;
  const missing = homework.filter((h) => !h.mentioned).length;
  return (
    <div className="rounded-md border bg-background p-2">
      <p className="mb-1 text-sm font-semibold">📒 聯絡簿的回家功課</p>
      <ul className="space-y-0.5 text-sm">
        {homework.map((h, i) => (
          <li key={i} className={h.mentioned ? "" : "font-medium text-destructive"}>
            {h.mentioned ? "✓" : "✗"} {h.task}
            {!h.mentioned && <span className="ml-1 text-xs">回饋沒提到</span>}
          </li>
        ))}
      </ul>
      {missing > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          沒提到的已加進下面「請關心」；如果其實做完了，刪掉那筆或在回饋補一句再送出。
        </p>
      )}
    </div>
  );
}
