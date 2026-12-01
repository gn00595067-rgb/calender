-- ============================================================
-- 0040 教室資料加照片（Phoenix 12/1：教室給的簡章、規則截圖）
--   沿用私有 bucket tutor-files，新增資料夾 c/<教室 id>/<檔名>：
--   看、傳、刪的權限都跟教室資料一樣（can_edit_classrooms，見 0033）。
--   只改 tutor_file_access，r／s 兩種路徑的判斷照舊。
-- spec：docs/specs/教室資料-照片.md
-- ============================================================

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
  end if;
  return false;
end;
$$;
revoke all on function public.tutor_file_access(text, boolean) from public, anon;
grant execute on function public.tutor_file_access(text, boolean) to authenticated;
