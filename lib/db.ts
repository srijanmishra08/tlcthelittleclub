import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { SCHEMA } from './schema.ts';

export type Db = {
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

const nested = () => { throw new Error('Nested transactions are not supported'); };

/**
 * With a connection string: real Postgres. Without: embedded Postgres (PGlite),
 * kept in `dataDir`, or in memory when that is omitted.
 */
export async function openDb(url?: string, dataDir?: string): Promise<Db> {
  return url ? openPostgres(url) : openEmbedded(dataDir);
}

async function openEmbedded(dataDir?: string): Promise<Db> {
  const lite = new PGlite(dataDir);
  await lite.exec(SCHEMA);
  const run = (q: Pick<PGlite, 'query'>) =>
    async <T>(sql: string, params?: unknown[]) => (await q.query<T>(sql, params as any[])).rows;
  return {
    query: run(lite),
    tx: (fn) => lite.transaction((t) => fn({ query: run(t as any), tx: nested, close: nested })) as any,
    close: () => lite.close(),
  };
}

async function openPostgres(url: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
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
  await tx(async (db) => {
    await db.query('select pg_advisory_xact_lock(727274)');
    await db.query(SCHEMA);
  });
  return { query: run(pool), tx, close: () => pool.end() };
}
