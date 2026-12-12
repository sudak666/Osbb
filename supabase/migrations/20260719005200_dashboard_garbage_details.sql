-- Mirror of sklad/supabase/052_dashboard_garbage_details.sql
-- Keep both copies in sync.

-- «Головна»: вивіз сміття за день одним записом — кількість баків, час вивозу
-- і хто приймав (грудень 2026). На відміну від save_dashboard_garbage_bins
-- (046), час і працівника задає людина, а не «зараз»: запис можна виправити.
-- Пластик і скло, внесені в журналі, не чіпаємо.

create or replace function public.save_dashboard_garbage(
  p_month_key text, p_day text, p_bins integer, p_time text, p_worker text
)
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
     or p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or coalesce(p_worker, '') not in ('', 'serhiy', 'maksym', 'oleksandr') then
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
  types := case when p_bins > 0 then types || jsonb_build_object('bins', p_bins) else types - 'bins' end;
  entry := (entry - 'count' - 'note') || jsonb_build_object(
    'time', p_time,
    'worker', coalesce(p_worker, ''),
    'types', types
  );
  return public.save_garbage_day(p_month_key, day_key, entry);
end;
$$;

revoke all on function public.save_dashboard_garbage(text, text, integer, text, text) from public;
grant execute on function public.save_dashboard_garbage(text, text, integer, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
