/**
 * 司機：貼上手打的接送清單 → 一趟一列 → 新增行程或掛到既有行程。
 * 解析（AI）在 /api/driver/parse-trips；這裡放輸出 schema、提示詞、以及「一列要怎麼存」的計算（前後端共用）。
 * spec：docs/specs/司機-貼上接送清單匯入.md
 */
import { z } from "zod";
import type { DriverTrip } from "@/lib/driver";

/** 模型輸出：一趟（去回配好）一列 */
export const tripsOutputSchema = z.object({
  trips: z.array(
    z.object({
      /** 去程出發時間 HH:mm；只有回程給 null */
      goTime: z.string().nullable(),
      /** 回程上車時間 HH:mm；只有去程給 null */
      returnTime: z.string().nullable(),
      /** 去程從哪出發（家＝"家"；只有回程給 null） */
      from: z.string().nullable(),
      /** 目的地（去程終點＝回程起點）；沒寫給 null */
      to: z.string().nullable(),
      /** 回程送到哪（家＝"家"；只有去程給 null） */
      backTo: z.string().nullable(),
      /** 乘客：人物清單裡的 id */
      passengerIds: z.array(z.string()),
      /** 清單上的乘客原文（阿姨、許小姐、小朋友…），對不到人物時給使用者看 */
      passengerText: z.string(),
      /** 新增時的行程標題，不含乘客名字（如「去總經理家」「打羽毛球」） */
      title: z.string(),
      /** 清單上的補充（等候地點等）；沒有給 null */
      note: z.string().nullable(),
      /** 對到的既有行程 id；對不到給 null */
      matchEventId: z.string().nullable(),
      /** 新增時放哪個分類（清單裡的 id） */
      calendarId: z.string().nullable(),
      /** 這一列來自清單哪幾行（原文） */
      sourceLines: z.array(z.string()),
    }),
  ),
});
export type TripsOutput = z.infer<typeof tripsOutputSchema>;

/** 給模型看的既有行程 */
export interface DayEvent {
  id: string;
  calendarId: string;
  title: string;
  location: string | null;
  /** HH:mm（台北） */
  start: string;
  end: string;
  allDay: boolean;
  subjectNames: string[];
  /** 既有的司機設定摘要（例「來回，提早 15 分，從 家」）；沒有給 null */
  driver: string | null;
}

export function buildTripsSystemPrompt(args: {
  calendars: { id: string; name: string }[];
  contacts: { id: string; name: string; role_label: string | null; is_family: boolean; aliases?: string[] | null }[];
}): string {
  const fmt = (c: (typeof args.contacts)[number]) =>
    `- id="${c.id}" 名字="${c.name}"${c.role_label ? ` 稱謂="${c.role_label}"` : ""}${
      c.aliases?.length ? ` 別名="${c.aliases.join("、")}"` : ""
    }${c.is_family ? "（家人）" : ""}`;
  return `你幫家庭行事曆整理「給司機的接送清單」。使用者貼上一天的手打清單，每行大致是「時間＋誰從哪到哪」。
你要把它整理成「一趟一列」，每列之後會變成一筆需要司機接送的行程。

## 規則
1. 同一位乘客「去某地」和之後「從那裡接回」配成同一列（goTime＋returnTime）。
   例：「07:30接阿姨去總經理家」「12:30總經理家接阿姨回新店」→ 一列：goTime=07:30、returnTime=12:30、from=家、to=總經理家、backTo=家。
   找不到對應回程的去程：returnTime=null、backTo=null；只有回程：goTime=null、from=null。
2. 地點：「家」「回家」「新店」（住家所在地）都寫 "家"。目的地用清單上的寫法，若對到的既有行程有地點，用既有行程的地點。目的地沒寫（如「去（）」）給 null。
3. 乘客：從人物清單找（看名字、稱謂、別名；「小朋友」「小孩」＝家人裡的小孩們；「阿姨」常是幫傭；「許小姐」可能是姓許的人）。找不到就給空陣列，passengerText 照抄原文。清單沒寫乘客（如「新店出發去」）→ 空陣列、passengerText=""。
4. 對既有行程：同一天、同乘客（或同地點／同事情，如「打羽毛球」對「羽毛球」）、時間接得上（去程在行程開始前 0～90 分、回程在結束前後 30 分內）→ matchEventId 給那筆的 id。沒把握就給 null（會新增）。一筆既有行程只能對一列。
5. title：簡短描述事情，**不要放乘客名字**（系統會自動加），例「去總經理家」「辦事」「打羽毛球」「飛奇兒」。對到既有行程時照抄既有標題即可。
6. calendarId：新增時放哪個分類，依乘客挑（分類名稱常含人名，如「哥哥+妹妹」）；沒有合適的就挑最通用的那個。
7. note：清單上給司機的補充（如「1F等」）；沒有給 null。
8. 每列 sourceLines 列出它用到清單的哪幾行原文。清單裡不是接送的行（標題、日期、空行）略過。時間一律 24 小時制 HH:mm（「下午5點」＝17:00）。

## 可新增的分類
${args.calendars.map((c) => `- id="${c.id}" 名稱="${c.name}"`).join("\n")}

## 人物
${args.contacts.map(fmt).join("\n") || "（沒有）"}`;
}

