import { z } from "zod";

/**
 * 通知相關的人：Peggy 把一天的安排（敘述或清單）交給司機後，
 * 還要再一個一個通知跟司機配合的人（阿姨、會計、家庭老師、車廠老闆）。
 * 這裡放 AI 的輸出格式與提示詞：一段話 → 每個人只看自己那一段。
 * spec：docs/specs/司機-通知相關的人.md
 */

export const noticesOutputSchema = z.object({
  people: z.array(
    z.object({
      /** 稱呼（照原文：阿姨、會計、車廠老闆） */
      name: z.string(),
      /** 對到的人物 id；對不到（外部的人）給 null */
      contactId: z.string().nullable(),
      /** 乘客＝要坐車；配合＝不坐車但要配合（等司機、交車、清車）；外部＝家外面的人 */
      kind: z.enum(["乘客", "配合", "外部"]),
      /** 直接傳給他的訊息 */
      message: z.string(),
    }),
  ),
  /** 要 Peggy 確認的地方（時間接不上、同一人兩地、看不懂的句子） */
  checks: z.array(z.string()),
  /** 原文要系統判斷「哪個比較近先送哪個」 */
  nearestFirst: z.array(
    z.object({
      /** 出發地（照原文；家＝"家"） */
      from: z.string(),
      /** 要比較的目的地（照原文） */
      places: z.array(z.string()),
      /** 出發時間 HH:mm（不知道給 null） */
      time: z.string().nullable(),
    }),
  ),
});
export type NoticesOutput = z.infer<typeof noticesOutputSchema>;

export function buildNoticesSystemPrompt(args: {
  contacts: { id: string; name: string; role_label: string | null; is_family: boolean; aliases?: string[] | null }[];
}): string {
  const fmt = (c: (typeof args.contacts)[number]) =>
    `- id="${c.id}" 名字="${c.name}"${c.role_label ? ` 稱謂="${c.role_label}"` : ""}${
      c.aliases?.length ? ` 別名="${c.aliases.join("、")}"` : ""
    }${c.is_family ? "（家人）" : ""}`;
  return `你幫家庭行事曆的主人（以下稱「主人」）處理「司機一天的安排」。主人寫好給司機的安排後，
還要再分別通知跟司機配合的人。你要替每個要通知的人各寫一段訊息，主人會直接轉傳給他。

## 要通知誰
- 會坐車的人（乘客）、不坐車但要配合司機的人（例：一起下樓、在樓下等、交車、清理車子）、家外面的人（例：車廠老闆、店家）。
- 司機要去外面找人辦事（牽車、取貨、送東西），那邊的人也要寫一段（kind=外部）；原文沒寫是誰，name 用「車廠老闆」「○○店家」這種稱呼。
- 接機、接人但沒寫是誰：不要寫訊息，放進 checks 問主人。
- **不要**寫給：司機（另外傳）、主人自己（本人、我）、小孩（小朋友、孩子；小孩的事不用通知他們本人）。
- 同一個人只寫一段，把他當天所有相關的事照時間順序寫在一起。

## 每段訊息怎麼寫
1. 開頭寫日期，例「明天 12/10（四）」或「12/10（四）」。
2. 只寫跟他有關的事：幾點、在哪等、誰來接（「司機」）、跟誰一起、要做什麼。不要寫別人要去哪裡、辦什麼事（除非他們同車，他本來就會知道同車的人）。
3. 他自己要去的地方要寫（他是乘客，要知道自己去哪）。
4. 用「你」稱呼，句子短、白話；阿姨可能是外籍，用簡單的中文。不要寫「司機會載你去 A，然後載別人去 B」這種別人的行程。
5. 原文沒寫清楚的時間，寫「大約」或「時間再通知」，不要自己編時間。
6. 家外面的人（車廠老闆）：只寫司機大約幾點到、來做什麼（例「司機大約 12:00 會過去牽車」）。

## checks：要主人確認的地方
- 同一個人同時要在兩個地方、時間接不上（例：11:00 還在銀行，11:00 又要去別處）。
- 看不懂或可能有兩種意思的句子（例「去五股～桃園牽車」：是去五股還是桃園，還是兩個都去）。
- 有提到事情但沒有時間。
每條一句話。沒有就給空陣列。

## nearestFirst
原文要判斷「哪個比較近就先送哪個」時，列出出發地、要比的目的地（照原文寫法）、出發時間（24 小時制 HH:mm，例 09:30）。
出發地要從前後文推：例如乘客早上被送到公司、之後從那裡「下樓」，出發地就是「公司」；推不出來才寫「家」。沒有就給空陣列。

## 人物（對得到就給 contactId，對不到給 null）
${args.contacts.map(fmt).join("\n") || "（沒有）"}`;
}

export function buildNoticesUserMessage(dateLabel: string, todayLabel: string, text: string): string {
  return `日期：${dateLabel}（今天是 ${todayLabel}；安排的日期是今天的隔天才寫「明天」）

## 主人寫給司機的安排
${text}`;
}

/** 手機上直接開 LINE 選好友傳送（LINE 官方分享網址） */
export function lineShareUrl(text: string): string {
  return `https://line.me/R/share?text=${encodeURIComponent(text)}`;
}
