-- ============================================================
-- 0044 老師回饋：學習項目＋交接清單（老闆 12/10）
--   老師寫一段回饋（或貼 LINE）→ AI 整理成：
--     學習（learn：科目＋做了什麼；talent：鋼琴、圍棋等才藝）
--     交接給家長（sign 聯絡簿要簽／bring 明早出門前提醒／care 請關心／done 已轉交）
--   家長勾「知道了」；隔天早上推播出門前要帶的；週日晚上推本週整理。
-- spec：docs/specs/老師回饋-交接清單與週整理.md
-- ============================================================

create table if not exists public.note_items (
  id                 uuid primary key default gen_random_uuid(),
  note_id            uuid not null references public.event_notes (id) on delete cascade,
  event_id           uuid not null references public.events (id) on delete cascade,
  kind               text not null check (kind in ('learn','talent','sign','bring','care','done')),
  -- 哪個小孩；null＝兩個（全部）都有
  student_contact_id uuid references public.contacts (id) on delete set null,
  -- 科目／才藝（國語、數學、鋼琴…）；交接項目可空
  subject            text not null default '' check (char_length(subject) <= 40),
  content            text not null check (char_length(content) between 1 and 500),
  -- 學習＝上課那天；bring＝要提醒的那天（預設隔天）；其他＝上課那天（台北日期）
  item_date          date not null,
  weekend_check      boolean not null default false,
  position           int  not null default 0,
  acked_at           timestamptz,
  acked_by           uuid references public.profiles (id) on delete set null,
  -- 早上出門前提醒已推（bring）
  reminded_at        timestamptz,
  created_at         timestamptz not null default now()
);
create index if not exists note_items_note_idx on public.note_items (note_id, position);
create index if not exists note_items_date_idx on public.note_items (item_date, kind);

alter table public.note_items enable row level security;

-- 讀：看得到那則回饋的人（看得到行程，或自己寫的）
drop policy if exists note_items_select on public.note_items;
create policy note_items_select on public.note_items
  for select to authenticated
  using (exists (
    select 1 from public.event_notes n
    where n.id = note_id
      and (public.can_view_event(n.event_id) or n.author_id = auth.uid())
  ));

-- 新增／刪除：只有回饋作者；event_id 必須是那則回饋的行程
drop policy if exists note_items_insert on public.note_items;
create policy note_items_insert on public.note_items
  for insert to authenticated
  with check (exists (
    select 1 from public.event_notes n
    where n.id = note_id and n.author_id = auth.uid() and n.event_id = note_items.event_id
  ) and acked_at is null and reminded_at is null);

drop policy if exists note_items_delete on public.note_items;
create policy note_items_delete on public.note_items
  for delete to authenticated
  using (exists (
    select 1 from public.event_notes n
    where n.id = note_id and n.author_id = auth.uid()
  ));

-- 家長勾「知道了／已簽／已提醒」：只有分類擁有者、編輯者（老師不能替家長勾）
create or replace function public.ack_note_item(p_id uuid, p_ack boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  ok boolean;
begin
  select public.calendar_role(e.calendar_id) in ('owner','editor') into ok
  from public.note_items i join public.events e on e.id = i.event_id
  where i.id = p_id;
  if not coalesce(ok, false) then
    return false;
  end if;
  update public.note_items
     set acked_at = case when p_ack then now() else null end,
         acked_by = case when p_ack then auth.uid() else null end
   where id = p_id;
  return true;
end;
$$;
revoke all on function public.ack_note_item(uuid, boolean) from public, anon;
grant execute on function public.ack_note_item(uuid, boolean) to authenticated;

-- 週日晚上「本週整理」推播：一人一週一次
create table if not exists public.weekly_digest_pushes (
  user_id    uuid not null references auth.users (id) on delete cascade,
  week_start date not null,
  sent_at    timestamptz not null default now(),
  primary key (user_id, week_start)
);
alter table public.weekly_digest_pushes enable row level security;
-- 只給排程（service role）用，不開放給一般使用者

notify pgrst, 'reload schema';
