// The Supabase adapter, against a stand-in for PostgREST: a fake fetch that runs the request's SQL
// through tlc_sql in an embedded Postgres set up from supabase/setup.sql. Not covered: the real
// PostgREST and gateway, and concurrency (PGlite runs one statement at a time, so the locks in the
// functions are exercised but not proven against parallel sessions).
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { inlineParams, openSupabase, setupSql, type Db } from '../lib/db.ts';
import { UserError } from '../lib/errors.ts';
import { changePassword, createUser, login, userForToken } from '../lib/auth.ts';
import * as b from '../lib/bookings.ts';
import { health } from '../lib/health.ts';

const PROJECT = 'https://abcdefghijklmnop.supabase.co';
const KEY = 'sb_secret_TESTONLY0123456789abcdef';
const PW = 'test-password-1';
const now = { day: '2026-11-30', min: 600 };

type Sent = { url: string; method?: string; headers: Headers; q: string };

/** Answers as PostgREST does: the function's jsonb as the body, or its error as JSON. */
function postgrest(lite: PGlite, sent: Sent[] = []): typeof fetch {
  return (async (url: string | URL | Request, init: RequestInit = {}) => {
    const q = JSON.parse(String(init.body)).q;
    sent.push({ url: String(url), method: init.method, headers: new Headers(init.headers), q });
    try {
      const { rows } = await lite.query<{ r: unknown }>('select tlc_sql($1) as r', [q]);
      return Response.json(rows[0].r);
    } catch (e) {
      const error = e as Error & { code?: string };
      if (error.code === '42883') {
        return Response.json({ code: 'PGRST202', message: 'Could not find the function public.tlc_sql(q) in the schema cache' }, { status: 404 });
      }
      return Response.json({ code: error.code, message: error.message, details: null, hint: null }, { status: 400 });
    }
  }) as typeof fetch;
}

let lite: PGlite;
let db: Db;
const sent: Sent[] = [];

before(async () => {
  lite = new PGlite();
  await lite.exec(setupSql());
  db = await openSupabase(PROJECT, KEY, postgrest(lite, sent));
});
after(async () => { await lite.close(); });

test('supabase/setup.sql is what `npm run setup-sql` writes', () => {
  assert.equal(readFileSync(new URL('../supabase/setup.sql', import.meta.url), 'utf8'), setupSql());
});

test('each request posts to tlc_sql with the key as apikey and no Authorization header', async () => {
  sent.length = 0;
  assert.deepEqual(await db.query('select $1::int as n', [7]), [{ n: 7 }]);
  const [request] = sent;
  assert.equal(request.url, `${PROJECT}/rest/v1/rpc/tlc_sql`);
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.get('apikey'), KEY);
  assert.equal(request.headers.get('content-type'), 'application/json');
  assert.equal(request.headers.get('authorization'), null);
  assert.deepEqual([...request.headers.keys()].sort(), ['apikey', 'content-type']);
  assert.equal(request.q, `select '7'::int as n`);
});

