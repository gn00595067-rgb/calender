/**
 * 貼上訊息建立行程：秘書／對方傳來的通知（約診、活動、開會注意事項）→ 一筆（或議程裡的多筆）行程＋幾筆準備事項。
 * 解析在 /api/events/parse-message；這裡放輸出 schema 與提示詞。spec：docs/specs/貼上訊息建立行程.md
 */
import { z } from "zod";

export const messageOutputSchema = z.object({
  main: z.object({
    /** 簡短標題（不含主角名字，系統會自己加），例「體驗課」 */
    title: z.string(),
    /** YYYY-MM-DD */
    date: z.string(),
    /** HH:mm；整日或沒寫時間給 "" */
    start: z.string(),
    end: z.string(),
    location: z.string(),
    calendarId: z.string(),
    subjectIds: z.array(z.string()),
    /** 注意事項條列（每行一點，含沒有日期的），給主行程說明用 */
    notes: z.array(z.string()),
  }),
  /**
   * 議程：同一則訊息排了好幾個各自獨立的時段（例一天四場面談）→ 每段一筆；休息、空檔不列。
   * 只有一件事就給空陣列（用 main）。同事 12/14：整段被包成 9:30–16:15 一筆。
   */
  sessions: z.array(
    z.object({
      /** 這一段的標題，例「○○面談」 */
      title: z.string(),
      /** YYYY-MM-DD */
      date: z.string(),
      /** HH:mm */
      start: z.string(),
      end: z.string(),
    }),
  ),
  preps: z.array(
    z.object({
      /** 要做的事，簡短，例「繳交報名表」「開始準備資料」 */
      title: z.string(),
      /** YYYY-MM-DD（相對說法要換算成日期） */
      date: z.string(),
      /** HH:mm；沒寫給 "" */
      time: z.string(),
      /** 訊息原文那一句（讓使用者核對換算） */
      source: z.string(),
    }),
  ),
});
export type MessageOutput = z.infer<typeof messageOutputSchema>;

export function buildMessageSystemPrompt(args: {
  calendars: { id: string; name: string }[];
  contacts: { id: string; name: string; role_label: string | null; is_family: boolean; is_self?: boolean; aliases?: string[] | null }[];
}): string {
  const fmt = (c: (typeof args.contacts)[number]) =>
    `- id="${c.id}" 名字="${c.name}"${c.role_label ? ` 稱謂="${c.role_label}"` : ""}${
      c.aliases?.length ? ` 別名="${c.aliases.join("、")}"` : ""
    }${c.is_self ? "（本人＝行事曆主人）" : ""}`;
  return `你幫家庭行事曆把「別人傳來的通知訊息」（約診、體驗課、開會、學校活動等）整理成行程。
訊息常是秘書或對方傳的，裡面有一個主要的事（某天某時去做某事），加上一些準備事項與注意事項。

## 輸出
1. main：主要那件事。
   - title：簡短，例「○○體驗課」「客戶簡報」「學校運動會」，**不要放人名**。
   - date／start／end：主行程日期與時間（HH:mm，24 小時制）；只有開始沒有結束就自己合理估（沒把握給開始＋1 小時）；整日或沒寫時間 start、end 給 ""。
   - location：有寫就填，沒寫給 ""。
   - calendarId：從分類清單挑最合適的（行事曆主人自己的事通常是「本人」「私人」那類）。
   - subjectIds：這件事是誰的（訊息裡被稱呼、被安排的人，例「請問Peggy姐」＝Peggy姐）。從家人清單找；找不到給空陣列。
   - notes：把訊息裡的注意事項整理成條列（每點一句、精簡），**包含**沒有日期的（例「穿運動服」）與已經拆成準備事項的。
     有 sessions 時，notes 不用再列各時段（已經各自一筆），只放共通的注意事項。
1b. sessions：訊息是一份**議程／時間表**，裡面好幾個時段各自是不同的事（例「09:30-10:30 A 面談、10:45-11:45 B 面談、14:00 C 面談」）→ 每個時段一筆。
   - title：那一段的事，可以保留人名（例「A 面談」），不用加總稱。
   - **休息、午休、空檔、移動不要列**。
   - 這時 main 當總稱：main.title 是整份的名稱（例「業務會議面談」），main.date 第一段的日期，start／end 給第一段開始到最後一段結束。
   - 只有一件事（例一次約診、一場活動，即使上面有流程表）→ sessions 給空陣列，流程放 notes。
2. preps：**有日期、或能從主行程日期推算出日期**的準備動作，每一件一筆。
   - 相對說法要換算成日期：「檢查前 7 天」＝主行程日期往前 7 天；「前 1 晚」＝前一天，time 給 "20:00"；「12/26 開始」＝那天。
   - 一句裡有好幾樣同一天要做的（例：同一天要停的好幾樣東西）合成一筆。
   - 寄東西、收東西也算（「12/14 會寄出資料包」→「收到資料包（確認內容）」，12/14）。
   - 「若有…」這種有條件的，也照樣列，標題保留條件（例「若有○○：前 7 天停用」）。
   - time：訊息有寫時間或「前一晚」才填，其他給 ""。
   - source：訊息原文那一句。
   - 沒有日期也推算不出來的不要列在 preps（放 notes）。
3. 年份：訊息沒寫年份時，用「現在」之後最近的那個日期。

## 分類
${args.calendars.map((c) => `- id="${c.id}" 名稱="${c.name}"`).join("\n")}

## 家人（可當主角）
${args.contacts.filter((c) => c.is_family).map(fmt).join("\n") || "（無）"}`;
}
