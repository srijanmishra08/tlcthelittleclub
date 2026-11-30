// The `pg` code path, over a real Postgres wire connection: PGlite behind a local socket.
// Not covered here: a pooler in between, and concurrent transactions (the socket server
// runs everything on one session).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { openDb, type Db } from '../lib/db.ts';
import { createUser, login, logout, userForToken } from '../lib/auth.ts';
import * as b from '../lib/bookings.ts';
import { UserError } from '../lib/errors.ts';

const now = { day: '2026-11-30', min: 600 };
let lite: PGlite;
let server: PGLiteSocketServer;
let port: number;
let db: Db;

before(async () => {
  lite = new PGlite();
  server = new PGLiteSocketServer({ db: lite, port: 0, host: '127.0.0.1', maxConnections: 10 });
  await server.start();
  port = Number(server.getServerConn().split(':')[1]);
  db = await openDb(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`);
});
after(async () => {
  await db?.close();
  await server.stop();
  await lite.close();
});

test('the schema can be applied again to a database that has it', async () => {
  const again = await openDb(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`);
  await again.close();
});

const url = () => `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
const reopen = async () => (await openDb(url())).close();
const hasIndex = async () => (await db.query(`select 1 from pg_indexes where indexname = 'bookings_day'`)).length === 1;

test('an unchanged schema is not applied again', async () => {
  await db.query('drop index bookings_day');
  await reopen();
  assert.equal(await hasIndex(), false);
});

test('a changed schema is applied, adding new columns to existing tables', async () => {
  await db.query('alter table login_attempts drop column if exists client');
  await db.query(`update schema_version set hash = 'an older release'`);
  await reopen();
  assert.equal(await hasIndex(), true);
  await db.query(`select client from login_attempts`);
});

test('a database from before schema_version is brought up to date', async () => {
  await db.query('drop table if exists schema_version');
  await db.query('drop index if exists bookings_day');
  await reopen();
  assert.equal(await hasIndex(), true);
  assert.equal((await db.query('select 1 from schema_version')).length, 1);
});

test('every table has row level security switched on', async () => {
  const tables = await db.query<{ relname: string; relrowsecurity: boolean }>(
    `select relname, relrowsecurity from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace`);
  for (const name of ['schema_version', 'booking_requests']) assert.ok(tables.some((t) => t.relname === name), name);
  assert.deepEqual(tables.filter((t) => !t.relrowsecurity), []);
});

test('a booking goes from request to confirmed, and a login makes a session', async () => {
  const manager = await createUser(db, { name: 'Maya', email: 'maya@example.com', password: 'test-password-1', role: 'manager' });
  const asha = await createUser(db, { name: 'Asha', email: 'asha@example.com', password: 'test-password-1', role: 'staff' });
  await b.setWeekly(db, asha, [{ weekday: 3, start: 17 * 60, end: 22 * 60 }]);
  const { id, token } = await b.createBooking(db, {
    serviceType: 'hourly', endDay: '2026-12-02', eventType: 'Kitty party', city: 'Raipur', location: 'Test Cafe', childNames: 'Mira, Kabir', day: '2026-12-02',
    start: 18 * 60, duration: 120, childAges: [3, 5], parentName: 'Ananya', phone: '9876543210', email: '',
    emergencyName: 'Ravi', emergencyPhone: '9123456780', address: '', notes: '',
  }, now);
  await b.acceptBooking(db, id, asha);
  await b.approve(db, id, manager);
  await b.markPaid(db, id, manager);

  const row = (await b.getByToken(db, token))!;
  assert.deepEqual([row.status, row.child_ages, row.assigned, row.total], ['confirmed', [3, 5], 1, 1798]);
  assert.equal(typeof row.created_at, 'string');
  assert.ok(Math.abs(new Date(row.created_at).getTime() - Date.now()) < 60_000);
  assert.deepEqual((await b.bookingsWithStatus(db, ['confirmed', 'completed'])).map((x) => x.id), [id]);
  assert.deepEqual(await b.bookingsWithStatus(db, ['declined']), []);
  assert.deepEqual((await b.history(db, id)).map((e) => e.action), ['requested', 'accepted', 'approved', 'paid']);
  await assert.rejects(b.approve(db, id, manager),
    (e) => e instanceof UserError && e.message === 'This booking cannot be marked approved from its current state.');

  const session = await login(db, 'asha@example.com', 'test-password-1');
  assert.equal((await userForToken(db, session))?.id, asha);
  await logout(db, session);
  assert.equal(await userForToken(db, session), null);
});

test('a transaction that fails leaves nothing behind and the pool still works', async () => {
  const count = async () => (await db.query<{ n: number }>('select count(*)::int as n from login_attempts'))[0].n;
  const insert = (t: Db) => t.query('insert into login_attempts (email) values ($1)', ['rollback@example.com']);
  await assert.rejects(db.tx(async (t) => { await insert(t); throw new Error('stop'); }), /stop/);
  await assert.rejects(db.tx(async (t) => { await insert(t); await t.query('select 1 / $1::int', [0]); }), /division by zero/);
  assert.equal(await count(), 0);
  await db.tx(insert);
  assert.equal(await count(), 1);
});

test('no named prepared statements, which a transaction pooler cannot keep', async () => {
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from pg_prepared_statements');
  assert.equal(n, 0);
});

// A throwaway self-signed certificate, and a front end that speaks Postgres' TLS upgrade.
// The IPv4-mapped address reaches this machine but is not on the "local, no TLS" list.
const hasOpenssl = (() => { try { execFileSync('openssl', ['version']); return true; } catch { return false; } })();

async function tlsFront(subjectAltName: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tlc-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=tlc-test',
    '-addext', `subjectAltName=${subjectAltName}`, '-keyout', join(dir, 'key'), '-out', join(dir, 'cert')], { stdio: 'ignore' });
  const key = readFileSync(join(dir, 'key'), 'utf8');
  const cert = readFileSync(join(dir, 'cert'), 'utf8');
  rmSync(dir, { recursive: true });
  const front = net.createServer((raw) => {
    raw.once('data', () => {
      raw.write('S');
      const secure = new tls.TLSSocket(raw, { isServer: true, key, cert });
      const back = net.connect(port, '127.0.0.1');
      secure.pipe(back).pipe(secure);
      secure.on('error', () => back.destroy());
      back.on('error', () => secure.destroy());
    });
  });
  await new Promise<void>((done) => front.listen(0, '127.0.0.1', done));
  const url = `postgres://postgres:postgres@[::ffff:127.0.0.1]:${(front.address() as net.AddressInfo).port}/postgres`;
  return { url, cert, close: () => front.close() };
}

