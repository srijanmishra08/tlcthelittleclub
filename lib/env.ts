type Env = Record<string, string | undefined>;

/**
 * The Postgres connection string. `DATABASE_URL` is set by hand; `POSTGRES_URL` is what the
 * Supabase integration for Vercel fills in, so nobody has to copy the database password.
 */
export const databaseUrl = (env: Env): string | undefined =>
  env.DATABASE_URL || env.POSTGRES_URL || undefined;

export type DatabaseChoice =
  | { kind: 'postgres'; url: string }
  | { kind: 'supabase'; url: string; key: string; accessToken?: string }
  | { kind: 'embedded' };

/**
 * Which database to use: a connection string if there is one, else the Supabase project's URL and
 * secret key (no database password needed), else, except on Vercel, the embedded database.
 */
export function databaseChoice(env: Env): DatabaseChoice {
  const url = databaseUrl(env);
  if (url) return { kind: 'postgres', url };
  if (env.SUPABASE_URL && env.SUPABASE_SECRET_KEY) {
    return { kind: 'supabase', url: env.SUPABASE_URL, key: env.SUPABASE_SECRET_KEY, ...(env.SUPABASE_ACCESS_TOKEN && { accessToken: env.SUPABASE_ACCESS_TOKEN }) };
  }
  if (env.VERCEL) {
    throw Object.assign(
      new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY (or DATABASE_URL) for this Vercel environment.'),
      { code: 'DATABASE_URL_MISSING' });
  }
  return { kind: 'embedded' };
}
