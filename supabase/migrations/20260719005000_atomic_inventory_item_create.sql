-- Mirror of sklad/supabase/050_atomic_inventory_item_create.sql
-- Keep both copies in sync.

-- Apply before deploying the frontend that calls create_inventory_item.
create schema if not exists stock_private;
revoke all on schema stock_private from public;
grant usage on schema stock_private to anon, authenticated, service_role;

-- Keep only the result and a fingerprint. The record survives deletion of the item.
create table stock_private.item_creation_requests (
  request_id uuid primary key,
  item_id bigint not null,
  fingerprint bytea not null
);
alter table stock_private.item_creation_requests enable row level security;
revoke all on stock_private.item_creation_requests from public, anon, authenticated, service_role;

-- This private helper accesses only the request ledger. The caller's permissions
-- still govern every insert in the public item and receipt tables.
create function stock_private.remember_item_creation(
  p_request_id uuid, p_fingerprint bytea, p_item_id bigint
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item_id bigint;
  v_saved_fingerprint bytea;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 50));
  select r.item_id, r.fingerprint into v_item_id, v_saved_fingerprint
  from stock_private.item_creation_requests r where r.request_id = p_request_id;
  if found then
    if v_saved_fingerprint is distinct from p_fingerprint then raise exception 'request_id_conflict'; end if;
    return v_item_id;
  end if;
  if p_item_id is not null then
    insert into stock_private.item_creation_requests (request_id, item_id, fingerprint)
    values (p_request_id, p_item_id, p_fingerprint);
  end if;
  return p_item_id;
end;
$$;
revoke all on function stock_private.remember_item_creation(uuid,bytea,bigint) from public;
grant execute on function stock_private.remember_item_creation(uuid,bytea,bigint)
  to anon, authenticated, service_role;

create function public.create_inventory_item(
  p_name text,
  p_category text,
  p_unit text,
  p_quantity numeric,
  p_price_unit numeric,
  p_supplier text,
  p_is_internal boolean,
  p_client_request_id uuid
)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_name text := btrim(p_name);
  v_unit text := btrim(p_unit);
  v_supplier text := nullif(btrim(p_supplier), '');
  v_fingerprint bytea;
  v_item_id bigint;
begin
  if p_client_request_id is null or v_name is null or char_length(v_name) not between 1 and 160
    or v_unit is null or char_length(v_unit) not between 1 and 24
    or p_category is null or p_category not in ('Прибирання', 'Ремонт', 'Електрика', 'Сантехніка', 'Відеоспостереження', 'Інше')
    or p_quantity is null or p_quantity not between 0 and 1000000000
    or (p_price_unit is not null and (p_price_unit <= 0 or p_price_unit > 1000000000))
    or p_is_internal is null then
    raise exception 'invalid_item_creation';
  end if;

  v_fingerprint := sha256(convert_to(jsonb_build_object(
    'name', v_name, 'category', p_category, 'unit', v_unit, 'quantity', p_quantity,
    'price_unit', p_price_unit, 'supplier', v_supplier, 'is_internal', p_is_internal
  )::text, 'UTF8'));
  v_item_id := stock_private.remember_item_creation(p_client_request_id, v_fingerprint, null);
  if v_item_id is not null then return v_item_id; end if;

  insert into public.inventory_items (
    name, category, unit, quantity, is_internal, price_unit, price_source, price_confidence, price_checked_at
  ) values (
    v_name, p_category, v_unit, p_quantity, p_is_internal, p_price_unit,
    case when p_price_unit is not null then 'Закупівля' end,
    case when p_price_unit is not null then 'manual' end,
    case when p_price_unit is not null then now() end
  )
  returning id into v_item_id;

  if p_quantity > 0 then
    insert into public.inventory_receipts (item_id, item_name, quantity, purchase_price_unit, supplier, note)
    values (v_item_id, v_name, p_quantity, p_price_unit, v_supplier, 'Початковий залишок при додаванні товару');
  end if;

  return stock_private.remember_item_creation(p_client_request_id, v_fingerprint, v_item_id);
end;
$$;

revoke all on function public.create_inventory_item(text,text,text,numeric,numeric,text,boolean,uuid) from public;
grant execute on function public.create_inventory_item(text,text,text,numeric,numeric,text,boolean,uuid)
  to anon, authenticated, service_role;
notify pgrst, 'reload schema';