async function withCa(cert: string | undefined, run: () => Promise<void>) {
  const before = process.env.DATABASE_CA_CERT;
  if (cert) process.env.DATABASE_CA_CERT = cert.replaceAll('\n', '\\n');
  else delete process.env.DATABASE_CA_CERT;
  try { await run(); } finally {
    if (before === undefined) delete process.env.DATABASE_CA_CERT;
    else process.env.DATABASE_CA_CERT = before;
  }
}

test('over TLS: an unknown certificate is refused and DATABASE_CA_CERT trusts it', { skip: !hasOpenssl }, async () => {
  const front = await tlsFront('IP:::ffff:127.0.0.1');
  try {
    await withCa(undefined, async () => {
      await assert.rejects(openDb(`${front.url}?sslmode=no-verify`), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    });
    await withCa(front.cert, async () => {
      const secure = await openDb(`${front.url}?sslmode=disable`);
      assert.deepEqual(await secure.query('select $1::int as n', [7]), [{ n: 7 }]);
      await secure.close();
    });
  } finally { front.close(); }
});

test('over TLS: a trusted certificate for another host is refused', { skip: !hasOpenssl }, async () => {
  const front = await tlsFront('DNS:db.example.com');
  try {
    await withCa(front.cert, async () => {
      await assert.rejects(openDb(front.url), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    });
  } finally { front.close(); }
});
