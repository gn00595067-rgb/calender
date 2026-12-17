"use client";

import { PageHeader } from "@/components/app/page-header";
import { useAppData } from "@/components/app/app-data";
import { MyTasks } from "@/components/tasks/my-tasks";

/** 交辦給我（員工帳號、家庭老師）。spec：docs/specs/交辦事項-跟催與總表.md */
export default function MyTasksPage() {
  const { me } = useAppData();
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="交辦給我" description="老闆交辦的事：每天要回報的、期限前要做完的。有期限的先排進行事曆，系統就不會一直提醒。" />
      <MyTasks userId={me.id} />
    </div>
  );
}
