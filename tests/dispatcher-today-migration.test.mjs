import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('dispatcher actions preserve the journals and close each ticket once', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table osbb_attendance(month_key text primary key, data jsonb, updated_at timestamptz);
      create table garbage(month_key text primary key, data jsonb);
      grant select, insert, update on garbage to anon;
      create table osbb_staff(id uuid primary key);
      create table completed_work(id uuid primary key, work_date date, worker_role text,
        description text, note text, created_by uuid);
      create function verify_staff_pin(staff_id uuid, attempt text)
      returns table(ok boolean, role text) language sql
      as $$ select attempt in ('1234', '1111'), case when attempt = '1111' then 'plumber' else 'dispatcher' end $$;
    `);
    for (const filename of ['030_garbage_day_save.sql', '037_atomic_attendance_day.sql', '046_dispatcher_today.sql', '052_dashboard_garbage_details.sql', '053_dashboard_garbage_plastic_glass.sql']) {
      await db.exec(readFileSync(new URL(`../sklad/supabase/${filename}`, import.meta.url), 'utf8'));
    }
    const operator = '10000000-0000-4000-8000-000000000001';
    const ticket = '20000000-0000-4000-8000-000000000001';
    await db.query('insert into osbb_staff values ($1)', [operator]);
    await db.exec(`insert into garbage values ('2026-0', '{"1":{"time":"05:45","worker":"Олег","types":{"plastic":2,"bins":4}}}');
      set role anon;`);
    const one = async (sql, args) => (await db.query(sql, args)).rows[0].value;
    const attendance = (role, action, time) =>
      one("select mark_dashboard_attendance('2026-01', 1, $1, $2, $3) as value", [role, action, time]);
    assert.equal(await attendance('janitor', 'checkIn', '08:05'), true);
    assert.equal(await attendance('janitor', 'checkIn', '08:06'), false);
    assert.equal(await attendance('janitor', 'breakStart', '10:30'), true);
    assert.equal(await attendance('janitor', 'checkOut', '10:45'), false);
    assert.equal(await attendance('electrician', 'checkIn', '11:00'), true);
    assert.equal(await attendance('janitor', 'breakEnd', '11:15'), true);
    assert.equal(await attendance('janitor', 'breakStart', '11:30'), false);
    assert.equal(await attendance('janitor', 'checkOut', '17:00'), true);

    assert.equal(await one("select save_dashboard_garbage_bins('2026-0', '01', 12, '08:05') as value"), true);
    assert.deepEqual(await one("select data as value from garbage where month_key = '2026-0'"), {
      1: { time: '05:45', worker: 'Олег', types: { plastic: 2, bins: 12 } },
    });

    const garbageDay = (bins, plastic, glass) =>
      one("select save_dashboard_garbage('2026-0', '01', $1, '12:35', 'maksym', $2, $3) as value", [bins, plastic, glass]);
    assert.equal(await garbageDay(0, false, true), true);
    assert.deepEqual(await one("select data->'1' as value from garbage where month_key = '2026-0'"),
      { time: '12:35', worker: 'maksym', types: { glass: 1 } }, 'plastic only when ticked; zero bins removes bins');
    assert.equal(await garbageDay(3, true, false), true);
    assert.deepEqual(await one("select data->'1'->'types' as value from garbage where month_key = '2026-0'"), { bins: 3, plastic: 1 });
    assert.equal(await one("select save_dashboard_garbage('2026-0', '01', 3, '12:35', 'maksym', null, false) as value"), false);
    assert.equal(await one("select save_dashboard_garbage('2026-0', '01', 5, '13:00', '') as value"), true);
    assert.deepEqual(await one("select data->'1'->'types' as value from garbage where month_key = '2026-0'"),
      { bins: 5, plastic: 1 }, 'the old 5-argument version keeps plastic and glass');

    const list = pin => one('select list_dashboard_tickets($1, $2) as value', [operator, pin]);
    const create = pin => one("select create_dashboard_ticket($1, $2, $3, 'Тече кран', '5 секція', null) as value", [operator, pin, ticket]);
    const update = (role, start) => one('select update_dashboard_ticket($1, $2, $3, $4, $5) as value', [operator, '1234', ticket, role, start]);
    const complete = () => one('select complete_dashboard_ticket($1, $2, $3) as value', [operator, '1234', ticket]);
    assert.equal(await list('0000'), null);
    assert.equal(await create('1111'), false);
    await assert.rejects(db.query('select * from dashboard_tickets'), /permission denied/);
    assert.equal(await create('1234'), true);
    assert.equal(await create('1234'), true);
    assert.deepEqual(await list('1234'), [{ id: ticket, description: 'Тече кран', location: '5 секція', worker_role: null, started: false }]);
    assert.equal(await complete(), true);
    assert.equal((await list('1234')).length, 1);
    assert.equal(await update('plumber', false), true);
    assert.equal(await update(null, true), true);
    assert.deepEqual(await list('1234'), [{ id: ticket, description: 'Тече кран', location: '5 секція', worker_role: 'plumber', started: true }]);
    assert.equal(await complete(), true);
    assert.equal(await complete(), true);
    assert.equal(await create('1234'), true);
    assert.deepEqual(await list('1234'), []);
    await db.exec('reset role');
    assert.deepEqual(await one('select data as value from osbb_attendance'), {
      1: {
        janitor: { checkIn: '08:05', breakStart: '10:30', breakEnd: '11:15', checkOut: '17:00' },
        electrician: { checkIn: '11:00', breakStart: '', breakEnd: '', checkOut: '' },
      },
    });
    assert.deepEqual((await db.query('select id, worker_role, description, note from completed_work')).rows, [
      { id: ticket, worker_role: 'plumber', description: 'Тече кран', note: '5 секція' },
    ]);
  } finally {
    await db.close();
  }
});

test('assigned tickets can be transferred and reopened without overwriting concurrent changes', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create table osbb_staff(id uuid primary key);
      create table completed_work(id uuid primary key, work_date date, worker_role text,
        description text, note text, created_by uuid,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now());
      create function verify_staff_pin(staff_id uuid, attempt text)
      returns table(ok boolean, role text) language sql
      as $$ select attempt in ('7359', '4712'), case when attempt = '4712' then 'plumber' else 'dispatcher' end $$;
    `);
    for (const filename of ['046_dispatcher_today.sql', '047_undo_dashboard_ticket.sql', '048_reassign_dashboard_ticket.sql', '049_edit_dashboard_ticket.sql']) {
      await db.exec(readFileSync(new URL(`../sklad/supabase/${filename}`, import.meta.url), 'utf8'));
    }
    const operator = '10000000-0000-4000-8000-000000000001';
    const otherOperator = '10000000-0000-4000-8000-000000000002';
    const ticket = '20000000-0000-4000-8000-000000000001';
    const token = '30000000-0000-4000-8000-000000000001';
    const newToken = '30000000-0000-4000-8000-000000000002';
    await db.query('insert into osbb_staff values ($1), ($2)', [operator, otherOperator]);
    await db.exec('set role anon');
    const one = async (sql, args) => (await db.query(sql, args)).rows[0].value;
    const list = () => one('select list_dashboard_tickets($1, $2) as value', [operator, '7359']);
    const close = (op = token) => one('select close_dashboard_ticket($1, $2, $3, $4) as value', [operator, '7359', ticket, op]);
    const undo = (op = token, actor = operator, pin = '7359') =>
      one('select undo_dashboard_ticket_close($1, $2, $3, $4) as value', [actor, pin, ticket, op]);
    const create = () => one("select create_dashboard_ticket($1, $2, $3, 'Тече кран', '5 секція', 'plumber') as value", [operator, '7359', ticket]);
    const reassign = (previous, next, pin = '7359') =>
      one('select reassign_dashboard_ticket($1, $2, $3, $4, $5) as value', [operator, pin, ticket, previous, next]);
    const start = () => one('select update_dashboard_ticket($1, $2, $3, null, true) as value', [operator, '7359', ticket]);
    const edit = (beforeDescription, beforeLocation, description, location, pin = '7359') =>
      one('select edit_dashboard_ticket($1, $2, $3, $4, $5, $6, $7) as value',
        [operator, pin, ticket, beforeDescription, beforeLocation, description, location]);
    assert.equal(await create(), true);
    assert.equal(await start(), true);
    assert.equal(await reassign('plumber', 'electrician', '4712'), 'unauthorized');
    assert.equal(await reassign('plumber', 'plumber'), 'conflict');
    assert.equal((await list())[0].started, true);
    assert.equal(await reassign('plumber', 'electrician'), 'changed');
    assert.deepEqual((await list())[0], { id: ticket, description: 'Тече кран', location: '5 секція', worker_role: 'electrician', started: false });
    assert.equal(await reassign('plumber', 'janitor'), 'conflict');
    assert.equal((await list())[0].worker_role, 'electrician');
    assert.equal(await start(), true);
    assert.equal(await edit('Тече кран', '5 секція', 'Тече труба', '5 секція', '4712'), 'unauthorized');
    assert.equal(await edit('Тече кран', '5 секція', '   ', '5 секція'), 'invalid');
    assert.equal(await edit('Тече кран', '5 секція', 'Тече труба', '5 секція'), 'saved');
    assert.equal(await edit('Тече кран', '5 секція', 'Тече труба', '5 секція'), 'saved');
    assert.equal(await edit('Тече кран', '5 секція', 'Тече кран', '5 секція, 3 поверх'), 'saved');
    assert.equal(await edit('Тече кран', '5 секція, 3 поверх', 'Тече стояк', 'Інше місце'), 'conflict');
    const active = await list();
    assert.deepEqual(active[0], { id:ticket, description:'Тече труба', location:'5 секція, 3 поверх', worker_role:'electrician', started:true });
    const closed = await close();
    assert.equal(closed.status, 'closed');
    assert.ok(Number.isFinite(Date.parse(closed.expires_at)));
    assert.deepEqual(await close(), closed);
    assert.deepEqual(await list(), []);
    assert.equal(await reassign('electrician', 'plumber'), 'conflict');
    assert.equal(await edit('Тече труба', '5 секція, 3 поверх', 'Новий опис', '5 секція, 3 поверх'), 'conflict');
    assert.equal(await undo(token, otherOperator), 'unavailable');
    assert.equal(await undo(token, operator, '4712'), 'unauthorized');
    assert.equal(await undo(), 'restored');
    assert.equal(await undo(), 'restored');
    assert.deepEqual(await list(), active);
    assert.equal((await close()).status, 'unavailable');
    await db.exec('reset role');
    assert.equal(await one('select count(*)::int as value from completed_work'), 0);

    assert.equal((await close(newToken)).status, 'closed');
    assert.equal(await undo(), 'unavailable');
    await db.query("update completed_work set description = 'Уточнений запис', updated_at = clock_timestamp() + interval '1 second' where id = $1", [ticket]);
    assert.equal(await undo(newToken), 'unavailable');
    assert.equal(await one('select description as value from completed_work'), 'Уточнений запис');
    await db.query("update dashboard_tickets set closed_at = clock_timestamp() - interval '31 seconds' where id = $1", [ticket]);
    assert.equal(await undo(newToken), 'expired');
    await db.query('delete from completed_work where id = $1', [ticket]);
    assert.equal(await one('select count(*)::int as value from dashboard_tickets'), 0);

    await db.exec('set role anon');
    assert.equal(await create(), true);
    const legacyClose = () => one('select complete_dashboard_ticket($1, $2, $3) as value', [operator, '7359', ticket]);
    assert.equal(await legacyClose(), true);
    assert.equal(await legacyClose(), true);
    assert.deepEqual(await list(), []);
    await db.exec('reset role');
    assert.equal(await one('select count(*)::int as value from completed_work'), 1);
  } finally {
    await db.close();
  }
});