export function buildTripsUserMessage(dateLabel: string, events: DayEvent[], text: string): string {
  const evLines = events.length
    ? events
        .map(
          (e) =>
            `- id="${e.id}" ${e.allDay ? "整日" : `${e.start}–${e.end}`}「${e.title}」` +
            `${e.location ? ` 地點=${e.location}` : ""}` +
            `${e.subjectNames.length ? ` 主角=${e.subjectNames.join("、")}` : ""}` +
            `${e.driver ? ` 司機=${e.driver}` : ""}`,
        )
        .join("\n")
    : "（這天沒有行程）";
  return `日期：${dateLabel}

## 這天已經在行事曆上的行程
${evLines}

## 使用者貼上的接送清單
${text}`;
}

// ---------------- 一列 → 怎麼存 ----------------

export const HM = /^\d{2}:\d{2}$/;

/** 「家」或空白 → null（司機欄位空白＝家） */
export function placeOrNull(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  return !s || s === "家" ? null : s;
}

export function hmToMin(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
}

export function minToHm(min: number): string {
  const m = Math.max(0, Math.min(23 * 60 + 59, min));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function tripOf(go: string | null, ret: string | null): DriverTrip | null {
  if (go && ret) return "round";
  if (go) return "to";
  if (ret) return "from";
  return null;
}

/** 新增：行程開始／結束（去程＝開始、提早 0 分；回程＝結束；只有單程補 1 小時） */
export function newEventTimes(go: string | null, ret: string | null): { start: string; end: string } | { error: string } {
  if (go && ret) {
    if (hmToMin(ret) <= hmToMin(go)) return { error: "回程要比去程晚" };
    return { start: go, end: ret };
  }
  if (go) return { start: go, end: minToHm(hmToMin(go) + 60) };
  if (ret) return { start: minToHm(hmToMin(ret) - 60), end: ret };
  return { error: "去程、回程至少填一個時間" };
}

/** 掛到既有行程：提早幾分鐘、結束要不要改 */
export function attachPlan(
  ev: { start: string; end: string; allDay: boolean },
  go: string | null,
  ret: string | null,
): { pickupMinutes: number; newEnd: string | null; warn?: string } | { error: string } {
  if (!go && !ret) return { error: "去程、回程至少填一個時間" };
  if (ev.allDay) return { pickupMinutes: 0, newEnd: null };
  const pickupMinutes = go ? Math.max(0, hmToMin(ev.start) - hmToMin(go)) : 30;
  // 去程比行程開始晚：司機頁只能寫成行程開始時間
  const warn =
    go && hmToMin(go) > hmToMin(ev.start)
      ? `去程 ${go} 比行程開始 ${ev.start} 晚，司機頁會寫 ${ev.start}`
      : undefined;
  let newEnd: string | null = null;
  if (ret && ret !== ev.end) {
    if (hmToMin(ret) <= hmToMin(ev.start)) return { error: "回程時間比行程開始還早" };
    newEnd = ret;
  }
  return { pickupMinutes, newEnd, warn };
}
