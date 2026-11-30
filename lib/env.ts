/**
 * The Postgres connection string. `DATABASE_URL` is set by hand; `POSTGRES_URL` is what the
 * Supabase integration for Vercel fills in, so nobody has to copy the database password.
 */
export const databaseUrl = (env: Record<string, string | undefined>): string | undefined =>
  env.DATABASE_URL || env.POSTGRES_URL || undefined;
