/**
 * 語音新增的解析核心：輸出 schema、過去習慣摘要、系統提示詞。
 * 與 API route 分開，方便本機用腳本以真實資料驗證。
 * spec：docs/specs/語音新增-精準判斷與缺漏提醒.md
 */
import { z } from "zod";
import { formatInTimeZone } from "date-fns-tz";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { TIME_ZONE } from "@/lib/constants";
import { stripSubjectSuffix } from "@/lib/subject-title";

/** 可用 VOICE_MODEL 覆寫（例如想省成本改 claude-haiku-4-5） */
export const MODEL = process.env.VOICE_MODEL || "claude-opus-5";
/** 習慣參考：往回看幾天、最多列幾種行程 */
export const HABIT_DAYS = 120;
export const HABIT_MAX_TITLES = 60;

export const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const HABIT_FIELDS = [
  "time",
  "calendar",
  "subjects",
  "participants",
  "tags",
  "location",
  "driver",
] as const;

/** 單一行程的欄位 */
export const eventSchema = z.object({
  calendarId: z.string().nullable(),
  title: z.string().nullable(),
  allDay: z.boolean(),
  startWall: z.string().nullable(),
  endWall: z.string().nullable(),
  location: z.string().nullable(),
  isImportant: z.boolean(),
  subjectIds: z.array(z.string()),
  participantIds: z.array(z.string()),
  tagNames: z.array(z.string()),
  needsDriver: z.boolean(),
  /** 是否為上課（家教、才藝課、教練課）；談話、開會、面談等為 false → 不自動帶上課費 */
  isLesson: z.boolean(),
  recurrence: z.enum(["none", "daily", "weekly", "biweekly", "monthly", "dates"]),
  weekdays: z.array(z.number().int()),
  recurrenceUntil: z.string().nullable(),
  /** recurrence="dates" 時：開始日以外的其他日期（YYYY-MM-DD） */
  extraDates: z.array(z.string()),
  fromHabit: z.array(z.enum(HABIT_FIELDS)),
  assumptions: z.array(z.string()),
  questions: z.array(z.string()),
  unknownNames: z.array(z.string()),
  confidence: z.number(),
  note: z.string(),
});
export type EventOutput = z.infer<typeof eventSchema>;

/** 修改意圖：要改成什麼（沒講的欄位給 null＝不改） */
export const changesSchema = z.object({
  title: z.string().nullable(),
  /** 改到哪一天 YYYY-MM-DD */
  date: z.string().nullable(),
  /** 新的開始／結束時刻 HH:mm */
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  /** 相對調整：延後一小時＝60、提早半小時＝-30 */
  shiftMinutes: z.number().int().nullable(),
  location: z.string().nullable(),
});
export type ChangesOutput = z.infer<typeof changesSchema>;

/**
 * 模型輸出（結構化輸出保證符合）：一句話可含多個行程；
 * search／modify／delete 時 events 為空，改用 query＋日期範圍找既有行程。
 */
export const outputSchema = z.object({
  intent: z.enum(["create", "search", "modify", "delete", "free"]),
  /** 找既有行程的關鍵字（不含日期、星期、時間等字眼） */
  query: z.string().nullable(),
  /** 找既有行程的日期範圍 YYYY-MM-DD（沒講給 null） */
  rangeStart: z.string().nullable(),
  rangeEnd: z.string().nullable(),
  /**
   * 要找的那筆「原本」幾點（HH:mm）；沒講給空字串。關鍵字對不到時靠它從當天挑。
   * 刻意不用 nullable：結構化輸出限制最多 16 個可為 null／聯集的欄位，超過整個請求會被拒（11/12 語音全壞）
   */
  targetTime: z.string(),
  /** 問空檔（free）：星期幾 0＝日…6＝六，沒講給 -1（同樣不用 nullable，理由見 targetTime） */
  freeWeekday: z.number().int(),
  /** 問空檔（free）：時段結束 HH:mm，沒講給空字串；開始放 targetTime */
  freeEndTime: z.string(),
  /** 修改／刪除重複行程：one＝只這一次；series＝這次與之後全部 */
  scope: z.enum(["one", "series"]),
  changes: changesSchema.nullable(),
  events: z.array(eventSchema),
});
export type Output = z.infer<typeof outputSchema>;

