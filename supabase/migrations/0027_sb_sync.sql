-- 0027：サロンボード（HPB）への自動反映の状態と、つながらない間の「メンテナンス中」（2026-12-21 増美さんの決定）
-- 決まったこと：
--  1) sb_sync：店舗ごとの自動反映のオン/オフと、職場PCのプログラムからの最後の「つながっています」の時刻。
--     オンで、かつ stale_minutes（既定20分）より長く「つながっています」が来ていなければ、その店のネット予約（LINE・Web）は「メンテナンス中」。
--     ・時刻で決まるので、プログラムやPCが止まっても自動でメンテナンス中になる（止める処理が要らない）。つながり直せば自動で再開
--     ・HPBからの取り込み（メール）は止めない。台帳への手入力も止めない
--  2) sb_blocks：サロンボードに入れた「予定」（枠ふさぎ）の控え。どの予約のために、どの担当・日・時間をふさいだか
--  3) public_store_info に 'maintenance' を足す。public_create_booking・service_create_booking はメンテナンス中なら 'maintenance' で断る
-- ※必ず 0026 の後に流すこと。何度流しても同じ。オンにするまで（sb_sync の行が無い・enabled=false）は今までと同じ動き。
-- ※0027 のあとで 0026 を流し直すと、予約の関数が 0026 の内容（メンテナンス中の確認なし）に戻ります。そのときは 0027 をもう一度流してください。
-- ※表はサービスキー（サーバ）だけが書く。見るのは owner・manager。

begin;

do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'web_booking_line_only') then
    raise exception '0026 が流れていません。先に 0026_line_only_booking.sql を流してから、もう一度 0027 を流してください（DBは何も変わっていません）';
  end if;
end $$;

create table if not exists sb_sync (
  store_id uuid primary key references stores(id) on delete cascade,
  enabled boolean not null default false,
  stale_minutes int not null default 20 check (stale_minutes between 5 and 180),
  last_ok_at timestamptz,          -- サロンボードにログインできていて、反映が最後まで終わった時刻
  last_seen_at timestamptz,        -- プログラムから最後に連絡が来た時刻（失敗の連絡も含む）
  last_status text,                -- ok / login_required / captcha / error など
  last_error text,
  updated_at timestamptz not null default now()
);
create table if not exists sb_blocks (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  booking_id uuid not null,
  sb_staff text not null,          -- サロンボードの担当名（HPB対応表の名前）
  date date not null,
  start_hm text not null check (start_hm ~ '^[0-2][0-9]:[0-5][0-9]$'),
  end_hm text not null check (end_hm ~ '^[0-2][0-9]:[0-5][0-9]$'),
  written_at timestamptz not null default now(),
  removed_at timestamptz
);
create unique index if not exists sb_blocks_live_key on sb_blocks (booking_id) where removed_at is null;
create index if not exists sb_blocks_store_idx on sb_blocks (store_id, date);

alter table sb_sync enable row level security;
alter table sb_blocks enable row level security;
drop policy if exists sb_sync_sel on sb_sync;
drop policy if exists sb_blocks_sel on sb_blocks;
create policy sb_sync_sel on sb_sync for select using (is_store_admin(store_id));
create policy sb_blocks_sel on sb_blocks for select using (is_store_admin(store_id));
revoke all on sb_sync, sb_blocks from anon, authenticated;
grant select on sb_sync, sb_blocks to authenticated;
grant all on sb_sync, sb_blocks to service_role;

-- メンテナンス中か（オンで、しばらく「つながっています」が来ていない）
create or replace function sb_maintenance(p_store uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select enabled and (last_ok_at is null or last_ok_at < now() - make_interval(mins => stale_minutes)) from sb_sync where store_id = p_store), false)
$$;
revoke all on function sb_maintenance(uuid) from public;
grant execute on function sb_maintenance(uuid) to anon, authenticated, service_role;

