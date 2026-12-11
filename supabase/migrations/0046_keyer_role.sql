-- ============================================================
-- 0046 分享身分「代登行程」（keyer）：幫擁有者 key 行程，但看不到擁有者其他行程
--   12/11 同事：「我可以用這個帳號幫 Peggy 姐 key 她的行程嗎？但我不需要看到她所有行程」
--   → 直接新增到分享的分類（不用審核）；只看得到、改得到、刪得到自己登錄的（creator_id）；
--     主角／相關人物、標籤也只碰自己登錄的那幾筆；看不到費用（同老師）。
-- 跟「用車預約」（0042）同一套做法，差在不限需要司機。
-- ============================================================

-- 1) 新身分 keyer
alter table public.calendar_shares drop constraint if exists calendar_shares_role_check;
alter table public.calendar_shares
  add constraint calendar_shares_role_check
  check (role in ('editor','contributor','viewer','scheduler','freebusy','booker','keyer'));

-- 2) 看得到行程內容（整個分類）：只看空檔、用車預約、代登都不算
create or replace function public.has_calendar_access(cal uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.calendar_role(cal), 'freebusy') not in ('freebusy', 'booker', 'keyer');
$$;

-- 分類名稱、顏色：代登的人要看得到（存到哪個分類）
drop policy if exists calendars_select on public.calendars;
create policy calendars_select on public.calendars
  for select to authenticated
  using (
    public.has_calendar_access(id)
    or public.calendar_role(id) in ('freebusy', 'booker', 'keyer')
  );

-- 3) 代登：這一筆是不是我在「代登」分類裡登錄的
create or replace function public.is_keyed_by_me(ev uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.events e
    where e.id = ev
      and e.creator_id = auth.uid()
      and public.calendar_role(e.calendar_id) = 'keyer'
  );
$$;
revoke all on function public.is_keyed_by_me(uuid) from public, anon;
grant execute on function public.is_keyed_by_me(uuid) to authenticated;

-- 行程層級的看／改：加上「自己代登的那一筆」（主角、相關人物、標籤、回饋都靠這兩個函式）
create or replace function public.can_view_event(ev uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_calendar_access((select e.calendar_id from public.events e where e.id = ev))
      or public.is_keyed_by_me(ev);
$$;

create or replace function public.can_edit_event(ev uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.events e
    where e.id = ev
      and public.calendar_role(e.calendar_id) in ('owner','editor','scheduler')
  ) or public.is_keyed_by_me(ev);
$$;

-- 4) 行程：代登的人只碰自己登錄的（跟原本的 policy 是「或」的關係）
drop policy if exists events_keyer_select on public.events;
create policy events_keyer_select on public.events
  for select to authenticated
  using (public.calendar_role(calendar_id) = 'keyer' and creator_id = auth.uid());

drop policy if exists events_keyer_insert on public.events;
create policy events_keyer_insert on public.events
  for insert to authenticated
  with check (public.calendar_role(calendar_id) = 'keyer' and creator_id = auth.uid());

drop policy if exists events_keyer_update on public.events;
create policy events_keyer_update on public.events
  for update to authenticated
  using (public.calendar_role(calendar_id) = 'keyer' and creator_id = auth.uid())
  with check (public.calendar_role(calendar_id) = 'keyer' and creator_id = auth.uid());

drop policy if exists events_keyer_delete on public.events;
create policy events_keyer_delete on public.events
  for delete to authenticated
  using (public.calendar_role(calendar_id) = 'keyer' and creator_id = auth.uid());

-- 5) 不含錢的人物資料：自己代登那幾筆裡的人物也讀得到（家人照舊）
create or replace function public.shared_contacts(p_ids uuid[] default null)
returns table (
  id uuid, owner_id uuid, name text, role_label text, is_family boolean, is_self boolean,
  aliases text[], rules text, routine jsonb, gap_mode text
)
language sql stable security definer set search_path = public as $$
  select c.id, c.owner_id, c.name, c.role_label, c.is_family, c.is_self,
         c.aliases, c.rules, c.routine, c.gap_mode
  from public.contacts c
  where (p_ids is null or c.id = any(p_ids))
    and (
      c.owner_id = auth.uid()
      or exists (
        select 1 from public.event_contacts ec
        join public.events e on e.id = ec.event_id
        where ec.contact_id = c.id
          and (public.has_calendar_access(e.calendar_id)
               or (e.creator_id = auth.uid() and public.calendar_role(e.calendar_id) = 'keyer'))
      )
      or (c.is_family and exists (
        select 1 from public.calendar_shares s
        join public.calendars k on k.id = s.calendar_id
        where k.owner_id = c.owner_id and s.member_id = auth.uid()
          and s.role not in ('freebusy', 'booker')
      ))
    );
$$;
revoke all on function public.shared_contacts(uuid[]) from public, anon;
grant execute on function public.shared_contacts(uuid[]) to authenticated;

notify pgrst, 'reload schema';