test('a booking goes from request to confirmed, and a login makes a session', async () => {
  const manager = await createUser(db, { name: 'Maya', email: 'maya@example.com', password: PW, role: 'manager' });
  const asha = await createUser(db, { name: 'Asha', email: 'asha@example.com', password: PW, role: 'staff' });
  await b.setWeekly(db, asha, [{ weekday: 3, start: 17 * 60, end: 22 * 60 }]);
  assert.deepEqual(await b.weeklyFor(db, asha), [{ weekday: 3, start_min: 1020, end_min: 1320 }]);
  assert.deepEqual(await b.freeStaff(db, 'Raipur', '2026-12-02', 1080, 1170), [{ id: asha, name: 'Asha' }]);
  assert.ok((await b.availableSlots(db, { city: 'Raipur', day: '2026-12-02', duration: 120, children: 2 }, now)).includes(18 * 60));

  const { id, token } = await b.createBooking(db, {
    serviceType: 'hourly', endDay: '2026-12-02', eventType: 'Kitty party', city: 'Raipur', location: 'Test Cafe', childNames: 'Mira, Kabir', day: '2026-12-02',
    start: 18 * 60, duration: 120, childAges: [3, 5], parentName: 'Ananya', phone: '9876543210', email: '',
    emergencyName: 'Ravi', emergencyPhone: '9123456780', address: '', notes: '',
  }, now, '203.0.113.5');
  assert.deepEqual((await b.openRequestsFor(db, asha, now)).map((r) => r.id), [id]);
  await b.acceptBooking(db, id, asha);
  await assert.rejects(b.markPaid(db, id, manager), (e) => e instanceof UserError && /cannot be marked paid/.test(e.message));
  await b.approve(db, id, manager);
  await b.markPaid(db, id, manager);

  const row = (await b.getByToken(db, token))!;
  assert.deepEqual([row.status, row.child_ages, row.assigned, row.total, row.advance], ['confirmed', [3, 5], 1, 1798, 899]);
  assert.equal(typeof row.created_at, 'string');
  assert.ok(Math.abs(new Date(row.created_at).getTime() - Date.now()) < 60_000);
  assert.deepEqual((await b.bookingsWithStatus(db, ['confirmed', 'completed'])).map((x) => x.id), [id]);
  assert.deepEqual(await b.bookingsWithStatus(db, ['declined']), []);
  const events = await b.history(db, id);
  assert.deepEqual(events.map((e) => [e.action, e.actor]), [['requested', null], ['accepted', 'Asha'], ['approved', 'Maya'], ['paid', 'Maya']]);
  assert.ok(!Number.isNaN(new Date(events[0].at).getTime()));
  assert.deepEqual((await b.scheduleFor(db, asha, now.day)).map((x) => x.location), ['Test Cafe']);

  const session = await login(db, 'asha@example.com', PW, '198.51.100.1');
  assert.equal((await userForToken(db, session))?.id, asha);
  const other = await login(db, 'asha@example.com', PW);
  await assert.rejects(changePassword(db, asha, 'nope-nope', 'new-password-1', session), /Current password/);
  await changePassword(db, asha, PW, 'new-password-1', session);
  assert.equal((await userForToken(db, session))?.id, asha);
  assert.equal(await userForToken(db, other), null);
  await assert.rejects(login(db, 'asha@example.com', PW), /Wrong/);
  assert.ok(await login(db, 'asha@example.com', 'new-password-1'));

  await b.unassign(db, id, asha, manager);
  await assert.rejects(b.unassign(db, 999_999, asha, manager), /cannot be changed/);
});

test('a USER: failure raised in a function becomes a UserError carrying only the message', async () => {
  const error = await db.query('select tlc_transition($1, $2, $3, $4, $5, $6)', [999_999, 1, ['requested'], 'declined', 'declined', null])
    .catch((e) => e);
  assert.ok(error instanceof UserError);
  assert.equal(error.message, 'This booking cannot be marked declined from its current state.');
});

test('other database errors pass through with their code', async () => {
  await assert.rejects(db.query('select 1 / $1::int as n', [0]), (e: Error & { code?: string }) => {
    assert.ok(!(e instanceof UserError));
    assert.equal(e.code, '22012');
    assert.match(e.message, /division by zero/);
    return true;
  });
});

