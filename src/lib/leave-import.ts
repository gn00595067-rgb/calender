/**
 * 人員請假／補班訊息 → 請假區間＋補班（可安排）選項。解析在 /api/events/parse-leave。
 * spec：docs/specs/請假補班-貼上訊息.md
 */
import { z } from "zod";

export const LEAVE_CALENDAR_NAME = "人員請假／補班";
export const LEAVE_TAG = "請假";
export const MAKEUP_TAG = "補班";

export const leaveOutputSchema = z.object({
  /** 請假的人（人物清單裡的名字；對不到就照訊息寫法） */
  person: z.string(),
  /** 對到的人物 id；對不到給 "" */
  personId: z.string(),
  leaves: z.array(
    z.object({
      /** YYYY-MM-DD */
      from: z.string(),
      to: z.string(),
      /** 原因，例「家族旅遊」「過年」；沒寫給 "" */
      reason: z.string(),
      source: z.string(),
    }),
  ),
  options: z.array(
    z.object({
      /** 要做的事，簡短，例「全天到家寫寒假作業」「英文閱讀 C&C」 */
      title: z.string(),
      /** makeup＝請假的人來補班；activity＝建議幫小孩安排的課／活動 */
      kind: z.enum(["makeup", "activity"]),
      from: z.string(),
      to: z.string(),
      /** HH:mm；沒寫給 "" */
      start: z.string(),
      end: z.string(),
      /** 跟哪些家人（小孩）有關：人物 id */
      subjectIds: z.array(z.string()),
      source: z.string(),
    }),
  ),
});
export type LeaveOutput = z.infer<typeof leaveOutputSchema>;

export function buildLeaveSystemPrompt(args: {
  contacts: { id: string; name: string; role_label: string | null; is_family: boolean; aliases?: string[] | null }[];
}): string {
  const fmt = (c: (typeof args.contacts)[number]) =>
    `- id="${c.id}" 名字="${c.name}"${c.role_label ? ` 稱謂="${c.role_label}"` : ""}${
      c.aliases?.length ? ` 別名="${c.aliases.join("、")}"` : ""
    }`;
  return `你幫家庭行事曆整理「工作人員（家庭老師、司機、老師）的請假訊息」。
訊息通常寫：誰、哪幾天請假、原因，以及可以怎麼補（哪幾天全天來、哪個時段可以安排什麼課）。

## 輸出
- person／personId：請假的人。從「其他人物」找（看名字、稱謂、別名）；找不到 personId 給 ""，person 照訊息寫法。
- leaves：每一段請假各一筆（from～to，YYYY-MM-DD，單天 from＝to）。
  - 「過年休假四天（小年夜到初二）」要對照日期表換算成日期。
  - 原因寫簡短（家族旅遊、過年）；沒寫給 ""。
  - 「X 日開始上班」只是說明回來的日子，不是請假。
- options：訊息裡提到可以補、可以安排的每一項，各一筆；**不要自己合併或省略**。
  - kind：請假的人自己來上班、補時數 → "makeup"；建議幫小孩報名或安排的課／活動（英文閱讀、數學、圍棋…）→ "activity"。
  - 一句列了很多可選科目（數學／國語／圍棋／游泳…）且沒有時段 → 合成一筆，title 照列。
  - from／to：日期區間；start／end：每天的時段（HH:mm，「15-17」＝15:00～17:00）；沒寫時段給 ""。
  - subjectIds：跟哪些小孩有關（從家人找；「他們」「小孩」＝家裡的小孩們）。
  - source：訊息原文那一句。
- 年份：訊息沒寫年份時，用「現在」之後最近的那個日期；星期幾可以拿來核對。

## 家人
${args.contacts.filter((c) => c.is_family).map(fmt).join("\n") || "（無）"}

## 其他人物
${args.contacts.filter((c) => !c.is_family).map(fmt).join("\n") || "（無）"}`;
}
