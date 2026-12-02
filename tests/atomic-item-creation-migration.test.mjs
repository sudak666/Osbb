import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('item creation atomically records opening stock and preserves retry identity', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table inventory_items (
        id bigint generated always as identity primary key, name text not null, category text, unit text,
        quantity numeric not null, is_internal boolean, price_unit numeric, price_source text,
        price_confidence text, price_checked_at timestamptz
      );
      create table inventory_receipts (
        id bigint generated always as identity primary key, item_id bigint references inventory_items on delete set null,
        item_name text, quantity numeric, purchase_price_unit numeric, supplier text, note text,
        check (item_name <> 'Відхилений запис')
      );
      alter table inventory_items enable row level security;
      alter table inventory_receipts enable row level security;
      grant select, insert on inventory_items, inventory_receipts to anon;
      create policy item_select on inventory_items for select to anon using (true);
      create policy item_insert on inventory_items for insert to anon with check (true);
      create policy receipt_select on inventory_receipts for select to anon using (true);
      create policy receipt_insert on inventory_receipts for insert to anon with check (true);
    `);
    const migration = new URL('../sklad/supabase/050_atomic_inventory_item_create.sql', import.meta.url);
    await db.exec(readFileSync(migration, 'utf8'));
    await db.exec('set role anon');
    const create = async (name, qty, id, price = 24.50, supplier = 'Постачальник') => {
      const { rows } = await db.query(
        "select create_inventory_item($1, 'Електрика', 'шт', $2, $3, $4, false, $5)::int as id",
        [name, qty, price, supplier, id],
      );
      return rows[0].id;
    };
    const request = '10000000-0000-4000-8000-000000000001';
    const failed = '10000000-0000-4000-8000-000000000002';
    const empty = '10000000-0000-4000-8000-000000000003';
    const id = await create('Лампа', 5, request);
    assert.equal(await create('Лампа', 5, request), id);
    await assert.rejects(create('Лампа', 6, request), /request_id_conflict/);
    assert.deepEqual((await db.query('select id::int, quantity::int, price_unit::float8 from inventory_items')).rows,
      [{ id, quantity: 5, price_unit: 24.50 }]);
    assert.deepEqual((await db.query('select item_id::int, quantity::int, purchase_price_unit::float8, supplier from inventory_receipts')).rows,
      [{ item_id: id, quantity: 5, purchase_price_unit: 24.50, supplier: 'Постачальник' }]);

    await assert.rejects(create('Відхилений запис', 2, failed), /check constraint/);
    assert.deepEqual((await db.query("select id from inventory_items where name = 'Відхилений запис'")).rows, []);
    await assert.rejects(db.query('select request_id from stock_private.item_creation_requests'), /permission denied/);
    await assert.rejects(create('Недійсна кількість', -1, failed), /invalid_item_creation/);
    const zeroId = await create('Запас без кількості', 0, empty, null, null);
    assert.equal(await create('Запас без кількості', 0, empty, null, null), zeroId);
    assert.deepEqual((await db.query('select id from inventory_receipts where item_id = $1', [zeroId])).rows, []);

    await db.exec('reset role');
    assert.deepEqual((await db.query('select request_id from stock_private.item_creation_requests where request_id = $1', [failed])).rows, []);
    await db.query('delete from inventory_items where id = $1', [id]);
    await db.exec('set role anon');
    assert.equal(await create('Лампа', 5, request), id);
    assert.deepEqual((await db.query("select id from inventory_items where name = 'Лампа'")).rows, []);
    assert.equal((await db.query('select count(*)::int as total from inventory_receipts')).rows[0].total, 1);
  } finally {
    await db.close();
  }
});
