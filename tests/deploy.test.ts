import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { openDb } from '../lib/db.ts';
import { health } from '../lib/health.ts';

test('Vercel is told this is a Next.js app', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(config.framework, 'nextjs');
});

test('health is 200 when a query works', async () => {
  const db = await openDb();
  const response = await health(async () => db);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  await db.close();
});

test('health is 503 with no details, and logs only an error code', async () => {
  const log = mock.method(console, 'error', () => {});
  const secret = Object.assign(new Error('could not reach postgres://u:s3cret@db.example.com'), { code: 'ENOTFOUND' });
  const failing = [
    () => Promise.reject(secret),
    async () => ({ query: () => Promise.reject(secret) }) as any,
  ];
  for (const open of failing) {
    const response = await health(open);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false });
  }
  const logged = inspect(log.mock.calls.map((c) => c.arguments));
  assert.match(logged, /ENOTFOUND/);
  assert.ok(!logged.includes('s3cret') && !logged.includes('db.example.com'));
  log.mock.restore();
});

test('no lib code outside the adapters opens a transaction: the functions in lib/schema.ts do that', () => {
  for (const file of ['auth.ts', 'bookings.ts', 'server.ts', 'health.ts', 'rules.ts']) {
    const source = readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8');
    assert.ok(!/\.tx\(/.test(source), file);
  }
});
