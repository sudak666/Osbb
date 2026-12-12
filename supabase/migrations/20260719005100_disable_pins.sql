-- Mirror of sklad/supabase/051_disable_pins.sql
-- Keep both copies in sync.

-- Вхід і підтвердження без PIN (грудень 2026, рішення власника: застосунком
-- користується лише він сам, на власному комп'ютері).
--
-- Усі серверні перевірки PIN проходять через п'ять функцій verify_*: їх
-- викликають заявки «Головної», видалення на складі, скидання місяця, «Зміни»,
-- видалення фото й виконаних робіт. Сигнатури лишаються ті самі, щоб старі
-- клієнти не падали; значення attempt більше не перевіряється.
-- verify_staff_pin і далі повертає роль і ім'я — лише для активного профілю.
-- Хеші PIN у таблицях лишаються, але ніде не використовуються.

create or replace function public.verify_lock_pin(attempt text)
returns boolean
language sql
stable
set search_path = ''
as $$ select true; $$;

create or replace function public.verify_reset_pin(attempt text)
returns boolean
language sql
stable
set search_path = ''
as $$ select true; $$;

create or replace function public.verify_pin(attempt text)
returns boolean
language sql
stable
set search_path = ''
as $$ select true; $$;

create or replace function public.verify_work_shifts_pin(attempt text)
returns boolean
language sql
stable
set search_path = ''
as $$ select true; $$;

create or replace function public.verify_staff_pin(p_staff_id uuid, attempt text)
returns table(ok boolean, role text, full_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  staff_row public.osbb_staff%rowtype;
begin
  select * into staff_row from public.osbb_staff where id = p_staff_id and active;
  if staff_row.id is null then
    return query select false, null::text, null::text;
    return;
  end if;
  return query select true, staff_row.role, staff_row.full_name;
end;
$$;

grant execute on function public.verify_lock_pin(text), public.verify_reset_pin(text), public.verify_pin(text),
  public.verify_work_shifts_pin(text), public.verify_staff_pin(uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';