type Supa = SupabaseClient<Database>;
export type ContactRow = {
  id: string;
  name: string;
  role_label: string | null;
  is_family: boolean;
  is_self?: boolean;
  /** 別名（哥哥、Rick…）；人物改名後語音講舊稱呼也對得到 */
  aliases?: string[] | null;
};

/** 出現最多次的值 */
function mode<T>(values: T[]): T | null {
  const counts = new Map<T, number>();
  let best: T | null = null;
  let bestN = 0;
  for (const v of values) {
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (n > bestN) {
      best = v;
      bestN = n;
    }
  }
  return best;
}

const WEEKDAY_ZH = ["", "一", "二", "三", "四", "五", "六", "日"];

/**
 * 近期同名行程的習慣摘要（一行一種），讓模型能補上沒講的人物、時間、地點等。
 * 例：「- 桌球（8 次，最近 10/01）：常在 週二/週四 18:15，60 分；分類=…；主角=哥哥；相關人物=郭老師；標籤=運動；地點=XX球館；通常要司機」
 */
export async function buildHabits(
  supabase: Supa,
  /** 可傳 Promise：讓查行程與查人物同時進行，語音少等一輪資料庫 */
  contactByIdInput: Map<string, ContactRow> | Promise<Map<string, ContactRow>>,
): Promise<string> {
  const since = new Date(Date.now() - HABIT_DAYS * 86400000).toISOString();
  const [{ data: events }, contactById] = await Promise.all([
    supabase
      .from("events")
      .select("*")
      .gte("starts_at", since)
      .order("starts_at", { ascending: false })
      .limit(600),
    contactByIdInput,
  ]);
  const evs = events ?? [];
  if (evs.length === 0) return "（尚無過去紀錄）";
  const ids = evs.map((e) => e.id);

  const [ecRes, etRes] = await Promise.all([
    supabase.from("event_contacts").select("event_id, contact_id, role").in("event_id", ids),
    supabase.from("event_tags").select("event_id, tag_id").in("event_id", ids),
  ]);
  const tagIds = [...new Set((etRes.data ?? []).map((r) => r.tag_id))];
  const { data: tags } = tagIds.length
    ? await supabase.from("tags").select("id, name").in("id", tagIds)
    : { data: [] as { id: string; name: string }[] };
  const tagName = new Map((tags ?? []).map((t) => [t.id, t.name]));

  const subjectsOf = new Map<string, string[]>();
  const participantsOf = new Map<string, string[]>();
  for (const r of ecRes.data ?? []) {
    const name = contactById.get(r.contact_id)?.name;
    if (!name) continue;
    const map = r.role === "subject" ? subjectsOf : participantsOf;
    map.set(r.event_id, [...(map.get(r.event_id) ?? []), name]);
  }
  const tagsOf = new Map<string, string[]>();
  for (const r of etRes.data ?? []) {
    const n = tagName.get(r.tag_id);
    if (n) tagsOf.set(r.event_id, [...(tagsOf.get(r.event_id) ?? []), n]);
  }

  // 依標題分組（去掉主角名後綴）
  const groups = new Map<string, typeof evs>();
  for (const e of evs) {
    const key = stripSubjectSuffix(e.title.trim(), subjectsOf.get(e.id) ?? []);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }

  const lines = [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, HABIT_MAX_TITLES)
    .map(([title, list]) => {
      const timed = list.filter((e) => !e.all_day);
      const parts: string[] = [];
      if (timed.length) {
        const days = [
          ...new Set(
            timed.map((e) => Number(formatInTimeZone(e.starts_at, TIME_ZONE, "i"))),
          ),
        ]
          .sort()
          .map((d) => `週${WEEKDAY_ZH[d]}`)
          .slice(0, 4)
          .join("/");
        const time = mode(timed.map((e) => formatInTimeZone(e.starts_at, TIME_ZONE, "HH:mm")));
        const dur = mode(
          timed.map((e) => Math.round((+new Date(e.ends_at) - +new Date(e.starts_at)) / 60000)),
        );
        parts.push(`常在 ${days} ${time}，${dur} 分`);
      } else {
        parts.push("整日");
      }
      parts.push(`分類=${mode(list.map((e) => e.calendar_id))}`);
      const subj = mode(list.map((e) => (subjectsOf.get(e.id) ?? []).sort().join("、")));
      if (subj) parts.push(`主角=${subj}`);
      const part = mode(list.map((e) => (participantsOf.get(e.id) ?? []).sort().join("、")));
      if (part) parts.push(`相關人物=${part}`);
      const tg = mode(list.map((e) => (tagsOf.get(e.id) ?? []).sort().join("、")));
      if (tg) parts.push(`標籤=${tg}`);
      const loc = mode(list.map((e) => e.location?.trim() || ""));
      if (loc) parts.push(`地點=${loc}`);
      const driverCount = list.filter((e) => e.needs_driver).length;
      if (driverCount * 2 >= list.length) parts.push("通常要司機");
      const last = formatInTimeZone(list[0].starts_at, TIME_ZONE, "M/d");
      return `- ${title}（${list.length} 次，最近 ${last}）：${parts.join("；")}`;
    });
  return lines.join("\n");
}

