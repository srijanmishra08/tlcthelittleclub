import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { SCHEMA } from './schema.ts';

export type Db = {
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

const nested = () => { throw new Error('Nested transactions are not supported'); };

const SCHEMA_HASH = createHash('sha256').update(SCHEMA).digest('hex');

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
  const lite = new PGlite(dataDir);
  const run = (q: Pick<PGlite, 'query'>) =>
    async <T>(sql: string, params?: unknown[]) => (await q.query<T>(sql, params as any[])).rows;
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
  const pool = new pg.Pool(poolConfig(url));
  // Without a listener, a connection dropped while idle would take the process down.
  pool.on('error', (error: Error & { code?: string }) =>
    console.error('Idle database connection lost:', error.code ?? error.name));
  const run = (q: pg.Pool | pg.PoolClient) =>
    async <T>(sql: string, params?: unknown[]) => (await q.query(sql, params as any[])).rows as T[];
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