test('arrays, = any($1), and values that need quoting arrive intact', async () => {
  const awkward = [`it's`, `back\\slash`, `"double"`, '$1 and $2', 'ünïcødé 🎈 नमस्ते', `'); drop table users; --`, 'a,b', '{c}', ''];
  for (const value of awkward) {
    assert.deepEqual(await db.query('select $1::text as v', [value]), [{ v: value }], value);
  }
  const [{ arr }] = await db.query('select $1::text[] as arr', [[...awkward, null]]);
  assert.deepEqual(arr, [...awkward, null]);
  assert.deepEqual(await db.query('select $1::int[] as a, $2::bool as t, $3::bool as f, $4::int as z, $5::float8 as x',
    [[1, -2, 3], true, false, null, 1.5]), [{ a: [1, -2, 3], t: true, f: false, z: null, x: 1.5 }]);
  assert.deepEqual(await db.query(`select v from unnest(array['a','b''c','d']) v where v = any($1) order by v`, [[`b'c`, 'd', 'x']]),
    [{ v: `b'c` }, { v: 'd' }]);
  assert.deepEqual(await db.query('select $1::text as a, $2::text as b', ['$2', '$1']), [{ a: '$2', b: '$1' }]);

  const staff = await createUser(db, { name: 'Bina', email: 'bina@example.com', password: PW, role: 'staff' });
  await b.setWeekly(db, staff, [{ weekday: 4, start: 600, end: 1200 }]);
  const notes = awkward.join(' | ');
  const { id } = await b.createBooking(db, {
    serviceType: 'hourly', endDay: '2026-12-03', eventType: 'Other', city: 'Raipur', location: `Flat 4, "Rose" Apts, O'Brien Rd \\ ₹`, childNames: 'Zoë', day: '2026-12-03',
    start: 660, duration: 60, childAges: [4], parentName: 'Ánanya', phone: '9876500001', email: '',
    emergencyName: 'Ravi', emergencyPhone: '9123456780', address: '', notes,
  }, now);
  const row = (await b.getBooking(db, id))!;
  assert.deepEqual([row.location, row.child_names, row.notes, row.child_ages],
    [`Flat 4, "Rose" Apts, O'Brien Rd \\ ₹`, 'Zoë', notes, [4]]);
});

test('parameters are inlined in one pass, and bad ones are refused without repeating them', () => {
  assert.equal(inlineParams('select $1 || $10, $2, $3, $4, $5, $6, $7, $8, $9', ['a', 2, 3, 4, 5, 6, 7, 8, 9, null]),
    `select 'a' || NULL, '2', '3', '4', '5', '6', '7', '8', '9'`);
  assert.equal(inlineParams('select $1, $2', [`o'k`, ['x', null, 'q"\\']]), `select 'o''k', '{"x",NULL,"q\\"\\\\"}'`);
  assert.equal(inlineParams('select $2, $1', [true, -1.5]), `select '-1.5', 'true'`);
  assert.throws(() => inlineParams('select $1, $2', ['a']), /\$2/);
  assert.throws(() => inlineParams('select $1', ['a', 'b']), /not used/);
  assert.throws(() => inlineParams('select $0', []), /\$0/);
  for (const bad of [Number.NaN, Infinity, { a: 1 }, [['deep-value']], 10n, 'nul\0here', ['nul\0here']]) {
    assert.throws(() => inlineParams('select $1', [bad]), (e: Error) => !e.message.includes('deep-value') && !e.message.includes('here'));
  }
});

