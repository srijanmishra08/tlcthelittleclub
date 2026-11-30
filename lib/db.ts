import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { fromDatabase } from './errors.ts';
import { SCHEMA } from './schema.ts';

export type Db = {
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Only for applying the schema. Changes that need a transaction are functions in lib/schema.ts. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

const nested = () => { throw new Error('Nested transactions are not supported'); };

const SCHEMA_HASH = createHash('sha256').update(SCHEMA).digest('hex');

/**
 * What `npm run setup-sql` writes to supabase/setup.sql: the schema, and the record that it was
 * applied, which openSupabase checks. Run in one transaction in the Supabase SQL editor.
 */
export function setupSql(): string {
  return `-- Generated from lib/schema.ts by \`npm run setup-sql\`. Do not edit by hand.
-- Run all of it in Supabase: SQL Editor > New query > paste > Run. Run it again whenever it changes.
begin;
select pg_advisory_xact_lock(727274);
${SCHEMA.trim()}
delete from schema_version;
insert into schema_version (hash) values ('${SCHEMA_HASH}');
notify pgrst, 'reload schema';
commit;
`;
}

/**
 * Timestamps come back as ISO 8601 text, the way they arrive through JSON from Supabase, so that
 * every backend returns the same shapes. Postgres sends '2026-11-30 10:00:00.5+00'; JSON has
 * '2026-11-30T10:00:00.5+00:00'.
 */
const isoTimestamp = (text: string) => text.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00');
const TIMESTAMPTZ = 1184;
const TIMESTAMP = 1114;
const DATE = 1082;
const asText = (text: string) => text;

/**
 * Applies the schema only when its text has changed: `alter table` takes exclusive locks, which
 * every cold start would otherwise make live requests wait for. Call inside a transaction.
 * `exec` must accept several statements at once.
 */
async function applySchema(db: Pick<Db, 'query'>, exec: (sql: string) => Promise<unknown>) {
  const [{ found }] = await db.query<{ found: boolean }>(`select to_regclass('schema_version') is not null as found`);
  if (found && (await db.query('select 1 from schema_version where hash = $1', [SCHEMA_HASH])).length) return;
  await exec(SCHEMA);
  await db.query('delete from schema_version');
  await db.query('insert into schema_version (hash) values ($1)', [SCHEMA_HASH]);
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];

/** `code` is what gets logged: these messages never repeat the value that was wrong. */
const configError = (code: string, message: string) => Object.assign(new Error(message), { code });

function parseUrl(url: string) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') throw new Error();
    return {
      host: u.hostname.replace(/^\[|\]$/g, '') || 'localhost',
      port: Number(u.port || 5432),
      user: decodeURIComponent(u.username) || undefined,
      password: decodeURIComponent(u.password) || undefined,
      database: decodeURIComponent(u.pathname.slice(1)) || undefined,
    };
  } catch {
    // The original error carries the whole string, password included, so it is not passed on.
    throw configError('DATABASE_URL_INVALID',
      'DATABASE_URL is not a postgresql:// connection string. Percent-encode special characters in the password.');
  }
}

/**
 * The parts of the URL are handed to `pg` one by one, never the string itself: `pg` would let
 * `?sslmode=` and friends replace the TLS settings chosen here. Other query parameters are ignored.
 */
export function poolConfig(url: string, caCert = process.env.DATABASE_CA_CERT): pg.PoolConfig {
  const server = parseUrl(url);
  const ca = caCert?.replace(/\\n/g, '\n').trim();
  if (ca && !ca.includes('-----BEGIN CERTIFICATE-----')) {
    throw configError('DATABASE_CA_CERT_INVALID', 'DATABASE_CA_CERT must be the PEM text of the certificate.');
  }
  return {
    ...server,
    ssl: LOCAL_HOSTS.includes(server.host) ? false : { rejectUnauthorized: true, ...(ca && { ca }) },
    // Serverless: every instance has its own pool, so keep it small and let go quickly.
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  };
}

/**
 * With a connection string: real Postgres. Without: embedded Postgres (PGlite),
 * kept in `dataDir`, or in memory when that is omitted.
 */
export async function openDb(url?: string, dataDir?: string): Promise<Db> {
  return url ? openPostgres(url) : openEmbedded(dataDir);
}

