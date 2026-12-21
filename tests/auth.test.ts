import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../lib/db.ts';
import * as auth from '../lib/auth.ts';
import { createUser, login, logout, userForToken, ensureManager, setPassword, setStaffEmail, changeOwnEmail, managerEmails } from '../lib/auth.ts';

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

const PW = 'test-password-1';
const person = (name: string) => createUser(db, { name, email: `${name}@example.com`, password: PW, role: 'staff' });
const outcome = (p: Promise<unknown>) => p.then(() => 'in', (e: Error) => e.message);
const attempts = async () => (await db.query<{ n: number }>('select count(*)::int as n from login_attempts'))[0].n;

test('parallel wrong passwords cannot all get past the limit', async () => {
  await person('para');
  const results = await Promise.all(Array.from({ length: 12 }, () => outcome(login(db, 'para@example.com', 'nope-nope'))));
  assert.equal(results.filter((r) => /Wrong/.test(r)).length, 5);
  assert.equal(results.filter((r) => /Too many/.test(r)).length, 7);
});

test('an oversized email or password never reaches the database', async () => {
  const touched = () => { throw new Error('database touched'); };
  const closed = { query: touched, tx: touched, close: touched } as any;
  await assert.rejects(login(closed, `${'a'.repeat(250)}@x.in`, PW), /Wrong/);
  await assert.rejects(login(closed, 'a@example.com', 'x'.repeat(201)), /Wrong/);
  await assert.rejects(login(closed, 'not-an-email', PW), /Wrong/);
});

test('an account cannot be given a password or email that sign in would refuse', async () => {
  await assert.rejects(createUser(db, { name: 'L', email: 'long@example.com', password: 'x'.repeat(201), role: 'staff' }), /200/);
  await assert.rejects(createUser(db, { name: 'L', email: `${'a'.repeat(250)}@x.in`, password: PW, role: 'staff' }), /valid email/);
});

test('attempts older than 15 minutes are deleted', async () => {
  await db.query(`insert into login_attempts (email, at) values ('old@example.com', now() - interval '16 minutes')`);
  await assert.rejects(login(db, 'someone@example.com', PW), /Wrong/);
  assert.deepEqual(await db.query(`select 1 from login_attempts where email = 'old@example.com'`), []);
});

test('failures from one address do not lock the account for another', async () => {
  await person('target');
  for (let i = 0; i < 5; i++) await assert.rejects(login(db, 'target@example.com', 'nope-nope', '203.0.113.9'), /Wrong/);
  assert.ok(await login(db, 'target@example.com', PW, '198.51.100.4'));
  // The owner signing in does not hand the guesser a fresh set.
  await assert.rejects(login(db, 'target@example.com', PW, '203.0.113.9'), /Too many/);
  const stored = JSON.stringify(await db.query('select * from login_attempts'));
  assert.ok(!stored.includes('203.0.113.9'));
});

test('one account still has a ceiling across all addresses', async () => {
  await person('sprayed');
  await db.query(`insert into login_attempts (email, client) select 'sprayed@example.com', 'c' || i from generate_series(1, 50) i`);
  await assert.rejects(login(db, 'sprayed@example.com', PW, '198.51.100.77'), /Too many/);
});

test('an unknown email takes as long as a wrong password', async () => {
  await person('timed');
  const fastest = async (email: string) => {
    const times: number[] = [];
    for (let i = 0; i < 4; i++) {
      const start = performance.now();
      await assert.rejects(login(db, email, 'nope-nope'), /Wrong/);
      times.push(performance.now() - start);
    }
    return Math.min(...times);
  };
  const known = await fastest('timed@example.com');
  const unknown = await fastest('nobody@example.com');
  assert.ok(unknown > known * 0.6, `unknown ${unknown.toFixed(1)}ms, known ${known.toFixed(1)}ms`);
});

test('a session is not created if the password changes while it is being checked', async () => {
  const id = await person('racing');
  const racing = {
    ...db,
    query: async (sql: string, params?: unknown[]) => {
      const rows = await db.query(sql, params);
      if (sql.includes('password_hash from users')) await setPassword(db, id, 'changed-password-1');
      return rows;
    },
  } as Db;
  await assert.rejects(login(racing, 'racing@example.com', PW), /Wrong/);
  assert.deepEqual(await db.query('select 1 from sessions where user_id = $1', [id]), []);
});

test('changing your own password keeps this session and ends the others', async () => {
  const id = await person('changer');
  const here = await login(db, 'changer@example.com', PW);
  const elsewhere = await login(db, 'changer@example.com', PW);
  await assert.rejects(auth.changePassword(db, id, 'nope-nope', 'new-password-1', here), /Current password/);
  await assert.rejects(auth.changePassword(db, id, PW, 'short', here), /8 characters/);
  await auth.changePassword(db, id, PW, 'new-password-1', here);
  assert.ok(await userForToken(db, here));
  assert.equal(await userForToken(db, elsewhere), null);
  await assert.rejects(login(db, 'changer@example.com', PW), /Wrong/);
  assert.ok(await login(db, 'changer@example.com', 'new-password-1'));
});

