"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { MAIN_NAV, SETTINGS_NAV, TUTOR_MAIN_HREFS, TUTOR_SETTINGS_HREFS } from "./nav";
import { useAppDataOptional } from "./app-data";
import { MicButton } from "@/components/voice/mic-button";
import { Search } from "lucide-react";

interface CommandPaletteValue {
  open: () => void;
}
const Ctx = createContext<CommandPaletteValue | null>(null);

export function useCommandPalette() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useCommandPalette 必須在 CommandPaletteProvider 內使用");
  return ctx;
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    el.isContentEditable
  );
}

export function CommandPaletteProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !isTypingTarget(e.target))) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const value = useMemo<CommandPaletteValue>(() => ({ open: () => setOpen(true) }), []);

  // 家庭老師只列用得到的頁（同側欄）
  const appData = useAppDataOptional();
  const cals = appData?.calendars ?? [];
  const tutorOnly = cals.length > 0 && cals.every((c) => !c.isOwned && c.effectiveRole === "scheduler");
  // 只有用車預約／只看空檔身分（沒有看得到內容的分類）：選單頁都用不到
  const noCalendars = !!appData && cals.length === 0;
  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  const runSearch = () => {
    const q = query.trim();
    setOpen(false);
    router.push(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
    setQuery("");
  };

  return (
    <Ctx value={value}>
      {children}
      <CommandDialog open={open} onOpenChange={setOpen}>
        <div className="relative">
          <CommandInput
            placeholder="搜尋行程、人物、標籤，或前往頁面…"
            value={query}
            onValueChange={setQuery}
          />
          <div className="absolute right-3 top-1/2 -translate-y-1/2">
            <MicButton
              title="語音搜尋"
              onInterim={(t) => setQuery(t)}
              onFinal={(t) => setQuery(t)}
            />
          </div>
        </div>
        <CommandList>
          <CommandEmpty>沒有符合的項目。</CommandEmpty>
          {query.trim() && (
            <>
              <CommandGroup heading="搜尋">
                <CommandItem value={`搜尋 ${query}`} onSelect={runSearch}>
                  <Search className="size-4" />
                  搜尋「{query.trim()}」
                </CommandItem>
              </CommandGroup>
              <CommandSeparator />
            </>
          )}
          <CommandGroup heading="前往">
            {MAIN_NAV.filter((n) => !noCalendars && (!tutorOnly || TUTOR_MAIN_HREFS.has(n.href))).map((item) => (
              <CommandItem key={item.href} value={item.label} onSelect={() => go(item.href)}>
                <item.icon className="size-4" />
                {item.label}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading="設定">
            {SETTINGS_NAV.filter((n) => !tutorOnly || TUTOR_SETTINGS_HREFS.has(n.href)).map((item) => (
              <CommandItem key={item.href} value={item.label} onSelect={() => go(item.href)}>
                <item.icon className="size-4" />
                {item.label}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </Ctx>
  );
}