async function openEmbedded(dataDir?: string): Promise<Db> {
  // One options object: PGlite ignores a second argument when the first is not a string.
  const lite = new PGlite({ dataDir, parsers: { [TIMESTAMPTZ]: isoTimestamp, [TIMESTAMP]: isoTimestamp, [DATE]: asText } });
  const run = (q: Pick<PGlite, 'query'>) => async <T>(sql: string, params?: unknown[]) => {
    try {
      return (await q.query<T>(sql, params as any[])).rows;
    } catch (error) {
      throw fromDatabase(error);
    }
  };
  await lite.transaction((t) => applySchema({ query: run(t as any) }, (sql) => t.exec(sql)));
  return {
    query: run(lite),
    tx: (fn) => lite.transaction((t) => fn({ query: run(t as any), tx: nested, close: nested })) as any,
    close: () => lite.close(),
  };
}

// Must stay safe behind a transaction-mode pooler (Supabase, port 6543): no named prepared
// statements, and nothing that is expected to outlive a transaction.
async function openPostgres(url: string): Promise<Db> {
  const types = {
    getTypeParser: ((oid: number, format?: string) =>
      oid === TIMESTAMPTZ || oid === TIMESTAMP ? isoTimestamp : oid === DATE ? asText
        : pg.types.getTypeParser(oid, format as any)) as typeof pg.types.getTypeParser,
  };
  const pool = new pg.Pool({ ...poolConfig(url), types });
  // Without a listener, a connection dropped while idle would take the process down.
  pool.on('error', (error: Error & { code?: string }) =>
    console.error('Idle database connection lost:', error.code ?? error.name));
  const run = (q: pg.Pool | pg.PoolClient) => async <T>(sql: string, params?: unknown[]) => {
    try {
      return (await q.query(sql, params as any[])).rows as T[];
    } catch (error) {
      throw fromDatabase(error);
    }
  };
  const tx: Db['tx'] = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const result = await fn({ query: run(client), tx: nested, close: nested });
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  };
  // The advisory lock stops two cold starts creating the same tables at once.
  try {
    await tx(async (db) => {
      await db.query('select pg_advisory_xact_lock(727274)');
      await applySchema(db, (sql) => db.query(sql)); // pg runs several statements when given no parameters
    });
  } catch (error) {
    await pool.end(); // the caller retries with a new pool
    throw error;
  }
  return { query: run(pool), tx, close: () => pool.end() };
}

// ---------- Supabase over HTTP, with only the project URL and its secret key ----------

const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

function scalarText(value: unknown): string {
  if (typeof value === 'string') {
    if (value.includes('\0')) throw new Error('A query parameter contains a NUL character, which Postgres cannot store.');
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('A query parameter is not a finite number.');
    return String(value);
  }
  if (typeof value === 'boolean') return String(value);
  throw new Error(`A query parameter of type ${Array.isArray(value) ? 'nested array' : typeof value} is not supported.`);
}

/** A Postgres array literal: '{"a","b",NULL}', every element quoted so that nothing in it is syntax. */
const arrayText = (values: unknown[]) =>
  `{${values.map((v) => (v === null || v === undefined ? 'NULL' : `"${scalarText(v).replace(/[\\"]/g, '\\$&')}"`)).join(',')}}`;

/**
 * Puts the parameters into the SQL as quoted literals, in one pass so that a value containing `$2`
 * is not read as a placeholder. Literals stay untyped, as parameters sent apart from the SQL are,
 * so Postgres infers each type from where it is used. tlc_sql turns standard_conforming_strings on,
 * so a backslash in a literal is just a backslash. Errors never repeat a value. `undefined` is NULL,
 * as it is with `pg`.
 */
export function inlineParams(sql: string, params: unknown[] = []): string {
  const used = new Set<number>();
  const text = sql.replace(/\$(\d+)/g, (_, digits: string) => {
    const n = Number(digits);
    if (n < 1 || n > params.length) throw new Error(`Query parameter $${n} has no value.`);
    used.add(n);
    const value = params[n - 1];
    if (value === null || value === undefined) return 'NULL';
    return quoted(Array.isArray(value) ? arrayText(value) : scalarText(value));
  });
  if (used.size !== params.length) throw new Error('A query parameter is not used in the SQL.');
  return text;
}

const outdated = () => configError('SCHEMA_OUTDATED',
  'The database is not set up for this version of the app: run supabase/setup.sql in the Supabase SQL editor.');

/**
 * Supabase through its HTTP API (PostgREST), for hosts that have the project URL and secret key
 * but no database password. Each query is one call to tlc_sql, so each is its own transaction;
 * anything that needs more is a function in lib/schema.ts. The schema cannot be applied this way:
 * supabase/setup.sql is run by hand, and opening checks that it is the current one.
 */
