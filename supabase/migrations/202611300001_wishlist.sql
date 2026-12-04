-- Schema only: no catalog, email addresses, or secret values.
create table if not exists public.wishlist_items (
  id text primary key,
  title text not null check(length(trim(title)) between 1 and 240),
  brand text, description text,
  category text not null check(length(trim(category)) between 1 and 100),
  source_url text not null, image_url text, image_storage_path text,
  image_style text not null default 'organic' check(image_style in ('cutout','organic')),
  image_zoom numeric(4,3) not null default 1.45 check(image_zoom between 1.3 and 1.5),
  image_position text not null default '50% 50%' check(image_position ~ '^(100|[0-9]{1,2})% (100|[0-9]{1,2})%$'),
  -- Normalized source-image crop. Null retains the whole source image.
  image_crop jsonb check(image_crop is null or case when
    jsonb_typeof(image_crop)='object' and
    jsonb_typeof(image_crop->'x')='number' and jsonb_typeof(image_crop->'y')='number' and
    jsonb_typeof(image_crop->'width')='number' and jsonb_typeof(image_crop->'height')='number'
    then (image_crop->>'x')::numeric between 0 and 1 and (image_crop->>'y')::numeric between 0 and 1 and
      (image_crop->>'width')::numeric>0 and (image_crop->>'width')::numeric<=1 and
      (image_crop->>'height')::numeric>0 and (image_crop->>'height')::numeric<=1 and
      (image_crop->>'x')::numeric+(image_crop->>'width')::numeric<=1.00001 and
      (image_crop->>'y')::numeric+(image_crop->>'height')::numeric<=1.00001
    else false end),
  price_exact numeric(14,2) check(price_exact >= 0),
  price_note text default null check(length(price_note)<=240),
  currency text not null default 'RUB' check(currency='RUB'),
  size text, color text, variant text,
  desired_quantity integer not null default 1 check(desired_quantity between 1 and 100),
  priority integer not null default 0 check(priority between 0 and 5),
  allow_alternatives boolean not null default false,
  lifecycle text not null default 'active' check(lifecycle in ('active','received','changed_mind','self_bought')),
  card_size text not null default 'standard' check(card_size in ('standard','feature','postcard')),
  sort_order bigint not null default 0, price_checked_at bigint,
  created_at bigint not null default floor(extract(epoch from now()))::bigint,
  updated_at bigint not null default floor(extract(epoch from now()))::bigint
);
create index if not exists wishlist_items_lifecycle_sort on public.wishlist_items(lifecycle,sort_order,id);
create table if not exists public.wishlist_reservations (
  id text primary key default gen_random_uuid()::text,
  item_id text not null references public.wishlist_items(id) on delete cascade,
  guest_id text not null, quantity integer not null check(quantity between 1 and 100),
  status text not null default 'reserved' check(status in ('reserved','purchased')),
  email_cipher text, email_iv text, cancel_token_hash text not null unique,
  created_at bigint not null default floor(extract(epoch from now()))::bigint,
  updated_at bigint not null default floor(extract(epoch from now()))::bigint,
  purchased_at bigint, unique(item_id,guest_id)
);
create index if not exists wishlist_reservations_item_status on public.wishlist_reservations(item_id,status);
create table if not exists public.wishlist_events (
  id text primary key default gen_random_uuid()::text,
  event_type text not null, item_id text, reservation_id text,
  actor_type text not null check(actor_type in ('guest','owner','system')),
  metadata jsonb, created_at bigint not null default floor(extract(epoch from now()))::bigint
);
create index if not exists wishlist_events_type_created on public.wishlist_events(event_type,created_at);
create table if not exists public.wishlist_settings (
  key text primary key, value text not null,
  updated_at bigint not null default floor(extract(epoch from now()))::bigint
);
create table if not exists public.wishlist_access_attempts (
  bucket text primary key, count integer not null default 0, window_started_at bigint not null,
  updated_at bigint not null default floor(extract(epoch from now()))::bigint
);
insert into public.wishlist_settings(key,value) values('guest_access_generation','1') on conflict do nothing;

