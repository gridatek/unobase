/** Upgrade an existing Shop, including two products that shared a picture before galleries. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { DEMO_DB, startDatabase } from '@unobase/testing';

test('Shop keeps existing pictures when an admin leaves and guards concurrent edits', async (t) => {
  const shop = join(DEMO_DB, '../../../shop/unobase/db');
  const folder = mkdtempSync(join(tmpdir(), 'unobase-gallery-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  mkdirSync(join(folder, 'migrations'));
  const v1 = 'migrations/V1__create_shop.sql';
  copyFileSync(join(shop, v1), join(folder, v1));
  const db = await startDatabase(folder);
  t.after(() => db.stop());
  const sql = db.owner;
  const [uploader, admin, buyer, picture, a, b] = Array.from({ length: 6 }, () => randomUUID());
  await sql`INSERT INTO ub.users (id, name, email, email_verified, role) VALUES
    (${uploader}, 'First', 'first@example.com', true, 'admin'),
    (${admin}, 'Second', 'second@example.com', true, 'admin'),
    (${buyer}, 'Buyer', 'buyer@example.com', true, 'user')`;
  await sql`INSERT INTO ub.files (id, owner_id, name, path, store, size, content_type, public)
    VALUES (${picture}, ${uploader}, 'item.png', ${picture}, 'local/public', 123, 'image/png', true)`;
  await sql`INSERT INTO public.products (id, name, price_cents, image_file_id) VALUES
    (${a}, 'First', 120, ${picture}), (${b}, 'Second', 240, ${picture})`;
  await db.migrate(shop);
  await sql`DELETE FROM ub.users WHERE id = ${uploader}`;
  const references = () => sql`SELECT image_path FROM public.catalog WHERE id IN (${a}, ${b}) AND image_path IS NOT NULL`;
  assert.deepEqual((await references()).map(row => row.image_path), [picture, picture]);
  const remove = (user: string, product: string) => db.app.begin(async tx => {
    await tx`SET LOCAL ROLE ub_caller`;
    await tx`SELECT set_config('app.user_id', ${user}, true)`;
    await tx`SELECT fn.set_product_images(${product}, '{}', ARRAY[${picture}::uuid])`;
  });
  await assert.rejects(remove(buyer, a), /admin role/);
  await remove(admin, a);
  await assert.rejects(remove(admin, a), /pictures changed/);
  assert.equal((await references()).length, 1);
  await remove(admin, b);
  assert.equal((await sql`SELECT FROM ub.files WHERE id = ${picture}`).length, 0);
  assert.equal((await sql`SELECT FROM ub.deleted_files WHERE path = ${picture}`).length, 1);
});