test('guessing the current password is limited, even in parallel', async () => {
  const id = await person('guessed');
  const here = await login(db, 'guessed@example.com', PW);
  const results = await Promise.all(
    Array.from({ length: 9 }, () => outcome(auth.changePassword(db, id, 'nope-nope', 'new-password-1', here))));
  assert.equal(results.filter((r) => /Current password/.test(r)).length, 5);
  await assert.rejects(auth.changePassword(db, id, PW, 'new-password-1', here), /Too many/);
});

async function withLog(run: (logged: () => string) => Promise<void>) {
  const log = mock.method(console, 'error', () => {});
  try { await run(() => JSON.stringify(log.mock.calls.map((c) => c.arguments))); } finally { log.mock.restore(); }
}

test('a too short first-manager password is logged, not thrown', async () => {
  const fresh = await openDb();
  await withLog(async (logged) => {
    await ensureManager(fresh, { email: 'boss@example.com', password: 's3cret' });
    assert.match(logged(), /8 characters/);
    assert.ok(!logged().includes('s3cret') && !logged().includes('boss@example.com'));
  });
  assert.equal((await fresh.query('select 1 from users')).length, 0);
  await fresh.close();
});

test('two first starts at once both carry on', async () => {
  const fresh = await openDb();
  await withLog(async () => {
    const c = { email: 'boss@example.com', password: PW };
    await Promise.all([ensureManager(fresh, c), ensureManager(fresh, c)]);
  });
  assert.equal((await fresh.query('select 1 from users')).length, 1);
  await fresh.close();
});

test('setting a new password lets a previously deactivated caregiver sign in again', async () => {
  await db.query('delete from login_attempts');
  const id = await createUser(db, { name: 'Old', email: 'old@example.com', password: 'test-password-1', role: 'staff' });
  await db.query('update users set active = false where id = $1', [id]);
  await assert.rejects(login(db, 'old@example.com', 'test-password-1'), /Wrong/);
  await setPassword(db, id, 'test-password-2');
  assert.ok(await login(db, 'old@example.com', 'test-password-2'));
});

const mk = (name: string, role: 'staff' | 'manager') =>
  createUser(db, { name, email: `${name}@mail.test`, password: 'test-password-1', role });

test('a manager can give a caregiver a new email, and they sign in with it', async () => {
  await db.query('delete from login_attempts');
  const id = await mk('rina', 'staff');
  await setStaffEmail(db, id, '  Rina.New@Mail.Test ');
  assert.ok(await login(db, 'rina.new@mail.test', 'test-password-1'));
  await assert.rejects(login(db, 'rina@mail.test', 'test-password-1'), /Wrong/);
});

test('an email must be valid and not used by another account', async () => {
  const id = await mk('tara', 'staff');
  await mk('uma', 'staff');
  await assert.rejects(setStaffEmail(db, id, 'nope'), /valid email/);
  await assert.rejects(setStaffEmail(db, id, `${'x'.repeat(250)}@a.in`), /valid email/);
  await assert.rejects(setStaffEmail(db, id, 'UMA@mail.test'), /already has an account/);
  await setStaffEmail(db, id, 'tara@mail.test');
});

test('the caregiver form cannot change a manager’s email', async () => {
  const id = await mk('mona', 'manager');
  await assert.rejects(setStaffEmail(db, id, 'taken-over@mail.test'), /no longer exists/);
});

test('changing your own email needs your current password', async () => {
  await db.query('delete from login_attempts');
  const id = await mk('neel', 'manager');
  await assert.rejects(changeOwnEmail(db, id, 'wrong-password', 'neel.new@mail.test'), /password is wrong/);
  await changeOwnEmail(db, id, 'test-password-1', 'neel.new@mail.test');
  assert.ok(await login(db, 'neel.new@mail.test', 'test-password-1'));
});

test('guessing the password through the email form is limited', async () => {
  await db.query('delete from login_attempts');
  const id = await mk('om', 'manager');
  for (let i = 0; i < 5; i++) await assert.rejects(changeOwnEmail(db, id, 'nope-nope-1', 'om2@mail.test'), /wrong/);
  await assert.rejects(changeOwnEmail(db, id, 'test-password-1', 'om2@mail.test'), /Too many/);
});

test('manager emails are listed for notifications, and follow changes', async () => {
  const emails = await managerEmails(db);
  assert.ok(emails.includes('neel.new@mail.test') && emails.includes('mona@mail.test'));
  assert.ok(!emails.includes('uma@mail.test'));
});

test('Delhi and Raipur managers can sign in with distinct city scopes', async () => {
  const local = await openDb();
  try {
    await ensureManager(local, { email: 'raipur@example.com', password: 'test-password-1' });
    await ensureManager(local, { email: 'delhi@example.com', password: 'test-password-2', city: 'Delhi' });
    await ensureManager(local, { email: 'duplicate@example.com', password: 'test-password-3', city: 'Delhi' });
    const token = await login(local, 'delhi@example.com', 'test-password-2');
    assert.equal((await userForToken(local, token))?.city, 'Delhi');
    assert.deepEqual(await managerEmails(local, 'Raipur'), ['raipur@example.com']);
    assert.deepEqual(await managerEmails(local, 'Delhi'), ['delhi@example.com']);
  } finally { await local.close(); }
});
