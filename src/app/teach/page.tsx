import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { signOutAction } from "@/app/login/actions";
import { TeacherHome } from "@/components/tutor/teacher-home";
import { TeacherPasswordButton } from "@/components/tutor/teacher-password-button";
import { TeachTasks } from "@/components/tasks/teach-tasks";

/**
 * 老師頁：老師帳號登入後只會看到這一頁（填報、我的紀錄、時數、自己的課＋寫回饋）。
 * spec：docs/specs/家教老師填報.md、docs/specs/老師自填回饋與缺回饋不付款.md
 */
export default async function TeachPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: links } = await supabase.rpc("my_teacher_links");
  if (!links || links.length === 0) redirect("/calendar");

  return (
    <div className="mx-auto w-full max-w-2xl p-4">
      <header className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">家教填報</h1>
          <p className="text-sm text-muted-foreground">
            {links.map((l) => `${l.contact_name}老師`).join("、")}
            {links[0]?.owner_name ? ` · ${links[0].owner_name} 家` : ""}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <TeacherPasswordButton email={user.email ?? ""} />
          <form action={signOutAction}>
            <button type="submit" className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent">
              登出
            </button>
          </form>
        </div>
      </header>
      <TeachTasks userId={user.id} />
      <TeacherHome userId={user.id} />
    </div>
  );
}
