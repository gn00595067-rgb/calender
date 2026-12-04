import "server-only";

/**
 * 伺服器端：今年與明年的國定假日清單（給 AI 換算「小年夜到初二」這類說法用）。
 * 資料同 src/lib/client/holidays.ts；讀不到就回空字串。
 */
export async function holidayReference(nowYear: number): Promise<string> {
  const lines: string[] = [];
  for (const y of [nowYear, nowYear + 1]) {
    try {
      const res = await fetch(`https://cdn.jsdelivr.net/gh/ruyut/TaiwanCalendar/data/${y}.json`, {
        next: { revalidate: 86400 },
      });
      if (!res.ok) continue;
      const days = (await res.json()) as { date: string; isHoliday: boolean; description: string }[];
      let lunar = -1;
      for (const d of days) {
        const desc = d.description?.trim();
        if (desc === "農曆除夕") lunar = 0;
        else if (desc !== "春節") lunar = -1;
        if (!d.isHoliday || !desc) continue;
        const name = desc === "春節" && lunar >= 0 ? `春節（初${"一二三四五六"[lunar++]}）` : desc;
        lines.push(`${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)} ${name}`);
      }
    } catch {
      // 讀不到就不給參考
    }
  }
  return lines.join("\n");
}
