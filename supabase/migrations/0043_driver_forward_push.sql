-- ============================================================
-- 0043 「這趟可以傳給司機了」推播（Peggy 12/7）
--   每一趟上車前 2 小時推播給行事曆擁有者，點開就是可直接轉給司機的一句話。
--   去程、回程各一個「已推」旗標；改了時間或接送設定會清空，重新推。
-- spec：docs/specs/司機-一趟一趟傳.md
-- ============================================================

alter table public.events
  add column if not exists driver_to_push_sent_at timestamptz,
  add column if not exists driver_from_push_sent_at timestamptz;

comment on column public.events.driver_to_push_sent_at is '去程「可以傳給司機了」推播已送出時間';
comment on column public.events.driver_from_push_sent_at is '回程「可以傳給司機了」推播已送出時間';
