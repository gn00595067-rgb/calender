-- ============================================================
-- 0042 分享身分「用車預約」（booker）：公司財務人員自己預約司機
--   只讀／改／刪自己登錄的（而且一定要需要司機）；其他行程、人物、費用全部讀不到；
--   衝突只比對司機的趟次（driver_busy，只回時段）。乘客姓名另存 driver_passenger。
-- spec：docs/specs/用車預約-財務人員.md
-- ============================================================

-- 1) 新身分 booker
alter table public.calendar_shares drop constraint if exists calendar_shares_role_check;
alter table public.calendar_shares
  add constraint calendar_shares_role_check
  check (role in ('editor','contributor','viewer','scheduler','freebusy','booker'));

-- 2) 看得到行程內容：只看空檔、用車預約都不算
create or replace function public.has_calendar_access(cal uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.calendar_role(cal), 'freebusy') not in ('freebusy', 'booker');
$$;

-- 分類名稱、顏色：用車預約的人也要看得到（預約存到哪個分類）
drop policy if exists calendars_select on public.calendars;
create policy calendars_select on public.calendars
  for select to authenticated
  using (public.has_calendar_access(id) or public.calendar_role(id) in ('freebusy', 'booker'));

-- 3) 乘客姓名（沒有主角時顯示在司機頁，例如公司財務人員）
alter table public.events
  add column if not exists driver_passenger text
  check (driver_passenger is null or char_length(driver_passenger) <= 60);

-- 4) 行程：用車預約的人只碰自己登錄的、需要司機的（跟原本的 policy 是「或」的關係）
drop policy if exists events_booker_select on public.events;
create policy events_booker_select on public.events
  for select to authenticated
  using (public.calendar_role(calendar_id) = 'booker' and creator_id = auth.uid());

drop policy if exists events_booker_insert on public.events;
create policy events_booker_insert on public.events
  for insert to authenticated
  with check (
    public.calendar_role(calendar_id) = 'booker'
    and creator_id = auth.uid()
    and needs_driver
  );

drop policy if exists events_booker_update on public.events;
create policy events_booker_update on public.events
  for update to authenticated
  using (public.calendar_role(calendar_id) = 'booker' and creator_id = auth.uid())
  with check (
    public.calendar_role(calendar_id) = 'booker'
    and creator_id = auth.uid()
    and needs_driver
  );

drop policy if exists events_booker_delete on public.events;
create policy events_booker_delete on public.events
  for delete to authenticated
  using (public.calendar_role(calendar_id) = 'booker' and creator_id = auth.uid());

-- 5) 司機忙碌時段：分享「用車預約」給我的人，他所有分類裡需要司機的行程，只回時段
create or replace function public.driver_busy(p_from timestamptz, p_to timestamptz)
returns table (
  id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  all_day boolean,
  driver_trip text,
  driver_pickup_minutes integer,
  is_mine boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with owners as (
    select distinct k.owner_id
    from public.calendar_shares s
    join public.calendars k on k.id = s.calendar_id
    where s.member_id = auth.uid() and s.role = 'booker'
  )
  select e.id, e.starts_at, e.ends_at, e.all_day, e.driver_trip, e.driver_pickup_minutes,
         e.creator_id = auth.uid()
  from public.events e
  join public.calendars c on c.id = e.calendar_id
  where c.owner_id in (select owner_id from owners)
    and coalesce(e.needs_driver, false)
    and p_to > p_from
    and p_to - p_from <= interval '62 days'
    -- 車程最多 10 小時，前後放寬再由前端精算
    and e.starts_at < p_to + interval '10 hours'
    and e.ends_at > p_from - interval '10 hours'
  order by e.starts_at;
$$;
revoke all on function public.driver_busy(timestamptz, timestamptz) from public, anon;
grant execute on function public.driver_busy(timestamptz, timestamptz) to authenticated;

-- 6) 不含錢的人物資料：「分享給我的人的家人」不給只看空檔、用車預約的人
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
        where ec.contact_id = c.id and public.has_calendar_access(e.calendar_id)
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

-- 7) 被邀請為「用車預約」的人跟老師、只看空檔一樣，不建預設 4 個行事曆
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  v_name := coalesce(
    nullif(new.raw_user_meta_data ->> 'display_name', ''),
    split_part(new.email, '@', 1),
    '使用者'
  );

  insert into public.profiles (id, email, display_name)
  values (new.id, coalesce(new.email, ''), v_name)
  on conflict (id) do nothing;

  if not exists (
    select 1 from public.calendar_shares
    where lower(invited_email) = lower(coalesce(new.email, ''))
      and role in ('scheduler', 'freebusy', 'booker')
  ) then
    insert into public.calendars (owner_id, name, kind, color, position)
    values
      (new.id, '本人', 'self',    '#2563EB', 0),
      (new.id, '小孩', 'child',   '#16A34A', 1),
      (new.id, '公事', 'work',    '#9333EA', 2),
      (new.id, '私事', 'private', '#EA580C', 3);
  end if;

  update public.calendar_shares
  set member_id = new.id
  where lower(invited_email) = lower(coalesce(new.email, '')) and member_id is null;

  return new;
end;
$$;

-- 8) 司機自己的 App：沒有主角時顯示乘客姓名（公司財務人員），不寫「本人」
create or replace function public.driver_trips(p_from timestamptz, p_to timestamptz)
returns table (
  event_id uuid,
  title text,
  location text,
  starts_at timestamptz,
  ends_at timestamptz,
  all_day boolean,
  driver_trip text,
  driver_pickup_minutes int,
  driver_pickup_location text,
  driver_dropoff_location text,
  driver_note text,
  subject_names text[]
)
language sql
stable
security definer
set search_path = public
as $$
  with owners as (
    select owner_id from public.contacts where driver_user_id = auth.uid()
  ),
  cals as (
    select c.id from public.calendars c where c.owner_id in (select owner_id from owners)
    union
    select s.calendar_id from public.calendar_shares s where s.member_id in (select owner_id from owners)
  )
  select
    e.id,
    ''::text,
    e.location,
    e.starts_at,
    e.ends_at,
    e.all_day,
    e.driver_trip,
    e.driver_pickup_minutes,
    e.driver_pickup_location,
    e.driver_dropoff_location,
    e.driver_note,
    coalesce(
      (
        select array_agg(sc.name order by sc.name)
        from public.event_contacts s
        join public.contacts sc on sc.id = s.contact_id
        where s.event_id = e.id and s.role = 'subject'
      ),
      case when e.driver_passenger is not null then array[e.driver_passenger] end,
      '{}'
    )
  from public.events e
  where e.needs_driver
    and e.calendar_id in (select id from cals)
    and e.starts_at < p_to
    and e.ends_at > p_from
  order by e.starts_at;
$$;
revoke all on function public.driver_trips(timestamptz, timestamptz) from public, anon;
grant execute on function public.driver_trips(timestamptz, timestamptz) to authenticated;

notify pgrst, 'reload schema';
