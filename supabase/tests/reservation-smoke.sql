-- Run as the project administrator after applying the schema.
-- Uses only fresh fixture IDs, never real item/guest IDs; every write rolls back.
begin;
set local role service_role;
do $$
declare
  fixture_id text:='smoke-'||gen_random_uuid()::text;
  guest_a text:=gen_random_uuid()::text;
  guest_b text:=gen_random_uuid()::text;
  cancel_hash text:='smoke-cancel-'||gen_random_uuid()::text;
  result jsonb;
  public_item jsonb;
begin
  result:=public.wishlist_save_item(jsonb_build_object(
    'id',fixture_id,'title','Disposable smoke fixture','category','Smoke fixture',
    'source_url','https://example.test/fixture','image_style','cutout',
    'image_crop',jsonb_build_object('x',0.1,'y',0.1,'width',0.8,'height',0.8),
    'price_exact',1299,'desired_quantity',1
  ),true);
  if result->>'ok' is distinct from 'true' then raise exception 'Fixture creation failed'; end if;

  result:=public.wishlist_reserve(fixture_id,guest_a,1,cancel_hash);
  if result->>'ok' is distinct from 'true' then raise exception 'First reservation failed'; end if;
  result:=public.wishlist_reserve(fixture_id,guest_b,1,'smoke-other-'||gen_random_uuid()::text);
  if result->>'code' is distinct from 'RESERVATION_CONFLICT' then raise exception 'Capacity check failed'; end if;

  result:=public.wishlist_purchase(fixture_id,guest_a);
  if result->'reservation'->>'status' is distinct from 'purchased' then raise exception 'Purchase state failed'; end if;
  select value into public_item from jsonb_array_elements(public.wishlist_public_items(guest_a)) where value->>'id'=fixture_id;
  if (public_item->>'reserved_quantity')::integer is distinct from 1 or (public_item->>'purchased_quantity')::integer is distinct from 1 or (public_item->>'mine_status_rank')::integer is distinct from 2 then
    raise exception 'Guest reservation aggregates failed';
  end if;

  result:=public.wishlist_lifecycle(fixture_id,'changed_mind',false);
  if result->>'code' is distinct from 'RESERVATION_CONFLICT' then raise exception 'Owner reservation warning failed'; end if;
  result:=public.wishlist_cancel(fixture_id,guest_b,null);
  if result->>'code' is distinct from 'NOT_FOUND' then raise exception 'Another guest could cancel fixture'; end if;
  result:=public.wishlist_cancel(null,null,cancel_hash);
  if result->>'ok' is distinct from 'true' then raise exception 'Cancellation capability failed'; end if;
  if exists(select 1 from public.wishlist_reservations where item_id=fixture_id) then raise exception 'Cancelled fixture reservation remains'; end if;

  result:=public.wishlist_reserve(fixture_id,guest_a,1,'smoke-again-'||gen_random_uuid()::text);
  if result->>'ok' is distinct from 'true' then raise exception 'Re-reservation failed'; end if;
  result:=public.wishlist_lifecycle(fixture_id,'received',false);
  if result->'item'->>'lifecycle' is distinct from 'received' then raise exception 'Received lifecycle failed'; end if;
  if exists(select 1 from public.wishlist_reservations where item_id=fixture_id) then raise exception 'Received fixture reservation remains'; end if;

  result:=public.wishlist_lifecycle(fixture_id,'restore',false);
  if result->'item'->>'lifecycle' is distinct from 'active' then raise exception 'Restore lifecycle failed'; end if;
  result:=public.wishlist_save_item(jsonb_build_object('id',fixture_id,'image_crop',null),false);
  if result->'item'->'image_crop' is distinct from 'null'::jsonb then raise exception 'Crop clearing failed'; end if;

  if exists(
    select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in ('wishlist_items','wishlist_reservations','wishlist_events','wishlist_settings','wishlist_access_attempts')
      and (not c.relrowsecurity or has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'))
  ) then raise exception 'Private table permission check failed'; end if;
  if exists(
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname like 'wishlist\_%' escape '\'
      and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE') or not has_function_privilege('service_role',p.oid,'EXECUTE'))
  ) then raise exception 'Private RPC permission check failed'; end if;
end $$;
rollback;
select 'Disposable fixture transaction completed and rolled back' as smoke_result;
