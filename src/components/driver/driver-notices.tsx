"use client";

import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Copy, Loader2, MessageCircle, Route, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { lineShareUrl } from "@/lib/driver-notices";

export interface NoticePerson {
  name: string;
  contactId: string | null;
  kind: "乘客" | "配合" | "外部";
  message: string;
}

export interface NoticesResult {
  people: NoticePerson[];
  checks: string[];
  nearest: { from: string; ranked: { place: string; minutes: number; km: number }[]; error?: string }[];
}

/** 呼叫 /api/driver/notices；失敗回錯誤字串 */
export async function fetchNotices(date: string, text: string): Promise<NoticesResult | string> {
  try {
    const res = await fetch("/api/driver/notices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date, text }),
    });
    const data = await res.json();
    if (!res.ok) return data.error ?? "產生通知失敗";
    return data as NoticesResult;
  } catch {
    return "產生通知失敗，請檢查網路";
  }
}

/**
 * 通知相關的人：每個人一張卡片，訊息可以改，「用 LINE 傳」直接開 LINE 選好友。
 * Peggy 12/9：傳完司機還要再通知阿姨、會計、家庭老師、車廠老闆，每個人都要重打一次。
 * spec：docs/specs/司機-通知相關的人.md
 */
export function DriverNotices({
  result,
  loading,
  onRetry,
}: {
  result: NoticesResult | string | null;
  loading: boolean;
  onRetry: () => void;
}) {
  return (
    <section className="space-y-2 rounded-xl border-2 border-primary/40 bg-primary/5 p-3">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <Users className="size-4" />
        通知相關的人
      </h3>
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在替每個人寫好要傳的話…
        </p>
      ) : typeof result === "string" ? (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-destructive">{result}</span>
          <Button size="sm" variant="outline" onClick={onRetry}>
            再試一次
          </Button>
        </div>
      ) : result ? (
        <Body result={result} />
      ) : null}
    </section>
  );
}

function Body({ result }: { result: NoticesResult }) {
  return (
    <div className="space-y-3">
      {result.checks.length > 0 && (
        <div className="space-y-1 rounded-md border border-amber-500/50 bg-amber-50 p-2 text-sm dark:bg-amber-950/30">
          <p className="flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300">
            <AlertTriangle className="size-4" />
            傳之前請確認
          </p>
          <ul className="list-disc space-y-0.5 pl-5 text-amber-900 dark:text-amber-200">
            {result.checks.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}

      {result.nearest.map((n, i) => (
        <div key={i} className="rounded-md border bg-card p-2 text-sm">
          <p className="flex items-center gap-1 font-medium">
            <Route className="size-4" />
            從{n.from}出發，哪個先送
          </p>
          {n.error ? (
            <p className="text-muted-foreground">{n.error}</p>
          ) : (
            <ol className="list-decimal pl-5">
              {n.ranked.map((r, j) => (
                <li key={r.place}>
                  {j === 0 ? <strong>先送 {r.place}</strong> : r.place}
                  <span className="text-muted-foreground">
                    （開車約 {r.minutes} 分，{r.km} 公里）
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      ))}

      {result.people.length === 0 ? (
        <p className="text-sm text-muted-foreground">這天的安排看不出需要另外通知誰。</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            每個人只寫跟他有關的事；可以先改字再傳。司機請照司機行程頁一趟一趟傳。
          </p>
          {result.people.map((p, i) => (
            <PersonCard key={`${p.name}-${i}`} person={p} />
          ))}
        </>
      )}
    </div>
  );
}

function PersonCard({ person }: { person: NoticePerson }) {
  const [text, setText] = useState(person.message);
  const [sent, setSent] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`已複製，請到 LINE 貼給${person.name}`);
      setSent(true);
    } catch {
      toast.error("複製失敗，請手動選取文字");
    }
  };

  return (
    <div className="space-y-1.5 rounded-lg border bg-card p-2.5">
      <div className="flex items-center gap-2 text-sm">
        <span className="font-medium">給{person.name}</span>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{person.kind}</span>
        {sent && <span className="ml-auto text-xs text-emerald-700 dark:text-emerald-400">已處理</span>}
      </div>
      <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} className="text-sm" />
      <div className="flex gap-2">
        {/* LINE 官方分享網址：手機直接開 LINE 選好友；電腦會開 LINE 的分享網頁 */}
        <Button asChild size="sm" className="flex-1 bg-[#06C755] text-white hover:bg-[#05b34c]">
          <a href={lineShareUrl(text)} target="_blank" rel="noopener noreferrer" onClick={() => setSent(true)}>
            <MessageCircle className="size-4" />
            用 LINE 傳給{person.name}
          </a>
        </Button>
        <Button size="sm" variant="outline" onClick={copy}>
          <Copy className="size-4" />
          複製
        </Button>
      </div>
    </div>
  );
}
