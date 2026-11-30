import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../lib/db.ts';
import { createUser, login, logout, userForToken, ensureManager } from '../lib/auth.ts';

let db: Db;
before(async () => {
  db = await openDb();
  await createUser(db, { name: 'Asha', email: 'Asha@Example.com', password: 'test-password-1', role: 'staff' });
});
after(async () => { await db.close(); });

test('login returns a session that identifies the user until logout', async () => {
  const token = await login(db, 'asha@example.com', 'test-password-1');
  assert.equal((await userForToken(db, token))?.name, 'Asha');
  await logout(db, token);
  assert.equal(await userForToken(db, token), null);
});

test('passwords and session tokens are not stored in clear text', async () => {
  const token = await login(db, 'asha@example.com', 'test-password-1');
  const dump = JSON.stringify([await db.query('select * from users'), await db.query('select * from sessions')]);
  assert.ok(!dump.includes('test-password-1'));
  assert.ok(!dump.includes(token));
});

test('rejects short passwords and duplicate emails', async () => {
  await assert.rejects(createUser(db, { name: 'B', email: 'b@example.com', password: 'short', role: 'staff' }), /8 characters/);
  await assert.rejects(createUser(db, { name: 'B', email: 'asha@example.com', password: 'test-password-1', role: 'staff' }), /already/);
});

test('a deactivated user loses access', async () => {
  const token = await login(db, 'asha@example.com', 'test-password-1');
  await db.query(`update users set active = false where email = 'asha@example.com'`);
  assert.equal(await userForToken(db, token), null);
  await assert.rejects(login(db, 'asha@example.com', 'test-password-1'), /Wrong/);
  await db.query(`update users set active = true`);
});

test('locks after five wrong passwords, even for the right one', async () => {
  await db.query('delete from login_attempts');
  for (let i = 0; i < 5; i++) await assert.rejects(login(db, 'asha@example.com', 'nope-nope'), /Wrong/);
  await assert.rejects(login(db, 'asha@example.com', 'test-password-1'), /Too many/);
});

test('first manager is created once', async () => {
  await ensureManager(db, { email: 'boss@example.com', password: 'test-password-1' });
  await ensureManager(db, { email: 'other@example.com', password: 'test-password-1' });
  const rows = await db.query<{ email: string }>(`select email from users where role = 'manager'`);
  assert.deepEqual(rows.map((r) => r.email), ['boss@example.com']);
});
