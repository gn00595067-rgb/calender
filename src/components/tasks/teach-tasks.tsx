"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight } from "lucide-react";
import { MyTasks } from "./my-tasks";
import { useMyTasks } from "@/lib/client/tasks";

/**
 * 老師頁（/teach）最上面：有交辦才出現。今天要處理的直接列出，「交辦給我」可以展開看全部。
 * 推播網址 /teach?tab=tasks → 自動展開。
 */
export function TeachTasks({ userId }: { userId: string }) {
  const tasks = useMyTasks(userId).data ?? [];
  const params = useSearchParams();
  const [open, setOpen] = useState(() => params.get("tab") === "tasks");
  if (!tasks.length) return null;
  return (
    <div className="mb-4 space-y-2">
      {!open && <MyTasks userId={userId} mode="today" />}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex min-h-10 w-full items-center gap-1.5 rounded-lg border px-3 text-left text-sm font-medium hover:bg-accent"
      >
        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        交辦給我（{tasks.length} 件）
      </button>
      {open && <MyTasks userId={userId} />}
    </div>
  );
}
