import { z } from "zod";

/**
 * 老師回饋的「學習項目＋交接清單」：種類、AI 整理的輸入輸出與提示詞、週表與才藝文字（前後端共用）。
 * spec：docs/specs/老師回饋-交接清單與週整理.md
 */

export const ITEM_KINDS = ["learn", "talent", "sign", "bring", "care", "done"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const HANDOFF_KINDS = ["bring", "sign", "care", "done"] as const satisfies readonly ItemKind[];
export type HandoffKind = (typeof HANDOFF_KINDS)[number];

export const KIND_META: Record<ItemKind, { label: string; short: string; emoji: string; ack: string }> = {
  learn: { label: "學習", short: "學習", emoji: "📘", ack: "" },
  talent: { label: "才藝練習", short: "才藝", emoji: "🎹", ack: "" },
  bring: { label: "明天出門前提醒", short: "明早提醒", emoji: "🎒", ack: "已提醒" },
  sign: { label: "聯絡簿要簽", short: "聯絡簿", emoji: "📒", ack: "已簽" },
  care: { label: "請家長關心／協助", short: "請關心", emoji: "💬", ack: "知道了" },
  done: { label: "已處理／已轉交（告知）", short: "已轉交", emoji: "✅", ack: "知道了" },
};

export const isHandoff = (k: ItemKind): k is HandoffKind =>
  (HANDOFF_KINDS as readonly string[]).includes(k);

/** 整理確認畫面的一筆草稿（studentId 為 null＝每個小孩都有） */
export interface ItemDraft {
  kind: ItemKind;
  studentId: string | null;
  subject: string;
  content: string;
  weekendCheck: boolean;
}

export const itemDraftSchema = z.object({
  kind: z.enum(ITEM_KINDS),
  studentId: z.uuid().nullable(),
  subject: z.string().trim().max(40),
  content: z.string().trim().min(1).max(500),
  weekendCheck: z.boolean(),
});

export const organizeBodySchema = z.object({
  content: z.string().trim().min(1).max(4000),
  progress: z.string().trim().max(1000).default(""),
  subjects: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string().max(60),
        aliases: z.array(z.string().max(40)).max(10).default([]),
      }),
    )
    .max(6),
  /** 老師附的照片（聯絡簿、作業），給 AI 讀聯絡簿的回家功課；base64 JPEG */
  images: z
    .array(z.object({ data: z.string().max(2_000_000), media_type: z.literal("image/jpeg") }))
    .max(4)
    .default([]),
});

/** 聯絡簿上的一項回家功課，回饋（文字或作業照片）有沒有提到 */
export interface HomeworkCheck {
  task: string;
  mentioned: boolean;
}

export const organizeOutputSchema = z.object({
  homework: z
    .array(
      z.object({
        task: z.string().describe("聯絡簿「回家功課」欄的一項，照抄，例：國 L10 形音成語單、數習 p.93、謄寫作文"),
        mentioned: z
          .boolean()
          .describe("老師的文字或作業照片有提到這項（做了、寫了、訂正了）才 true；完全沒提到就 false"),
      }),
    )
    .describe("有聯絡簿照片才填；沒有聯絡簿照片就空陣列"),
  items: z.array(
    z.object({
      kind: z
        .enum(ITEM_KINDS)
        .describe(
          "learn＝課業學習（作業、複習、練習卷）；talent＝才藝練習（鋼琴、圍棋、游泳…）；" +
            "sign＝聯絡簿要家長簽名；bring＝明天出門前要提醒帶的東西或要做的事；" +
            "care＝要家長關心、輔導、從旁協助的事；done＝老師已處理或已轉交、只是告知家長",
        ),
      studentId: z.string().describe("屬於哪個小孩：填候選小孩的 id；兩個都有或沒指明就填空字串"),
      subject: z
        .string()
        .describe("learn 填科目（國語、數學、英文、自然、社會、其他）；talent 填才藝名稱（鋼琴、圍棋）；交接項目填空字串"),
      content: z.string().describe("簡短一句，保留原文的關鍵字（課次、頁數、物品），例：L10 成語練習單、數習 p.93"),
      weekendCheck: z.boolean().describe("原文提到週末要檢查／週末一起做才填 true"),
    }),
  ),
});