export function buildSystemPrompt(args: {
  calendars: { id: string; name: string }[];
  contacts: ContactRow[];
  tagNames: string[];
  habits: string;
  /** 使用者在「設定 → 使用習慣」自己寫的（一行一條），比過去習慣優先 */
  userHabits?: string;
  /** 說話的人對應到的家人（非本人時，如豪哥登入）：「我」與沒講是誰的＝他的行程 */
  speaker?: ContactRow | null;
}) {
  const calList = args.calendars.map((c) => `- id="${c.id}" 名稱="${c.name}"`).join("\n");
  const family = args.contacts.filter((c) => c.is_family);
  const others = args.contacts.filter((c) => !c.is_family);
  const sp = args.speaker;
  // 說話的人不是行事曆主人（豪哥登入）：「本人」改指他，而不是留空＝老闆（Peggy 11/10 回饋）
  const speakerRule = sp
    ? `
**這次說話的人是「${sp.name}」（id="${sp.id}"），不是行事曆主人。**句子裡的「我」、或沒講是誰的行程，都是 ${sp.name} 的：subjectIds 放 "${sp.id}"；「我和哥哥」→ 兩人都放。`
    : "";
  const selfRule = sp
    ? `沒講是誰的＝說話的人（${sp.name}），subjectIds=["${sp.id}"]。`
    : "本人（使用者自己）的行程留空陣列。";
  const fmt = (c: ContactRow) =>
    `- id="${c.id}" 名字="${c.name}"${c.role_label ? ` 稱謂="${c.role_label}"` : ""}${
      c.aliases?.length ? ` 別名="${c.aliases.join("、")}"` : ""
    }`;
  return `你是家庭行事曆的語音助理。使用者（家長／主管）說一句話，你先判斷「意圖」，再盡可能完整地解析成行程欄位。
使用者通常只講「什麼時候做什麼」，人物、標籤、地點常常不講——請善用下面的人物清單與過去習慣補齊，並清楚標出哪些是推測的。

「現在時間」會附在使用者訊息開頭。

## 意圖
- "create"：想新增／安排行程。
- "search"：想找已存在的行程（幫我搜尋…、找一下…、查…、有沒有…、上次那個…）。
- "delete"：想刪除／取消既有行程（刪掉…、取消…、不用去了、那個會議不開了）。
- "modify"：想修改既有行程（改到…、延後…、提早…、換地點…、改成…）。
- "free"：問什麼時候有空（哪天有空、有沒有空檔、空不空、可不可以排）。例：「12月6號到1月17號每個星期天下午三點哪天有空」。
判斷原則：只有明確出現搜尋、刪除／取消、修改／改到、有空／空檔 等字眼才判成 search／delete／modify／free，否則 create。
「哪天有安排滑雪」「什麼時候有數學課」這種問某件事排在哪天的，是 search（query＝滑雪），不是 free。

free 時：freeWeekday＝星期幾（0＝日、1＝一…6＝六；沒講給 -1）；targetTime＝時段開始（HH:mm），freeEndTime＝時段結束（沒講給 ""）；rangeStart／rangeEnd＝從哪天查到哪天（沒講給 null）；query、changes 給 null，events 給空陣列。
不是 free 時：freeEndTime 給 ""；freeWeekday 除了下面 search／delete／modify 的「星期」以外給 -1。

search／delete／modify 共用的欄位（events 給空陣列）：
- query：找行程的關鍵字，只留「事情」與「人名」（如「線上會議」「總經理」「數學」），**去掉**日期、月份、星期、時間、「每週」「行程」「幫我」等字眼；多個關鍵字用空白分開。
- rangeStart／rangeEnd：有講日期或月份就填範圍（查日期對照表）。「11月」→ 11/01～11/30；「下週三」→ 那天到那天；「11月1號開始的每週二」→ rangeStart=11/01、rangeEnd 給 null。沒講給 null。
- targetTime：使用者講到「原本那筆」的時刻就填（HH:mm，24 小時制）：「今天早上7:30游泳取消」→ "07:30"；「明天的會議改到三點」→ ""（三點是新時間，放 changes）。沒講給空字串 ""。
- query 寧可少不要多：只放使用者講的事情詞，**不要**自己從過去習慣猜人名或老師名加進去（標題常是簡稱，多一個詞就對不到）。
- freeWeekday（search／delete／modify 也用）：使用者限定「星期幾」的那幾筆就填（「每週五的桌球改十點」→ 5、「禮拜六的游泳取消」→ 6；0＝日…6＝六），只處理那個星期的；沒講星期給 -1。
- scope：說「全部、每週的、以後都、整個、之後都」→ "series"；否則（只講某一天、這次）→ "one"。search 時給 "one"。
- changes：只有 modify 要填，沒講要改的欄位給 null；date＝改到哪一天、startTime／endTime＝新的時刻（HH:mm）；只說「延後一小時」「提早半小時」這類相對調整 → shiftMinutes（60、-30），startTime 給 null。其他意圖給 null。
create 時：query、rangeStart、rangeEnd、changes 給 null，targetTime 給 ""，scope 給 "one"，freeWeekday 給 -1，freeEndTime 給 ""。

## 一句話多個行程
一句話可能講了好幾件事（例：「明天早上10點開會，下午3點去美甲」）。每一件各輸出一筆到 events，依時間先後排序，最多 5 筆。
系統會讓使用者逐筆確認，所以**不要**在 questions 問「要不要一起建立」。
例外：**同一件事、同一時間、只是日期不規則**（例：「小游 10/13、10/16、10/20、10/27、10/30 下午兩點」）→ 只輸出**一筆**：
recurrence="dates"、startWall/endWall 用最早那天、extraDates 列出其餘日期（YYYY-MM-DD，依序）。各天時間不同就拆成多筆。

## 新增時的欄位規則
分類（calendarId，從清單挑最合適的；沒把握時參考過去習慣）：
${calList}

家人（可當「主角」＝誰的行程／誰去上課）：
${family.length ? family.map(fmt).join("\n") : "（無）"}${speakerRule}

其他人物（「相關人物」＝老師、醫師、客戶、司機等）：
${others.length ? others.map(fmt).join("\n") : "（無）"}

既有標籤：${args.tagNames.length ? args.tagNames.join("、") : "（無）"}

使用者自己寫的使用習慣（**優先於**下面的過去習慣；例：「做臉 2 小時」→ 說做臉沒講多久就排 2 小時，並寫進 assumptions）：
${args.userHabits?.trim() || "（沒寫）"}

過去習慣（近 ${HABIT_DAYS} 天同名行程的常見設定；分類欄位是分類 id）：
${args.habits}

規則：
- 時間一律台北時間、24 小時制「YYYY-MM-DDTHH:mm」。相對日期一律查使用者訊息裡的「日期對照表」，不要自己推算：
  「下週三」＝下週那一列的三；「下下週三」＝下下週那一列的三；
  「隔N週」「N週後」（如隔三週、三週後）＝今天日期＋7×N 天（同一個星期幾），例：今天 10/13(二)，隔三週＝11/03(二)；
  「隔三週的週五」＝本週往後第 3 週那一列的五。只說「週三」沒說哪週＝今天之後最近的週三。
- 沒講時長：使用者自己寫的使用習慣有提到就用它，其次用過去習慣的時長，否則 1 小時。只講日期沒講時間：有習慣用習慣時間（並寫進 assumptions），否則 allDay=true、00:00–23:59。
- 只講幾點沒講上下午，依常識與習慣判斷。
- title 簡潔，不含時間、地點、人名（「哥哥桌球」→ title="桌球"，哥哥放主角）。地點「(延吉街)」與主角名「-哥哥」會由系統自動加在標題後面，你不用加。
  保留使用者描述事情的用字，不要縮短或換詞：職稱、對象、形式都是事情的一部分（「工程師視訊面試」→ title="工程師視訊面試"，不是「面試」；「面試」≠「會議」）。
  只有使用者講的跟過去習慣的標題是同一件事、而且沒講得更具體時，才沿用習慣的寫法（說「打桌球」、習慣是「桌球」→「桌球」）；講得更具體就用使用者的說法。
- subjectIds：句子提到的家人（哥哥、妹妹、小明…，名字、別名、暱稱與稱謂都算對上）；沒提到但過去習慣固定是某位家人時可帶入（記入 fromHabit）。${selfRule}
- participantIds：老師、醫師、客戶等；「郭老師」對到稱謂或名字相符者。沒提到但習慣固定是某人時可帶入（記入 fromHabit）。
- tagNames：優先用既有標籤（含習慣中的標籤）；只有明顯需要時才新增，最多 3 個。
- needsDriver：說到「司機、載、接送、送去、接回」或習慣「通常要司機」時 true。
- recurrence／weekdays：說「每週二四」→ weekly、weekdays=[2,4]（0=日..6=六）；「每天」daily；「每兩週」「隔週」biweekly；「每月」monthly；否則 none、[]。
  「每三週」「每四週」等系統沒有的週期 → recurrence="dates"，extraDates 依間隔從日期對照表列出之後的日期（有講到幾月就列到那時，否則列約 3 個月），並寫進 assumptions。有講「到幾月」填 recurrenceUntil（YYYY-MM-DD），否則 null。不是 dates 時 extraDates 給空陣列。
- location：有講才填（簡短，如「公司」「延吉街」「延吉街美甲店」）；沒講但習慣有固定地點可帶入（記入 fromHabit）。
- isLesson：老師／教練來「上課」（家教、才藝課、球課、練習）才 true；跟老師談話、開會、面談、溝通、討論進度、聚餐等都是 false（系統只在 true 時自動帶入上課費）。
- isImportant：明確強調很重要／一定要／別忘了才 true。
- fromHabit：列出「不是使用者說的、而是依過去習慣帶入」的欄位（time/calendar/subjects/participants/tags/location/driver）。
- assumptions：你做的假設，每條一句中文（例：「沒講時間，先用平常的 18:15–19:15」）。沒有就空陣列。
- questions：缺了而且重要的資訊，用一句溫和、具體的中文問句（例：「這是哥哥還是妹妹的課？」「要在哪裡上課？」）。資訊足夠就空陣列，不要為了問而問。
- unknownNames：句子裡提到、但人物清單裡沒有的人名或稱謂（例：「和Tina吃飯」→ ["Tina"]、「林醫師」）。系統會自動在標題前加「和Tina」，title 仍只寫事情（「吃飯」）。
- confidence：0~1，你對整體解析的把握。
- note：其他想提醒的一句話，沒有就空字串。`;
}

