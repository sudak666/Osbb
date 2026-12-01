-- Mirror of sklad/supabase/047_undo_dashboard_ticket.sql
-- Keep both copies in sync.

alter table public.dashboard_tickets
  add column closed_at timestamptz,
  add column close_id uuid,
  add column completed_work_id uuid references public.completed_work(id) on delete cascade;

create index dashboard_tickets_open_idx on public.dashboard_tickets (created_at desc, id desc)
  where closed_at is null;
create unique index dashboard_tickets_completed_work_idx on public.dashboard_tickets (completed_work_id)
  where completed_work_id is not null;

create or replace function public.list_dashboard_tickets(p_staff_id uuid, attempt text)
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
    from public.dashboard_tickets where closed_at is null
  );
end;
$$;

create or replace function public.update_dashboard_ticket(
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
    where id = p_id and closed_at is null and worker_role is not null;
  elsif p_worker_role in ('plumber', 'janitor', 'electrician') then
    update public.dashboard_tickets set worker_role = p_worker_role
    where id = p_id and closed_at is null and worker_role is null;
  end if;
  return true;
end;
$$;

create function public.close_dashboard_ticket(p_staff_id uuid, attempt text, p_id uuid, p_close_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  authorized boolean;
  ticket public.dashboard_tickets%rowtype;
  closed timestamptz;
begin
  select v.ok and v.role in ('dispatcher', 'admin', 'board') into authorized
  from public.verify_staff_pin(p_staff_id, attempt) v;
  if authorized is distinct from true then return jsonb_build_object('status', 'unauthorized'); end if;
  if p_id is null or p_close_id is null then return jsonb_build_object('status', 'unavailable'); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 46));
  select * into ticket from public.dashboard_tickets where id = p_id for update;
  if not found or ticket.worker_role is null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if ticket.closed_at is not null or ticket.close_id = p_close_id then
    if ticket.closed_at is not null and ticket.close_id = p_close_id and exists (
      select 1 from public.completed_work
      where id = p_id and created_by = p_staff_id and created_at = ticket.closed_at and updated_at = ticket.closed_at
    ) then
      return jsonb_build_object('status', 'closed', 'expires_at', ticket.closed_at + interval '30 seconds');
    end if;
    return jsonb_build_object('status', 'unavailable');
  end if;

  closed := clock_timestamp();
  insert into public.completed_work(id, work_date, worker_role, description, note, created_by, created_at, updated_at)
  values (ticket.id, (closed at time zone 'Europe/Kyiv')::date, ticket.worker_role,
    ticket.description, ticket.location, p_staff_id, closed, closed);
  update public.dashboard_tickets set closed_at = closed, close_id = p_close_id, completed_work_id = p_id where id = p_id;
  return jsonb_build_object('status', 'closed', 'expires_at', closed + interval '30 seconds');
end;
$$;

-- Старий клієнт також закриває заявку через той самий атомарний шлях.
create or replace function public.complete_dashboard_ticket(p_staff_id uuid, attempt text, p_id uuid)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select public.close_dashboard_ticket(p_staff_id, attempt, p_id, gen_random_uuid())->>'status' <> 'unauthorized'
$$;

create function public.undo_dashboard_ticket_close(p_staff_id uuid, attempt text, p_id uuid, p_close_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  authorized boolean;
  ticket public.dashboard_tickets%rowtype;
  undo_work_id uuid;
begin
  select v.ok and v.role in ('dispatcher', 'admin', 'board') into authorized
  from public.verify_staff_pin(p_staff_id, attempt) v;
  if authorized is distinct from true then return 'unauthorized'; end if;
  if p_id is null or p_close_id is null then return 'unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 46));
  select * into ticket from public.dashboard_tickets where id = p_id and close_id = p_close_id;
  if not found then return 'unavailable'; end if;
  if ticket.closed_at is null then return 'restored'; end if;
  if clock_timestamp() >= ticket.closed_at + interval '30 seconds' then return 'expired'; end if;

  select id into undo_work_id from public.completed_work
  where id = ticket.completed_work_id and created_by = p_staff_id
    and created_at = ticket.closed_at and updated_at = ticket.closed_at for update;
  if not found then return 'unavailable'; end if;
  update public.dashboard_tickets set closed_at = null, completed_work_id = null where id = p_id;
  delete from public.completed_work where id = undo_work_id;
  return 'restored';
end;
$$;

revoke all on function public.close_dashboard_ticket(uuid, text, uuid, uuid),
  public.undo_dashboard_ticket_close(uuid, text, uuid, uuid) from public;
grant execute on function public.close_dashboard_ticket(uuid, text, uuid, uuid),
  public.undo_dashboard_ticket_close(uuid, text, uuid, uuid) to anon, authenticated;

notify pgrst, 'reload schema';
