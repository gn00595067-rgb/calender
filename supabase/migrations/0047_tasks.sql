-- ============================================================
-- 0047 交辦事項（老闆 12/10、12/17）
--   老闆交辦給有帳號的人（家庭老師、專科老師、秘書…），三類：
--     daily    每天要做（一段期間，每天針對這件事回報：題數、答對、照片、一句看法）
--     deadline 期限前做完（對方先「排進行事曆」→ 建一筆連回交辦的行程，排好就不再提醒）
--     purchase 活動採購（＝期限前做完＋預算／實際花費）
--   對方改狀態、回報、排行程都走伺服器（檢查是本人後用 service role 寫），
--   所以 tasks／task_reports 對一般登入者只開「讀」，寫只給老闆。
-- spec：docs/specs/交辦事項-跟催與總表.md
-- ============================================================

create table if not exists public.tasks (
  id                  uuid primary key default gen_random_uuid(),
  owner_id            uuid not null references public.profiles (id) on delete cascade,
  -- 交給誰（人物）＋那個人物連的登入帳號（建立時帶入；帳號換人時老闆重存一次即可）
  contact_id          uuid not null references public.contacts (id) on delete cascade,
  assignee_id         uuid not null references auth.users (id) on delete cascade,
  student_contact_ids uuid[] not null default '{}',
  -- 小孩名字（被交辦的人讀不到人物表，存的時候一起記）
  student_names       text[] not null default '{}',
  -- 排進行事曆時放哪個分類（期限型才用）
  calendar_id         uuid references public.calendars (id) on delete set null,
  kind                text not null check (kind in ('daily','deadline','purchase')),
  title               text not null check (char_length(title) between 1 and 200),
  detail              text not null default '' check (char_length(detail) <= 2000),
  -- daily：期間 start_date～end_date；deadline／purchase：end_date＝截止日
  start_date          date not null,
  end_date            date not null,
  -- daily 回報範本：practice＝練習題（題數、答對、作答方式）／check＝只要勾有沒有做
  report_template     text not null default 'check' check (report_template in ('practice','check')),
  budget              int check (budget >= 0),
  actual_cost         int check (actual_cost >= 0),
  status              text not null default 'todo' check (status in ('todo','scheduled','done','blocked')),
  scheduled_event_id  uuid references public.events (id) on delete set null,
  scheduled_at        timestamptz,
  reply               text not null default '' check (char_length(reply) <= 1000),
  blocked_reason      text not null default '' check (char_length(blocked_reason) <= 500),
  photos              text[] not null default '{}',
  done_at             timestamptz,
  done_by             uuid references auth.users (id) on delete set null,
  closed_at           timestamptz,
  stop_reminding      boolean not null default false,
  -- 老闆看過最新的狀態變更（完成、卡住）沒有
  owner_seen_at       timestamptz,
  status_changed_at   timestamptz,
  -- 提醒去重（台北日期／時間）
  last_reminded_on    date,
  day_reminded_on     date,
  ask_done_sent_at    timestamptz,
  overdue_pushed_at   timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint tasks_dates check (end_date >= start_date)
);
create index if not exists tasks_owner_idx on public.tasks (owner_id, closed_at);
create index if not exists tasks_assignee_idx on public.tasks (assignee_id, closed_at);

create table if not exists public.task_reports (
  id             uuid primary key default gen_random_uuid(),
  task_id        uuid not null references public.tasks (id) on delete cascade,
  report_date    date not null,
  did            boolean not null default true,
  skip_reason    text not null default '' check (char_length(skip_reason) <= 200),
  total_q        int check (total_q between 0 and 200),
  correct_q      int check (correct_q between 0 and 200),
  independent_q  int check (independent_q between 0 and 200),
  hinted_q       int check (hinted_q between 0 and 200),
  shown_q        int check (shown_q between 0 and 200),
  comment        text not null default '' check (char_length(comment) <= 1000),
  photos         text[] not null default '{}',
  author_id      uuid not null references auth.users (id) on delete cascade,
  owner_seen_at  timestamptz,
  digest_pushed_at timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (task_id, report_date)
);
create index if not exists task_reports_task_idx on public.task_reports (task_id, report_date);

