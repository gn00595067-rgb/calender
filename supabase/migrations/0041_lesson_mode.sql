-- ============================================================
-- 0041 上課方式（Phoenix 12/2）：主角兩位以上時，可選「各別上」（各 1對1，時間平分）
--   null＝一起上（依人數自動，1對N）；'separate'＝各別上。
--   費用與上課時數報表都照這欄算。
-- spec：docs/specs/上課方式-一起上或各別上.md
-- ============================================================

alter table public.events
  add column if not exists lesson_mode text
  check (lesson_mode is null or lesson_mode = 'separate');

comment on column public.events.lesson_mode is
  '上課方式：null＝一起上（1對N）；separate＝各別上（每位主角各 1對1，時間平分）';