export function organizeSystemPrompt(subjects: z.infer<typeof organizeBodySchema>["subjects"]): string {
  const list = subjects.length
    ? subjects
        .map(
          (s) =>
            `- id=${s.id}：${s.name}${s.aliases.length ? `（別名：${s.aliases.join("、")}）` : ""}`,
        )
        .join("\n")
    : "（這堂課沒有指定小孩）";
  return `你負責把家庭老師／家教寫給家長的一段回報，整理成「學習項目」和「交接給家長的清單」，讓家長一項一項看、一項一項勾。

這堂課的小孩（候選）：
${list}

規則：
1. 只整理原文有寫的，不推測、不補充、不給建議；沒提到就不要列。
2. 學習（learn）：每個科目、每件作業或複習各一筆，content 短而具體（「L10 成語練習單」「數習 p.93」「複習 u10」）。「完成作業訂正」這類沒科目的放 subject=其他。
3. 才藝（talent）：鋼琴、圍棋、游泳等練習，一個小孩一個才藝一筆；原文有寫練哪一首／哪一段／多久就放進 content，沒寫就填「練習」。
4. 交接（sign／bring／care／done）是家長要知道或要做的事：
   - bring：明天（或下次出門）要帶、要提醒的，一件物品或一件事一筆，例如「帶回實驗材料、磅秤」「英文書整袋帶回」。
   - sign：聯絡簿要簽名。
   - care：今天聊到、需要家長輔導或關心的事，例如「明天數學考試，提醒注意看題目」。
   - done：老師已經處理好、只是告知，例如「學生證兩張和 500 元已交給○○」。
5. studentId：原文明確指某個小孩（本名、別名、簡稱如「哥」＝哥哥）就填那個 id；兩個都有、或沒指明就填空字串。
   同一件事兩個小孩都做（例如兩個人都寫了成語單）→ 一筆、studentId 空字串，不要重複列。
6. 「已完成系統上反饋」「今天很棒」這種沒有具體內容的話不用列。
7. 可能附了照片：
   - 聯絡簿（有「回家功課」「家長簽名」欄）：把回家功課每一項列進 homework，並判斷老師的文字或作業照片有沒有提到它。
     有聯絡簿照片、而且家長簽名欄還空著 → 加一筆 sign「聯絡簿要簽名」（文字已經寫了就不要重複）。
     聯絡簿上的「特別叮嚀」「帶什麼」也照第 4 點列成 bring／care。
   - 作業、考卷照片：可以用來確認有做哪些（例如數習 p.93 寫完了），但不要逐題批改、不要評分。
   - 照片裡學生的名字、分數不用抄。`;
}

/** 台北日期 yyyy-MM-dd 加 n 天 */
export function addDaysStr(ds: string, n: number): string {
  const d = new Date(`${ds}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 這一筆的日期：明早提醒＝上課隔天，其他＝上課那天 */
export function itemDateFor(kind: ItemKind, lessonDate: string): string {
  return kind === "bring" ? addDaysStr(lessonDate, 1) : lessonDate;
}

/** 這週的週一（台北日期） */
export function weekStartOf(ds: string): string {
  const dow = new Date(`${ds}T00:00:00Z`).getUTCDay(); // 0＝日
  return addDaysStr(ds, dow === 0 ? -6 : 1 - dow);
}

/** 「明早提醒 2、聯絡簿 2、已轉交 1」 */
export function handoffSummary(kinds: ItemKind[]): string {
  return HANDOFF_KINDS.map((k) => {
    const n = kinds.filter((x) => x === k).length;
    return n ? `${KIND_META[k].short} ${n}` : "";
  })
    .filter(Boolean)
    .join("、");
}

/** 已存的一筆（畫面用） */
export interface NoteItemView {
  id: string;
  note_id: string;
  event_id: string;
  kind: ItemKind;
  student_contact_id: string | null;
  subject: string;
  content: string;
  item_date: string;
  weekend_check: boolean;
  position: number;
  acked_at: string | null;
  acked_by: string | null;
  /** 這堂課的主角（小孩）；student_contact_id 為 null 時代表這些小孩都有 */
  eventSubjects?: string[];
}

/** 這一筆是不是某個小孩的 */
export function itemForChild(it: NoteItemView, childId: string): boolean {
  if (it.student_contact_id) return it.student_contact_id === childId;
  return !it.eventSubjects || it.eventSubjects.includes(childId);
}

/** 科目排序：國數英自社在前，其他照筆畫，才藝最後 */
const SUBJECT_ORDER = ["國語", "數學", "英文", "自然", "社會", "其他"];
export function subjectRank(subject: string, kind: ItemKind): number {
  if (kind === "talent") return 100;
  const i = SUBJECT_ORDER.indexOf(subject);
  return i === -1 ? 50 : i;
}

/** 週表：某個小孩一週內，每個科目／才藝 × 每天做了什麼 */
export interface WeekRow {
  key: string;
  kind: "learn" | "talent";
  subject: string;
  /** yyyy-MM-dd → 那天的內容 */
  byDay: Map<string, string[]>;
}

export function buildWeekRows(items: NoteItemView[], childId: string): WeekRow[] {
  const rows = new Map<string, WeekRow>();
  for (const it of items) {
    if (it.kind !== "learn" && it.kind !== "talent") continue;
    if (!itemForChild(it, childId)) continue;
    const subject = it.subject.trim() || (it.kind === "talent" ? "才藝" : "其他");
    const key = `${it.kind}:${subject}`;
    const row = rows.get(key) ?? { key, kind: it.kind, subject, byDay: new Map() };
    const arr = row.byDay.get(it.item_date) ?? [];
    if (!arr.includes(it.content)) arr.push(it.content);
    row.byDay.set(it.item_date, arr);
    rows.set(key, row);
  }
  return [...rows.values()].sort(
    (a, b) => subjectRank(a.subject, a.kind) - subjectRank(b.subject, b.kind) || a.subject.localeCompare(b.subject),
  );
}

/** 給才藝老師的一段話：「哥哥這週在家練鋼琴：12/8 練習／12/10 小步舞曲第 2 段」 */
export function talentMessage(childName: string, row: WeekRow): string {
  const days = [...row.byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
  const md = (ds: string) => `${Number(ds.slice(5, 7))}/${Number(ds.slice(8, 10))}`;
  const lines = days.map(([ds, arr]) => `${md(ds)} ${arr.join("；")}`);
  return [`老師好，${childName}這週在家練${row.subject}（共 ${days.length} 天）：`, ...lines].join("\n");
}
