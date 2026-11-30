// The Supabase adapter creating its own tables through the Management API when given an access token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { openSupabase } from '../lib/db.ts';
import { databaseChoice } from '../lib/env.ts';

const PROJECT = 'https://abcdefghijklmnop.supabase.co';
const KEY = 'sb_secret_TESTONLY0123456789abcdef';
const TOKEN = 'sbp_TESTONLYtoken0123456789';

type Call = { url: string; headers: Headers; body: any };

/** PostgREST plus the Management API's run-a-query endpoint, both on one embedded database. */
function supabase(lite: PGlite, calls: Call[], managementStatus = 200): typeof fetch {
  return (async (url: string | URL | Request, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url: String(url), headers: new Headers(init.headers), body });
    if (String(url).startsWith('https://api.supabase.com/')) {
      if (managementStatus !== 200) return Response.json({ message: 'nope' }, { status: managementStatus });
      await lite.exec(body.query);
      return Response.json([]);
    }
    try {
      const { rows } = await lite.query<{ r: unknown }>('select tlc_sql($1) as r', [body.q]);
      return Response.json(rows[0].r);
    } catch (e) {
      const error = e as Error & { code?: string };
      if (error.code === '42883') return Response.json({ code: 'PGRST202', message: 'no function' }, { status: 404 });
      return Response.json({ code: error.code, message: error.message }, { status: 400 });
    }
  }) as typeof fetch;
}

test('an empty project is set up on first start when an access token is given', async () => {
  const lite = new PGlite();
  const calls: Call[] = [];
  const db = await openSupabase(PROJECT, KEY, supabase(lite, calls), TOKEN);
  const setup = calls.find((c) => c.url.startsWith('https://api.supabase.com/'))!;
  assert.equal(setup.url, 'https://api.supabase.com/v1/projects/abcdefghijklmnop/database/query');
  assert.equal(setup.headers.get('authorization'), `Bearer ${TOKEN}`);
  assert.equal(setup.headers.get('apikey'), null);
  assert.match(setup.body.query, /create table if not exists bookings/);
  assert.deepEqual(await db.query('select count(*)::int as n from bookings'), [{ n: 0 }]);
  await lite.close();
});

test('a project already up to date is not set up again', async () => {
  const lite = new PGlite();
  await openSupabase(PROJECT, KEY, supabase(lite, []), TOKEN);
  const calls: Call[] = [];
  await openSupabase(PROJECT, KEY, supabase(lite, calls), TOKEN);
  assert.equal(calls.filter((c) => c.url.startsWith('https://api.supabase.com/')).length, 0);
  await lite.close();
});

test('without a token an empty project still reports SCHEMA_OUTDATED', async () => {
  const lite = new PGlite();
  await assert.rejects(openSupabase(PROJECT, KEY, supabase(lite, [])), { code: 'SCHEMA_OUTDATED' });
  await lite.close();
});

test('a rejected token gives a code and never repeats the token', async () => {
  const lite = new PGlite();
  const error = await openSupabase(PROJECT, KEY, supabase(lite, [], 401), TOKEN).catch((e) => e);
  assert.equal(error.code, 'SUPABASE_SETUP_HTTP_401');
  assert.ok(!inspect(error).includes(TOKEN));
  await lite.close();
});

test('SUPABASE_ACCESS_TOKEN is picked up from the environment', () => {
  const choice = databaseChoice({ SUPABASE_URL: PROJECT, SUPABASE_SECRET_KEY: KEY, SUPABASE_ACCESS_TOKEN: TOKEN });
  assert.equal((choice as { accessToken?: string }).accessToken, TOKEN);
});

test('service_role gets the table and sequence rights the functions need, even without default grants', async () => {
  const lite = new PGlite();
  await lite.exec('create role service_role nologin');
  await openSupabase(PROJECT, KEY, supabase(lite, []), TOKEN);
  const [r] = (await lite.query<{ t: boolean; s: boolean; f: boolean }>(`select
    has_table_privilege('service_role', 'bookings', 'select, insert, update, delete') as t,
    has_sequence_privilege('service_role', 'bookings_id_seq', 'usage') as s,
    has_function_privilege('service_role', 'tlc_sql(text)', 'execute') as f`)).rows;
  assert.deepEqual(r, { t: true, s: true, f: true });
  await lite.close();
});

test('tables the key cannot read yet (42501, left by an earlier setup) are set up again', async () => {
  const lite = new PGlite();
  const calls: Call[] = [];
  const real = supabase(lite, calls);
  let setUp = false;
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith('https://api.supabase.com/')) setUp = true;
    else if (!setUp) return Response.json({ code: '42501', message: 'permission denied for table schema_version' }, { status: 403 });
    return real(url, init);
  }) as typeof fetch;
  await openSupabase(PROJECT, KEY, fake, TOKEN);
  assert.equal(setUp, true);
  await lite.close();
});
