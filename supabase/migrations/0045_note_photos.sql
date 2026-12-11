-- ============================================================
-- 0045 老師回饋附照片（聯絡簿、作業）＋聯絡簿對照作業（老闆 12/10）
--   1. event_notes.photos：照片路徑（tutor-files bucket 的 n/<行程 id>/<檔名>）
--   2. tutor_file_access 加 n/ 資料夾：
--        看＝看得到那個行程（或是那堂課的老師）；傳／刪＝能在那個行程寫回饋
--      r／s／c 三種路徑的判斷照舊（0024、0040）。
-- spec：docs/specs/老師回饋-交接清單與週整理.md
-- ============================================================

alter table public.event_notes
  add column if not exists photos text[] not null default '{}';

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
  end if;
  return false;
end;
$$;
revoke all on function public.tutor_file_access(text, boolean) from public, anon;
grant execute on function public.tutor_file_access(text, boolean) to authenticated;

notify pgrst, 'reload schema';
