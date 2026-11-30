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
    for (const filename of ['030_garbage_day_save.sql', '037_atomic_attendance_day.sql', '046_dispatcher_today.sql']) {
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