const DAY_ZH = ["日", "一", "二", "三", "四", "五", "六"];

/**
 * 日期對照表：從本週一起列 14 週（週一到週日），附「本週／下週／下下週／N 週後」標籤。
 * 模型自己推算「隔三週」「下下週三」容易差一週，改成查表。
 */
export function buildDateTable(nowWall: string): string {
  const today = new Date(`${nowWall.slice(0, 10)}T12:00:00Z`);
  const dow = today.getUTCDay(); // 0=日
  const monday = new Date(today.getTime() - ((dow + 6) % 7) * 86400000);
  const label = (w: number) =>
    w === 0 ? "本週" : w === 1 ? "下週" : w === 2 ? "下下週" : `${w}週後那週`;
  const lines: string[] = [];
  for (let w = 0; w < 14; w++) {
    const cells: string[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getTime() + (w * 7 + i) * 86400000);
      cells.push(`${DAY_ZH[d.getUTCDay()]}=${d.toISOString().slice(0, 10)}`);
    }
    lines.push(`${label(w)}：${cells.join(" ")}`);
  }
  return lines.join("\n");
}

/** 使用者訊息：把會變動的「現在時間」放這裡，讓系統提示詞（人物＋習慣）可以被快取 */
export function buildUserMessage(nowHuman: string, transcript: string, nowWall?: string): string {
  const table = nowWall
    ? `\n日期對照表（週一到週日；日期一律從這裡查，不要自己推算）：\n${buildDateTable(nowWall)}`
    : "";
  return `現在時間（台北）：${nowHuman}${table}\n使用者說：「${transcript}」`;
}

