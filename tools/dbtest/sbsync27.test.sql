-- 0027 のテスト：メンテナンス中の判定と、予約ページの情報・予約の関数が断ること
do $$
declare sid uuid; slg text; info jsonb;
begin
  select id, slug into sid, slg from stores where web_booking_enabled and slug is not null limit 1;
  if sid is null then raise exception 'テスト用の店舗がありません'; end if;
  if sb_maintenance(sid) then raise exception '行が無いのにメンテナンス中'; end if;
  insert into sb_sync (store_id, enabled) values (sid, false);
  if sb_maintenance(sid) then raise exception 'オフなのにメンテナンス中'; end if;
  update sb_sync set enabled = true where store_id = sid;
  if not sb_maintenance(sid) then raise exception 'オンで一度もつながっていないのに受付中'; end if;
  if not (public_store_info(slg) ->> 'maintenance')::boolean then raise exception 'store_info に maintenance が出ない'; end if;
  begin
    perform public_create_booking(slg, gen_random_uuid(), now() + interval '2 days', 'テスト', 'テスト', '09000000000', 'a@example.com');
    raise exception '断られなかった';
  exception when others then if sqlerrm <> 'maintenance' then raise exception '期待 maintenance、実際 %', sqlerrm; end if; end;
  update sb_sync set last_ok_at = now() - interval '5 minutes' where store_id = sid;
  if sb_maintenance(sid) then raise exception '5分前につながったのにメンテナンス中'; end if;
  if (public_store_info(slg) ->> 'maintenance')::boolean then raise exception '受付中なのに maintenance=true'; end if;
  update sb_sync set last_ok_at = now() - interval '21 minutes' where store_id = sid;
  if not sb_maintenance(sid) then raise exception '21分前なのに受付中'; end if;
  delete from sb_sync where store_id = sid;
end $$;
select 'OK: 0027 メンテナンス中の判定・予約ページ・予約の関数' as result;