-- 排進行事曆的行程連回交辦
alter table public.events add column if not exists task_id uuid references public.tasks (id) on delete set null;

alter table public.tasks enable row level security;
alter table public.task_reports enable row level security;

-- 讀：老闆、被交辦的人
drop policy if exists tasks_select on public.tasks;
create policy tasks_select on public.tasks
  for select to authenticated
  using (owner_id = auth.uid() or assignee_id = auth.uid());

-- 寫：只有老闆（對方的狀態、回報走伺服器）
drop policy if exists tasks_insert on public.tasks;
create policy tasks_insert on public.tasks
  for insert to authenticated
  with check (
    owner_id = auth.uid()
    and exists (
      select 1 from public.contacts c
      where c.id = contact_id and c.owner_id = auth.uid()
        and assignee_id in (c.teacher_user_id, c.staff_user_id)
    )
    and (calendar_id is null or exists (
      select 1 from public.calendars k where k.id = calendar_id and k.owner_id = auth.uid()
    ))
  );

drop policy if exists tasks_update on public.tasks;
create policy tasks_update on public.tasks
  for update to authenticated
  using (owner_id = auth.uid())
  with check (
    owner_id = auth.uid()
    and exists (
      select 1 from public.contacts c
      where c.id = contact_id and c.owner_id = auth.uid()
        and assignee_id in (c.teacher_user_id, c.staff_user_id)
    )
    and (calendar_id is null or exists (
      select 1 from public.calendars k where k.id = calendar_id and k.owner_id = auth.uid()
    ))
  );

drop policy if exists tasks_delete on public.tasks;
create policy tasks_delete on public.tasks
  for delete to authenticated
  using (owner_id = auth.uid());

drop policy if exists task_reports_select on public.task_reports;
create policy task_reports_select on public.task_reports
  for select to authenticated
  using (exists (
    select 1 from public.tasks t
    where t.id = task_id and (t.owner_id = auth.uid() or t.assignee_id = auth.uid())
  ));

-- 老闆標「看過了」
drop policy if exists task_reports_owner_update on public.task_reports;
create policy task_reports_owner_update on public.task_reports
  for update to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id and t.owner_id = auth.uid()))
  with check (exists (select 1 from public.tasks t where t.id = task_id and t.owner_id = auth.uid()));

-- 照片：tutor-files 的 t/<交辦 id>/<檔名>；老闆、被交辦的人可看、可傳
create or replace function public.tutor_file_access(p_name text, p_write boolean)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  head text := split_part(p_name, '/', 1);
  id text := split_part(p_name, '/', 2);
begin
  if id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  if head = 'r' then
    return case when p_write then public.can_comment_tutor_report(id::uuid)
                else public.can_view_tutor_report(id::uuid) end;
  elsif head = 's' then
    return public.can_edit_tutor_schedule(id::uuid);
  elsif head = 'c' then
    return exists (
      select 1 from public.classrooms k
      -- 不能寫 k.id = id：變數 id 跟欄位 id 同名，執行時會報「id is ambiguous」
      where k.id = split_part(p_name, '/', 2)::uuid and public.can_edit_classrooms(k.owner_id)
    );
  elsif head = 'n' then
    return case when p_write then public.can_note_event(id::uuid) or public.is_event_teacher(id::uuid)
                else public.can_view_event(id::uuid) or public.is_event_teacher(id::uuid) end;
  elsif head = 't' then
    return exists (
      select 1 from public.tasks t
      where t.id = split_part(p_name, '/', 2)::uuid
        and (t.owner_id = auth.uid() or t.assignee_id = auth.uid())
    );
  end if;
  return false;
end;
$$;
revoke all on function public.tutor_file_access(text, boolean) from public, anon;
grant execute on function public.tutor_file_access(text, boolean) to authenticated;

notify pgrst, 'reload schema';