-- 予約ページに返す店舗の情報（0026 と同じ内容＋maintenance）
create or replace function public_store_info(p_slug text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('slug', slug, 'name', name, 'name_en', name_en, 'business_type', business_type, 'phone', phone, 'address', address,
    'logo_url', logo_url, 'photo_url', photo_url, 'web_message', web_message, 'cancel_policy', cancel_policy,
    'cancel_deadline_days', cancel_deadline_days, 'cancel_deadline_time', to_char(cancel_deadline_time, 'HH24:MI'),
    'booking_horizon_days', booking_horizon_days, 'slot_minutes', slot_minutes, 'intake_questions', intake_questions,
    'today', to_char((now() at time zone coalesce(timezone, 'Asia/Tokyo'))::date, 'YYYY-MM-DD'),
    'line_only', web_booking_line_only,
    'maintenance', sb_maintenance(id))   -- ★0027
  from stores where slug = lower(btrim(p_slug)) and web_booking_enabled
$$;
revoke all on function public_store_info(text) from public;
grant execute on function public_store_info(text) to anon, authenticated;

-- ブラウザのネット予約（anon）：0026 と同じ＋メンテナンス中は断る
create or replace function public_create_booking(
  p_slug text, p_menu uuid, p_start timestamptz, p_name text, p_kana text, p_phone text, p_email text,
  p_intake jsonb default '[]'::jsonb, p_coupon uuid default null, p_code text default null, p_staff uuid default null, p_lang text default 'ja',
  p_options uuid[] default null
) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from stores where slug = lower(btrim(p_slug)) and web_booking_enabled and sb_maintenance(id)) then raise exception 'maintenance'; end if;   -- ★0027
  if exists (select 1 from stores where slug = lower(btrim(p_slug)) and web_booking_enabled and web_booking_line_only) then
    raise exception 'line_only';
  end if;
  return _create_booking_impl(p_slug, p_menu, p_start, p_name, p_kana, p_phone, p_email, p_intake, p_coupon, p_code, p_staff, p_lang, p_options, null, null);
end $$;
revoke all on function public_create_booking(text, uuid, timestamptz, text, text, text, text, jsonb, uuid, text, uuid, text, uuid[]) from public;
grant execute on function public_create_booking(text, uuid, timestamptz, text, text, text, text, jsonb, uuid, text, uuid, text, uuid[]) to anon, authenticated;

-- LINEの中の予約（サーバ）：0022 と同じ＋メンテナンス中は断る
create or replace function service_create_booking(
  p_slug text, p_menu uuid, p_start timestamptz, p_name text, p_kana text, p_phone text, p_email text,
  p_intake jsonb, p_coupon uuid, p_code text, p_staff uuid, p_lang text, p_options uuid[],
  p_line_user_id text, p_line_display_name text default null
) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
begin
  if current_user <> 'service_role' then raise exception 'forbidden'; end if;
  if p_line_user_id is null or p_line_user_id !~ '^U[0-9a-f]{32}$' then raise exception 'invalid_line_user'; end if;
  if exists (select 1 from stores where slug = lower(btrim(p_slug)) and web_booking_enabled and sb_maintenance(id)) then raise exception 'maintenance'; end if;   -- ★0027
  return _create_booking_impl(p_slug, p_menu, p_start, p_name, p_kana, p_phone, p_email, coalesce(p_intake, '[]'::jsonb), p_coupon, p_code, p_staff, coalesce(p_lang, 'ja'), p_options, p_line_user_id, p_line_display_name);
end $$;
revoke all on function service_create_booking(text, uuid, timestamptz, text, text, text, text, jsonb, uuid, text, uuid, text, uuid[], text, text) from public, anon, authenticated;
grant execute on function service_create_booking(text, uuid, timestamptz, text, text, text, text, jsonb, uuid, text, uuid, text, uuid[], text, text) to service_role;

notify pgrst, 'reload schema';
commit;

select '0027 OK：サロンボード自動反映の状態（sb_sync・sb_blocks）と、つながらない間のメンテナンス中を追加。オンの店舗 '
       || coalesce((select string_agg(s.name, '・') from sb_sync y join stores s on s.id = y.store_id where y.enabled), '（なし＝今までと同じ動き）') as result;