/**
 * Supabase over its REST API with the project's secret key. With an access token (Supabase account
 * > Access Tokens) a project whose tables are missing or out of date is set up automatically
 * through the Management API; without one it reports SCHEMA_OUTDATED.
 */
export async function openSupabase(
  url: string, secretKey: string, fetchImpl: typeof fetch = fetch, accessToken = '',
): Promise<Db> {
  let project: URL;
  try {
    project = new URL(url);
    const local = LOCAL_HOSTS.includes(project.hostname.replace(/^\[|\]$/g, ''));
    if (!(project.protocol === 'https:' || (local && project.protocol === 'http:'))) throw new Error();
  } catch {
    throw configError('SUPABASE_URL_INVALID', 'SUPABASE_URL must be the https:// address of the Supabase project.');
  }
  if (!secretKey.startsWith('sb_secret_')) {
    throw configError('SUPABASE_SECRET_KEY_INVALID',
      'SUPABASE_SECRET_KEY must be a secret key (sb_secret_...), not the publishable key.');
  }
  const endpoint = `${project.origin}/rest/v1/rpc/tlc_sql`;
  // Taken out of anything the server says before it goes into an error.
  const hide = (text: string, q: string) =>
    [secretKey, url, project.origin, project.host, q].reduce((t, s) => (s ? t.replaceAll(s, '[hidden]') : t), text);

  const query: Db['query'] = async <T>(sql: string, params?: unknown[]) => {
    const q = inlineParams(sql, params);
    let response: Response;
    let body: any;
    try {
      // apikey only: Supabase refuses sb_ keys in an Authorization header.
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { apikey: secretKey, 'content-type': 'application/json' },
        body: JSON.stringify({ q }),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await response.text();
      try { body = JSON.parse(text); } catch { body = undefined; }
    } catch (error) {
      // The original error, or its cause, can name the host: only a code is kept.
      const e = error as Error & { cause?: { code?: unknown } };
      const code = e.name === 'TimeoutError' ? 'SUPABASE_TIMEOUT'
        : typeof e.cause?.code === 'string' ? e.cause.code : 'SUPABASE_UNREACHABLE';
      throw configError(code, 'Supabase did not answer.');
    }
    if (!response.ok) {
      const message = typeof body?.message === 'string' ? body.message : '';
      const userFacing = fromDatabase({ message });
      if (userFacing instanceof Error) throw userFacing;
      const code = typeof body?.code === 'string' && body.code ? body.code : `HTTP_${response.status}`;
      throw configError(code, `Supabase query failed${message ? `: ${hide(message, q).slice(0, 300)}` : '.'}`);
    }
    if (!Array.isArray(body)) throw configError('SUPABASE_BAD_RESPONSE', 'Supabase answered with something other than rows.');
    return body as T[];
  };

  const current = async () => {
    try {
      return (await query<{ hash: string }>('select hash from schema_version')).some((r) => r.hash === SCHEMA_HASH);
    } catch (error) {
      // No tlc_sql (PGRST202) or no table: the project has not been set up.
      if (['PGRST202', '42883', '42P01', '42501'].includes((error as { code?: string }).code ?? '')) return false;
      throw error;
    }
  };

  const setUp = async () => {
    const ref = project.hostname.endsWith('.supabase.co') ? project.hostname.split('.')[0] : '';
    if (!ref) throw configError('SUPABASE_SETUP_NO_PROJECT', 'Automatic setup needs a https://<ref>.supabase.co SUPABASE_URL.');
    let response: Response;
    try {
      response = await fetchImpl(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query: setupSql() }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw configError((error as Error).name === 'TimeoutError' ? 'SUPABASE_SETUP_TIMEOUT' : 'SUPABASE_SETUP_UNREACHABLE',
        'Could not reach the Supabase Management API.');
    }
    // The body is not repeated: it may echo the request.
    if (!response.ok) throw configError(`SUPABASE_SETUP_HTTP_${response.status}`, 'Supabase refused the automatic setup.');
    console.log('Supabase project set up from lib/schema.ts');
  };

  if (!(await current())) {
    if (!accessToken) throw outdated();
    await setUp();
    // PostgREST reloads its schema cache shortly after; wait for the new functions to appear.
    let ready = false;
    for (let i = 0; i < 10 && !(ready = await current()); i++) await new Promise((r) => setTimeout(r, 500));
    if (!ready) throw outdated();
  }

  return {
    query,
    tx: async () => { throw new Error('Transactions are not available over the Supabase API: use a function in lib/schema.ts.'); },
    close: async () => {},
  };
}