-- Parent-row locking serializes reservation capacity and lifecycle transitions.
create or replace function public.wishlist_reserve(p_item_id text,p_guest_id text,p_quantity integer,p_cancel_token_hash text,p_email_cipher text default null,p_email_iv text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i wishlist_items%rowtype; r wishlist_reservations%rowtype; taken integer;
begin
  if p_quantity is null or p_quantity not between 1 and 100 or nullif(p_guest_id,'') is null or nullif(p_cancel_token_hash,'') is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  select * into i from wishlist_items where id=p_item_id for update;
  if not found or i.lifecycle<>'active' then return jsonb_build_object('ok',false,'code','RESERVATION_CONFLICT'); end if;
  if exists(select 1 from wishlist_reservations where item_id=p_item_id and guest_id=p_guest_id) then return jsonb_build_object('ok',false,'code','RESERVATION_CONFLICT'); end if;
  select coalesce(sum(quantity),0)::integer into taken from wishlist_reservations where item_id=p_item_id;
  if p_quantity>i.desired_quantity-taken then return jsonb_build_object('ok',false,'code','RESERVATION_CONFLICT'); end if;
  insert into wishlist_reservations(item_id,guest_id,quantity,cancel_token_hash,email_cipher,email_iv) values(p_item_id,p_guest_id,p_quantity,p_cancel_token_hash,p_email_cipher,p_email_iv) returning * into r;
  insert into wishlist_events(event_type,item_id,reservation_id,actor_type,metadata) values('reserved',p_item_id,r.id,'guest',jsonb_build_object('quantity',p_quantity,'emailProvided',p_email_cipher is not null));
  return jsonb_build_object('ok',true,'reservation',jsonb_build_object('id',r.id,'itemId',r.item_id,'quantity',r.quantity,'status',r.status),'title',i.title);
end $$;

create or replace function public.wishlist_purchase(p_item_id text,p_guest_id text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i wishlist_items%rowtype; r wishlist_reservations%rowtype;
begin
  select * into i from wishlist_items where id=p_item_id for update;
  if not found or i.lifecycle<>'active' then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
  select * into r from wishlist_reservations where item_id=p_item_id and guest_id=p_guest_id for update;
  if not found then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
  if r.status='reserved' then
    update wishlist_reservations set status='purchased',purchased_at=floor(extract(epoch from now()))::bigint,updated_at=floor(extract(epoch from now()))::bigint where id=r.id returning * into r;
    insert into wishlist_events(event_type,item_id,reservation_id,actor_type,metadata) values('marked_purchased',r.item_id,r.id,'guest',jsonb_build_object('quantity',r.quantity));
  end if;
  return jsonb_build_object('ok',true,'reservation',jsonb_build_object('id',r.id,'itemId',r.item_id,'quantity',r.quantity,'status',r.status));
end $$;

create or replace function public.wishlist_cancel(p_item_id text default null,p_guest_id text default null,p_token_hash text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r wishlist_reservations%rowtype;
begin
  if nullif(p_token_hash,'') is not null then select * into r from wishlist_reservations where cancel_token_hash=p_token_hash;
  elsif nullif(p_guest_id,'') is not null and nullif(p_item_id,'') is not null then select * into r from wishlist_reservations where item_id=p_item_id and guest_id=p_guest_id;
  else return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  if not found then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
  perform 1 from wishlist_items where id=r.item_id for update;
  delete from wishlist_reservations where id=r.id returning * into r;
  if not found then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
  insert into wishlist_events(event_type,item_id,reservation_id,actor_type,metadata) values('reservation_cancelled',r.item_id,r.id,'guest',jsonb_build_object('quantity',r.quantity,'previousStatus',r.status));
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.wishlist_lifecycle(p_item_id text,p_action text,p_confirm boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i wishlist_items%rowtype; r wishlist_reservations%rowtype; target text;
begin
  select * into i from wishlist_items where id=p_item_id for update;
  if not found then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
  if p_action not in ('restore','received','changed_mind','self_bought') then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  target:=case when p_action='restore' then 'active' else p_action end;
  if i.lifecycle=target then return jsonb_build_object('ok',true,'unchanged',true,'item',to_jsonb(i)); end if;
  if p_action<>'restore' and i.lifecycle<>'active' then return jsonb_build_object('ok',false,'code','ITEM_CHANGED'); end if;
  if p_action in ('changed_mind','self_bought') and not p_confirm and exists(select 1 from wishlist_reservations where item_id=p_item_id) then return jsonb_build_object('ok',false,'code','RESERVATION_CONFLICT'); end if;
  update wishlist_items set lifecycle=target,updated_at=floor(extract(epoch from now()))::bigint where id=p_item_id returning * into i;
  if p_action<>'restore' then
    for r in delete from wishlist_reservations where item_id=p_item_id returning * loop
      insert into wishlist_events(event_type,item_id,reservation_id,actor_type,metadata) values(case when p_action='received' then 'reservation_fulfilled_by_owner' else 'reservation_cancelled_by_owner' end,p_item_id,r.id,'owner',jsonb_build_object('quantity',r.quantity,'ownerAction',p_action));
    end loop;
  end if;
  insert into wishlist_events(event_type,item_id,actor_type) values(case when p_action='restore' then 'restored' else p_action end,p_item_id,'owner');
  return jsonb_build_object('ok',true,'item',to_jsonb(i));
end $$;

create or replace function public.wishlist_save_item(p_item jsonb,p_create boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i wishlist_items%rowtype; v_id text:=p_item->>'id'; v_taken integer; old_price numeric;
begin
  if nullif(v_id,'') is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  if p_create then
    insert into wishlist_items(id,title,brand,description,category,source_url,image_url,image_storage_path,image_style,image_zoom,image_position,image_crop,price_exact,price_note,currency,size,color,variant,desired_quantity,priority,allow_alternatives,card_size,sort_order,price_checked_at)
      values(v_id,p_item->>'title',p_item->>'brand',p_item->>'description',p_item->>'category',p_item->>'source_url',p_item->>'image_url',p_item->>'image_storage_path',coalesce(p_item->>'image_style','organic'),coalesce((p_item->>'image_zoom')::numeric,1.45),coalesce(p_item->>'image_position','50% 50%'),nullif(p_item->'image_crop','null'::jsonb),(p_item->>'price_exact')::numeric,p_item->>'price_note','RUB',p_item->>'size',p_item->>'color',p_item->>'variant',coalesce((p_item->>'desired_quantity')::integer,1),coalesce((p_item->>'priority')::integer,0),coalesce((p_item->>'allow_alternatives')::boolean,false),coalesce(p_item->>'card_size','standard'),coalesce((p_item->>'sort_order')::bigint,0),(p_item->>'price_checked_at')::bigint) returning * into i;
  else
    select * into i from wishlist_items where id=v_id for update;
    if not found then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
    old_price:=i.price_exact;
    i:=jsonb_populate_record(i,p_item-array['id','created_at','updated_at','lifecycle']);
    if i.price_exact is distinct from old_price then i.price_checked_at:=case when i.price_exact is null then null else floor(extract(epoch from now()))::bigint end; end if;
    select coalesce(sum(quantity),0)::integer into v_taken from wishlist_reservations where item_id=v_id;
    if i.desired_quantity<v_taken then return jsonb_build_object('ok',false,'code','RESERVATION_CONFLICT'); end if;
    update wishlist_items set title=i.title,brand=i.brand,description=i.description,category=i.category,source_url=i.source_url,image_url=i.image_url,image_storage_path=i.image_storage_path,image_style=i.image_style,image_zoom=i.image_zoom,image_position=i.image_position,image_crop=i.image_crop,price_exact=i.price_exact,price_note=i.price_note,currency='RUB',size=i.size,color=i.color,variant=i.variant,desired_quantity=i.desired_quantity,priority=i.priority,allow_alternatives=i.allow_alternatives,card_size=i.card_size,sort_order=i.sort_order,price_checked_at=i.price_checked_at,updated_at=floor(extract(epoch from now()))::bigint where id=v_id returning * into i;
  end if;
  insert into wishlist_events(event_type,item_id,actor_type) values(case when p_create then 'published' else 'item_edited' end,v_id,'owner');
  return jsonb_build_object('ok',true,'item',to_jsonb(i));
end $$;

create or replace function public.wishlist_public_items(p_guest_id text)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(jsonb_agg(to_jsonb(i)||jsonb_build_object('reserved_quantity',coalesce(r.taken,0),'purchased_quantity',coalesce(r.bought,0),'mine_quantity',coalesce(r.mine,0),'mine_status_rank',coalesce(r.mine_rank,0)) order by i.sort_order,i.created_at,i.id),'[]'::jsonb)
  from wishlist_items i left join lateral (
    select sum(quantity) as taken,sum(quantity) filter(where status='purchased') as bought,sum(quantity) filter(where guest_id=p_guest_id) as mine,max(case when guest_id=p_guest_id and status='purchased' then 2 when guest_id=p_guest_id then 1 else 0 end) as mine_rank
    from wishlist_reservations where item_id=i.id
  ) r on true where i.lifecycle='active';
$$;

create or replace function public.wishlist_stats()
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object(
    'current',jsonb_build_object('activeItems',(select count(*) from wishlist_items where lifecycle='active'),'reservedUnits',(select coalesce(sum(quantity),0) from wishlist_reservations where status='reserved'),'purchasedUnits',(select coalesce(sum(quantity),0) from wishlist_reservations where status='purchased')),
    'allTime',jsonb_build_object('received',count(*) filter(where event_type='received'),'changedMind',count(*) filter(where event_type='changed_mind'),'boughtMyself',count(*) filter(where event_type='self_bought'),'reservations',coalesce(sum(case when event_type='reserved' then case when metadata->>'quantity' ~ '^[0-9]{1,6}$' then (metadata->>'quantity')::integer else 1 end else 0 end),0),'purchasedByGuests',coalesce(sum(case when event_type='marked_purchased' then case when metadata->>'quantity' ~ '^[0-9]{1,6}$' then (metadata->>'quantity')::integer else 1 end else 0 end),0),'cancellations',coalesce(sum(case when event_type in ('reservation_cancelled','reservation_cancelled_by_owner') then case when metadata->>'quantity' ~ '^[0-9]{1,6}$' then (metadata->>'quantity')::integer else 1 end else 0 end),0))) from wishlist_events;
$$;

create or replace function public.wishlist_access_attempt(p_bucket text,p_window bigint)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer;
begin
  delete from wishlist_access_attempts where updated_at<floor(extract(epoch from now()))::bigint-86400;
  insert into wishlist_access_attempts(bucket,count,window_started_at) values(p_bucket,1,p_window) on conflict(bucket) do update set count=wishlist_access_attempts.count+1,updated_at=floor(extract(epoch from now()))::bigint returning count into n;
  return n;
end $$;
create or replace function public.wishlist_set_access_code(p_hash text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare generation bigint;
begin
  insert into wishlist_settings(key,value) values('guest_access_generation','1') on conflict do nothing;
  select value::bigint into generation from wishlist_settings where key='guest_access_generation' for update;
  insert into wishlist_settings(key,value) values('guest_access_code',p_hash) on conflict(key) do update set value=excluded.value,updated_at=floor(extract(epoch from now()))::bigint;
  update wishlist_settings set value=(generation+1)::text,updated_at=floor(extract(epoch from now()))::bigint where key='guest_access_generation';
  insert into wishlist_events(event_type,actor_type) values('access_code_changed','owner');
  return jsonb_build_object('ok',true);
end $$;
create or replace function public.wishlist_update_price(p_item_id text,p_price numeric,p_checked_at bigint,p_price_note text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i wishlist_items%rowtype;
begin
  select * into i from wishlist_items where id=p_item_id for update;
  if not found or i.lifecycle<>'active' then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
  update wishlist_items set price_exact=p_price,price_note=p_price_note,currency='RUB',price_checked_at=p_checked_at,updated_at=p_checked_at where id=p_item_id;
  insert into wishlist_events(event_type,item_id,actor_type,metadata) values('price_updated',p_item_id,'system',jsonb_build_object('previous',i.price_exact,'current',p_price,'basis','current','currency','RUB','unit','offer','priceNote',p_price_note));
  return jsonb_build_object('ok',true);
end $$;

-- Initial import is atomic and refuses to overwrite an existing application.
create or replace function public.wishlist_import_snapshot(p_source text,p_items jsonb,p_events jsonb,p_settings jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare previous_source text;
begin
  if p_source is null or length(p_source) not between 1 and 240 or coalesce(jsonb_typeof(p_items),'null')<>'array' or coalesce(jsonb_typeof(p_events),'null')<>'array' or coalesce(jsonb_typeof(p_settings),'null')<>'array' then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  if jsonb_array_length(p_items)>10000 or jsonb_array_length(p_events)>100000 or jsonb_array_length(p_settings)>20 then return jsonb_build_object('ok',false,'code','SNAPSHOT_TOO_LARGE'); end if;
  lock table wishlist_items,wishlist_reservations,wishlist_events,wishlist_settings in access exclusive mode;
  select value into previous_source from wishlist_settings where key='app_migration_source';
  if previous_source=p_source then return jsonb_build_object('ok',true,'alreadyImported',true); end if;
  if previous_source is not null or exists(select 1 from wishlist_items) or exists(select 1 from wishlist_reservations) or exists(select 1 from wishlist_events) or exists(select 1 from wishlist_settings where key<>'guest_access_generation') then return jsonb_build_object('ok',false,'code','DATABASE_NOT_EMPTY'); end if;
  insert into wishlist_items select * from jsonb_populate_recordset(jsonb_populate_record(null::wishlist_items,'{"image_style":"organic","image_zoom":1.45,"image_position":"50% 50%","image_crop":null}'::jsonb),p_items);
  insert into wishlist_events select * from jsonb_populate_recordset(null::wishlist_events,p_events);
  insert into wishlist_settings(key,value,updated_at) select key,value,coalesce(updated_at,floor(extract(epoch from now()))::bigint) from jsonb_to_recordset(p_settings) as s(key text,value text,updated_at bigint) where key in ('guest_access_code','guest_access_generation') on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at;
  insert into wishlist_settings(key,value) values('app_migration_source',p_source);
  return jsonb_build_object('ok',true,'alreadyImported',false,'items',jsonb_array_length(p_items),'events',jsonb_array_length(p_events));
end $$;

revoke create on schema public from public,anon,authenticated;
do $$ declare t text; f record; begin
  foreach t in array array['wishlist_items','wishlist_reservations','wishlist_events','wishlist_settings','wishlist_access_attempts'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public,anon,authenticated',t);
    execute format('grant all on table public.%I to service_role',t);
  end loop;
  for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'wishlist\_%' escape '\' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('wishlist-images','wishlist-images',false,5242880,array['image/jpeg','image/png','image/webp','image/avif'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