test('errors never repeat the key, the project address or the SQL', async () => {
  const sql = 'select * from no_such_table_for_this_test where secret_column = $1';
  const failures: (() => Promise<unknown>)[] = [
    () => db.query(sql, ['x']),
    () => openSupabase(PROJECT, KEY, (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND', hostname: 'abcdefghijklmnop.supabase.co' } }); }) as typeof fetch),
    () => openSupabase(PROJECT, KEY, (async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }) as typeof fetch),
    () => openSupabase(PROJECT, KEY, (async () => Response.json({ message: `Invalid API key ${KEY} for ${PROJECT}` }, { status: 401 })) as typeof fetch),
    () => openSupabase(PROJECT, KEY, (async () => new Response('<html>bad gateway</html>', { status: 502 })) as typeof fetch),
    () => openSupabase(`${PROJECT}/?key=${KEY}`.replace('https:', 'ftp:'), KEY),
    () => openSupabase(PROJECT, 'sb_publishable_abcdef'),
  ];
  const codes = [];
  for (const run of failures) {
    const error = await run().then(() => assert.fail('should have failed'), (e) => e);
    const shown = inspect(error, { depth: 5 }) + String(error.stack) + JSON.stringify(error);
    for (const secret of [KEY, 'abcdefghijklmnop', 'no_such_table_for_this_test where', 'secret_column']) {
      assert.ok(!shown.includes(secret), `${secret} in ${shown}`);
    }
    codes.push(error.code);
  }
  assert.deepEqual(codes, ['42P01', 'ENOTFOUND', 'SUPABASE_TIMEOUT', 'HTTP_401', 'HTTP_502', 'SUPABASE_URL_INVALID', 'SUPABASE_SECRET_KEY_INVALID']);
});

test('requests give up after 10 seconds', async () => {
  let signal: AbortSignal | undefined;
  const capture = (async (_url: string, init: RequestInit) => { signal = init.signal ?? undefined; return Response.json([]); }) as unknown as typeof fetch;
  const t = mock.method(AbortSignal, 'timeout');
  try {
    await openSupabase(PROJECT, KEY, capture).catch(() => {});
    assert.ok(signal);
    assert.deepEqual(t.mock.calls.map((c) => c.arguments), [[10_000]]);
  } finally { t.mock.restore(); }
});

test('there is no transaction over HTTP, and close does nothing', async () => {
  await assert.rejects(db.tx(async () => 1), /transaction/i);
  await db.close();
  assert.deepEqual(await db.query('select 1 as one'), [{ one: 1 }]);
});

test('a database without setup.sql, or with an older one, is reported as SCHEMA_OUTDATED', async () => {
  const empty = new PGlite();
  const older = new PGlite();
  await older.exec(setupSql());
  await older.exec(`update schema_version set hash = 'an older release'`);
  const log = mock.method(console, 'error', () => {});
  try {
    for (const target of [empty, older]) {
      await assert.rejects(openSupabase(PROJECT, KEY, postgrest(target)), (e: Error & { code?: string }) => {
        assert.equal(e.code, 'SCHEMA_OUTDATED');
        assert.match(e.message, /supabase\/setup\.sql/);
        assert.match(e.message, /SQL editor/i);
        return true;
      });
      const response = await health(() => openSupabase(PROJECT, KEY, postgrest(target)));
      assert.equal(response.status, 503);
    }
    assert.match(inspect(log.mock.calls.map((c) => c.arguments)), /SCHEMA_OUTDATED/);
  } finally {
    log.mock.restore();
    await empty.close();
    await older.close();
  }
});

test('only service_role may run the functions where Supabase roles exist', async () => {
  const supa = new PGlite();
  try {
    await supa.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
      grant execute on all functions in schema public to public;`);
    await supa.exec(setupSql());
    const functions = (await supa.query<{ sig: string }>(
      `select p.oid::regprocedure::text as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'tlc\\_%'`)).rows;
    assert.ok(functions.length >= 9, String(functions.length));
    for (const { sig } of functions) {
      for (const [role, allowed] of [['anon', false], ['authenticated', false], ['public', false], ['service_role', true]] as const) {
        const { rows } = await supa.query<{ ok: boolean }>(`select has_function_privilege($1, $2, 'execute') as ok`, [role, sig]);
        assert.equal(rows[0].ok, allowed, `${role} ${sig}`);
      }
    }
    await supa.exec('set role service_role');
    assert.deepEqual((await supa.query(`select tlc_sql('select 1 as one') as r`)).rows, [{ r: [{ one: 1 }] }]);
    await supa.exec('reset role; set role anon');
    await assert.rejects(supa.query(`select tlc_sql('select 1')`), /permission denied/);
  } finally { await supa.close(); }
});

test('tlc_sql returns rows for select, with and returning, and [] for other statements', async () => {
  const run = async (q: string) => (await lite.query<{ r: unknown }>('select tlc_sql($1) as r', [q])).rows[0].r;
  assert.deepEqual(await run('select 1 as a union all select 2 order by a'), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(await run('  WITH x as (select 3 as a) select a from x'), [{ a: 3 }]);
  assert.deepEqual(await run('select 1 as a where false'), []);
  assert.deepEqual(await run(`insert into login_attempts (email) values ('tlc@example.com') returning email`), [{ email: 'tlc@example.com' }]);
  assert.deepEqual(await run(`insert into login_attempts (email, client) values ('x@example.com', 'returning visitor')`), []);
  assert.deepEqual(await run(`delete from login_attempts where email in ('tlc@example.com', 'x@example.com')`), []);
  assert.deepEqual(await run(`select 'a\\b' as v`), [{ v: 'a\\b' }]);
});
