-- Mirror of sklad/supabase/046_dispatcher_today.sql
-- Keep both copies in sync.

-- Швидкі дії з екрана «Сьогодні».
create or replace function public.mark_dashboard_attendance(
  p_month_key text, p_day integer, p_role text, p_action text, p_time text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  cell jsonb;
  arrived text;
  left_for_break text;
  returned text;
  departed text;
begin
  if p_month_key is null or p_month_key !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or p_day is null or p_day not between 1 and 31
     or p_role is null or p_role not in ('plumber', 'janitor', 'electrician')
     or p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or p_action is null or p_action not in ('checkIn', 'breakStart', 'breakEnd', 'checkOut') then
    return false;
  end if;

  insert into public.osbb_attendance (month_key, data)
  values (p_month_key, '{}'::jsonb)
  on conflict (month_key) do nothing;

  select a.data #> array[p_day::text, p_role] into cell
  from public.osbb_attendance a where a.month_key = p_month_key for update;
  arrived := coalesce(cell->>'checkIn', '');
  left_for_break := coalesce(cell->>'breakStart', '');
  returned := coalesce(cell->>'breakEnd', '');
  departed := coalesce(cell->>'checkOut', '');

  if departed <> '' then return false; end if;
  case p_action
    when 'checkIn' then
      if arrived <> '' or left_for_break <> '' or returned <> '' then return false; end if;
      arrived := p_time;
    when 'breakStart' then
      if arrived = '' or left_for_break <> '' or returned <> '' then return false; end if;
      left_for_break := p_time;
    when 'breakEnd' then
      if arrived = '' or left_for_break = '' or returned <> '' or p_time = left_for_break then return false; end if;
      returned := p_time;
    when 'checkOut' then
      if arrived = '' or (left_for_break = '') <> (returned = '') then return false; end if;
      departed := p_time;
  end case;

  return public.save_attendance_day(p_month_key, p_day, p_role, lpad(arrived, 5, '0'),
    coalesce(lpad(nullif(left_for_break, ''), 5, '0'), ''),
    coalesce(lpad(nullif(returned, ''), 5, '0'), ''), departed);
end;
$$;

create or replace function public.save_dashboard_garbage_bins(p_month_key text, p_day text, p_bins integer, p_time text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  month_data jsonb;
  day_key text;
  entry jsonb;
  types jsonb;
  legacy_count jsonb;
begin
  if p_month_key is null or p_month_key !~ '^[0-9]{4}-(0?[0-9]|1[01])$'
     or p_day is null or p_day !~ '^(0[1-9]|[12][0-9]|3[01])$'
     or p_bins is null or p_bins not between 0 and 999
     or p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    return false;
  end if;

  insert into public.garbage(month_key, data)
  values(p_month_key, '{}'::jsonb) on conflict (month_key) do nothing;
  select g.data into month_data from public.garbage g where g.month_key = p_month_key for update;
  day_key := case when month_data ? p_day or not (month_data ? (p_day::integer::text))
    then p_day else p_day::integer::text end;
  entry := coalesce(month_data->day_key, '{}'::jsonb);
  if jsonb_typeof(entry) <> 'object' then entry := '{}'::jsonb; end if;
  types := entry->'types';
  if coalesce(jsonb_typeof(types), '') <> 'object' then
    types := '{}'::jsonb;
    if coalesce(entry->>'count', '') ~ '^[0-9]{1,9}$' then
      legacy_count := to_jsonb((entry->>'count')::integer);
      if entry->>'note' in ('plastic', 'both') then types := types || jsonb_build_object('plastic', legacy_count); end if;
      if entry->>'note' in ('glass', 'both') then types := types || jsonb_build_object('glass', legacy_count); end if;
    end if;
  end if;
  entry := entry || jsonb_build_object(
    'time', coalesce(nullif(entry->>'time', ''), p_time),
    'types', types || jsonb_build_object('bins', p_bins)
  );
  return public.save_garbage_day(p_month_key, day_key, entry);
end;
$$;

create table public.dashboard_tickets (
  id uuid primary key,
  description text not null check (char_length(btrim(description)) between 1 and 1000),
  location text not null check (char_length(btrim(location)) between 1 and 500),
  worker_role text check (worker_role in ('plumber', 'janitor', 'electrician')),
  started_at timestamptz check (started_at is null or worker_role is not null),
  created_by uuid references public.osbb_staff(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.dashboard_tickets enable row level security;
revoke all on table public.dashboard_tickets from public, anon, authenticated;

create function public.list_dashboard_tickets(p_staff_id uuid, attempt text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  authorized boolean;
begin
  select v.ok and v.role in ('dispatcher', 'admin', 'board') into authorized
  from public.verify_staff_pin(p_staff_id, attempt) v;
  if authorized is distinct from true then return null; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'description', description,
      'location', location, 'worker_role', worker_role, 'started', started_at is not null)
      order by created_at desc, id desc), '[]'::jsonb)
    from public.dashboard_tickets
  );
end;
$$;

create function public.create_dashboard_ticket(
  p_staff_id uuid, attempt text, p_id uuid, p_description text, p_location text, p_worker_role text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  authorized boolean;
begin
  select v.ok and v.role in ('dispatcher', 'admin', 'board') into authorized
  from public.verify_staff_pin(p_staff_id, attempt) v;
  if authorized is distinct from true then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 46));
  if not exists (select 1 from public.completed_work where id = p_id) then
    insert into public.dashboard_tickets(id, description, location, worker_role, created_by)
    values (p_id, btrim(p_description), btrim(p_location), p_worker_role, p_staff_id)
    on conflict (id) do nothing;
  end if;
  return true;
