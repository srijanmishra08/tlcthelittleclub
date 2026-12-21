import { mkdirSync } from 'node:fs';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { openDb, openSupabase, type Db } from './db.ts';
import { databaseChoice } from './env.ts';
import { ensureManager, userForToken, SESSION_DAYS, type Role, type User } from './auth.ts';
import { UserError } from './errors.ts';
import { platformIp } from './ip.ts';

const COOKIE = 'tlc_session';
const shared = globalThis as { tlcDb?: Promise<Db> };

/** A connection string, else the Supabase URL and secret key, else (not on Vercel) the embedded database. */
async function open(): Promise<Db> {
  const choice = databaseChoice(process.env);
  if (choice.kind === 'postgres') return openDb(choice.url);
  if (choice.kind === 'supabase') return openSupabase(choice.url, choice.key, fetch, choice.accessToken);
  mkdirSync('.data', { recursive: true });
  return openDb(undefined, '.data/pg');
}

async function start(): Promise<Db> {
  const database = await open();
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (ADMIN_EMAIL && ADMIN_PASSWORD) await ensureManager(database, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  const { DELHI_MANAGER_EMAIL, DELHI_MANAGER_PASSWORD } = process.env;
  if (DELHI_MANAGER_EMAIL && DELHI_MANAGER_PASSWORD) await ensureManager(database, {
    email: DELHI_MANAGER_EMAIL, password: DELHI_MANAGER_PASSWORD, name: 'Delhi Manager', city: 'Delhi',
  });
  return database;
}

export function db(): Promise<Db> {
  shared.tlcDb ??= start().catch((error) => {
    shared.tlcDb = undefined;
    throw error;
  });
  return shared.tlcDb;
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  return platformIp((name) => h.get(name));
}

export const sessionToken = async () => (await cookies()).get(COOKIE)?.value ?? '';

export async function setSession(token: string) {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
    path: '/', maxAge: SESSION_DAYS * 86_400,
  });
}

export const clearSession = async () => { (await cookies()).delete(COOKIE); };

export async function currentUser(): Promise<User | null> {
  const token = await sessionToken();
  return token ? userForToken(await db(), token) : null;
}

/** Every protected page and every server action must call this: actions are public endpoints. */
export async function requireUser(role?: Role): Promise<User> {
  const user = await currentUser();
  if (!user) redirect('/staff/login');
  if (role && user.role !== role) redirect(user.role === 'manager' ? '/admin' : '/staff/login');
  return user;
}

/** Runs an action, then returns to `back` with any user-facing error in the URL, or goes to `done`. */
export async function attempt(back: string, action: () => Promise<unknown>, done = back, ok: string | (() => string) = ''): Promise<never> {
  let error = '';
  try {
    await action();
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    error = e.message;
  }
  const add = (url: string, key: string, value: string) => `${url}${url.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(value)}`;
  const message = typeof ok === 'function' ? ok() : ok;
  redirect(error ? add(back, 'error', error) : message ? add(done, 'ok', message) : done);
}