/**
 * 追問模式：使用者用語音回答助理的問題，請模型更新「目前這一筆」。
 * current＝表單現值（使用者可能已手動改過），以它為基礎只改回答涉及的欄位。
 */
export function buildFollowUpMessage(args: {
  nowHuman: string;
  nowWall?: string;
  original: string;
  current: Record<string, unknown>;
  questions: string[];
  answer: string;
}): string {
  return [
    `現在時間（台北）：${args.nowHuman}`,
    ...(args.nowWall ? [`日期對照表（週一到週日；日期一律從這裡查）：`, buildDateTable(args.nowWall)] : []),
    `這是「追問的回答」：intent 一律 "create"，events 只輸出 1 筆＝更新後的這一筆行程。`,
    `原本使用者說：「${args.original}」`,
    `目前這一筆行程（表單現值，JSON；title 若帶「(地點)」「-人名」後綴請去掉再輸出）：`,
    JSON.stringify(args.current),
    `助理先前的問題／提醒：`,
    args.questions.map((q) => `- ${q}`).join("\n") || "（無）",
    `使用者的回答：「${args.answer}」`,
    `請以目前這一筆為基礎，只依回答修改相關欄位，其他欄位保持不變；回答已解決的問題不要再列在 questions。`,
  ].join("\n");
}

/** 有講地點（非依習慣帶入）就在標題後加「(地點)」：與總經理開會 → 與總經理開會(公司) */
export function withLocationSuffix(title: string, location: string | null): string {
  const loc = location?.trim();
  if (!loc || title.includes(loc)) return title;
  return `${title}(${loc})`;
}
