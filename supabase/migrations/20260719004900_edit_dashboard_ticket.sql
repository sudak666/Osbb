-- Mirror of sklad/supabase/049_edit_dashboard_ticket.sql
-- Keep both copies in sync.

create function public.edit_dashboard_ticket(
  p_staff_id uuid, attempt text, p_id uuid,
  p_previous_description text, p_previous_location text, p_description text, p_location text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  authorized boolean;
  new_description text := btrim(p_description);
  new_location text := btrim(p_location);
  description_changed boolean := p_previous_description is distinct from new_description;
  location_changed boolean := p_previous_location is distinct from new_location;
begin
  select v.ok and v.role in ('dispatcher', 'admin', 'board') into authorized
  from public.verify_staff_pin(p_staff_id, attempt) v;
  if authorized is distinct from true then return 'unauthorized'; end if;
  if p_previous_description is null or p_previous_location is null
     or coalesce(char_length(new_description), 0) not between 1 and 1000
     or coalesce(char_length(new_location), 0) not between 1 and 500
     or new_description !~ '\S' or new_location !~ '\S' then
    return 'invalid';
  end if;

  -- Compare only edited fields so independent changes and safe retries are preserved.
  update public.dashboard_tickets as ticket
     set description = case when description_changed then new_description else ticket.description end,
         location = case when location_changed then new_location else ticket.location end
   where ticket.id = p_id and ticket.closed_at is null
     and (not description_changed or ticket.description in (p_previous_description, new_description))
     and (not location_changed or ticket.location in (p_previous_location, new_location));
  if found then return 'saved'; end if;
  return 'conflict';
end;
$$;

revoke all on function public.edit_dashboard_ticket(uuid, text, uuid, text, text, text, text) from public;
grant execute on function public.edit_dashboard_ticket(uuid, text, uuid, text, text, text, text) to anon, authenticated;
notify pgrst, 'reload schema';