end;
$$;

create function public.update_dashboard_ticket(
  p_staff_id uuid, attempt text, p_id uuid, p_worker_role text, p_start boolean
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  authorized boolean;
begin
  select v.ok and v.role in ('dispatcher', 'admin', 'board') into authorized
  from public.verify_staff_pin(p_staff_id, attempt) v;
  if authorized is distinct from true then return false; end if;
  if p_start then
    update public.dashboard_tickets set started_at = coalesce(started_at, now())
    where id = p_id and worker_role is not null;
  elsif p_worker_role in ('plumber', 'janitor', 'electrician') then
    update public.dashboard_tickets set worker_role = p_worker_role
    where id = p_id and worker_role is null;
  end if;
  return true;
end;
$$;

create function public.complete_dashboard_ticket(p_staff_id uuid, attempt text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  authorized boolean;
  ticket public.dashboard_tickets%rowtype;
begin
  select v.ok and v.role in ('dispatcher', 'admin', 'board') into authorized
  from public.verify_staff_pin(p_staff_id, attempt) v;
  if authorized is distinct from true then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 46));
  delete from public.dashboard_tickets where id = p_id and worker_role is not null returning * into ticket;
  if found then
    insert into public.completed_work(id, work_date, worker_role, description, note, created_by)
    values(ticket.id, (now() at time zone 'Europe/Kyiv')::date, ticket.worker_role,
      ticket.description, ticket.location, p_staff_id);
  end if;
  return true;
end;
$$;

revoke all on function public.mark_dashboard_attendance(text, integer, text, text, text),
  public.save_dashboard_garbage_bins(text, text, integer, text), public.list_dashboard_tickets(uuid, text),
  public.create_dashboard_ticket(uuid, text, uuid, text, text, text),
  public.update_dashboard_ticket(uuid, text, uuid, text, boolean), public.complete_dashboard_ticket(uuid, text, uuid)
  from public;
grant execute on function public.mark_dashboard_attendance(text, integer, text, text, text),
  public.save_dashboard_garbage_bins(text, text, integer, text), public.list_dashboard_tickets(uuid, text),
  public.create_dashboard_ticket(uuid, text, uuid, text, text, text),
  public.update_dashboard_ticket(uuid, text, uuid, text, boolean), public.complete_dashboard_ticket(uuid, text, uuid)
  to anon, authenticated;
notify pgrst, 'reload schema';
