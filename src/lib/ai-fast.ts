import "server-only";
import Anthropic from "@anthropic-ai/sdk";

/**
 * 結構化解析（貼上訊息、請假補班、接送清單）：先用快速模式（同一個模型、輸出約快 2.5 倍），
 * 帳號不能用或被限流就不重試、直接改一般速度。同語音助理；VOICE_FAST=0 可關閉。
 * 秘書 12/4：整理要等約 1 分鐘。
 */
export async function parseFast<T>(
  params: Record<string, unknown>,
): Promise<{ stop_reason: string | null; parsed_output: T | null }> {
  const client = new Anthropic();
  const useFast = process.env.VOICE_FAST !== "0";
  const once = (fast: boolean) =>
    client.beta.messages.parse(
      {
        ...params,
        betas: fast
          ? ["server-side-fallback-2026-07-01", "fast-mode-2026-02-01"]
          : ["server-side-fallback-2026-07-01"],
        ...(fast ? { speed: "fast" } : {}),
        fallbacks: "default",
      } as never,
      fast ? { maxRetries: 0 } : undefined,
    ) as unknown as Promise<{ stop_reason: string | null; parsed_output: T | null }>;
  try {
    return await once(useFast);
  } catch (err) {
    if (!useFast) throw err;
    console.warn("[ai-fast] fast mode failed, retrying standard", err);
    return once(false);
  }
}
