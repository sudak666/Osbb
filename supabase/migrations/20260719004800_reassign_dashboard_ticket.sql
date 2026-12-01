-- Mirror of sklad/supabase/048_reassign_dashboard_ticket.sql
-- Keep both copies in sync.

create function public.reassign_dashboard_ticket(
  p_staff_id uuid, attempt text, p_id uuid, p_previous_role text, p_worker_role text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  authorized boolean;
begin
  select v.ok and v.role in ('dispatcher', 'admin', 'board') into authorized
  from public.verify_staff_pin(p_staff_id, attempt) v;
  if authorized is distinct from true then return 'unauthorized'; end if;
  if p_worker_role is null or p_worker_role not in ('plumber', 'janitor', 'electrician')
     or p_worker_role = p_previous_role then
    return 'conflict';
  end if;

  update public.dashboard_tickets
     set worker_role = p_worker_role, started_at = null
   where id = p_id and closed_at is null and worker_role = p_previous_role;
  if found then return 'changed'; end if;
  return 'conflict';
end;
$$;

revoke all on function public.reassign_dashboard_ticket(uuid, text, uuid, text, text) from public;
grant execute on function public.reassign_dashboard_ticket(uuid, text, uuid, text, text) to anon, authenticated;
notify pgrst, 'reload schema';
