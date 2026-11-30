import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db.ts';
import { UserError } from './errors.ts';
import { isCity, type City } from './rules.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: string, len: number) => Promise<Buffer>;
export const SESSION_DAYS = 14;
const MAX_FAILURES = 5;

export type Role = 'staff' | 'manager';
export type User = { id: number; name: string; email: string; role: Role };

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const cleanEmail = (email: string) => email.trim().toLowerCase();

async function hashPassword(password: string): Promise<string> {
  if (password.length < 8) throw new UserError('Password needs at least 8 characters.');
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await scrypt(password, salt, 64), Buffer.from(hash, 'hex'));
}

export async function createUser(db: Db, u: { name: string; email: string; password: string; role: Role; city?: City }): Promise<number> {
  const city = u.city ?? 'Raipur';
  if (!isCity(city)) throw new UserError('Choose a city.');
  const name = u.name.trim();
  const email = cleanEmail(u.email);
  if (!name || !email.includes('@')) throw new UserError('Add a name and a valid email.');
  const hash = await hashPassword(u.password);
  const rows = await db.query<{ id: number }>(
    `insert into users (name, email, password_hash, role, city) values ($1,$2,$3,$4,$5)
     on conflict (email) do nothing returning id`,
    [name, email, hash, u.role, city],
  );
  if (!rows.length) throw new UserError('That email already has an account.');
  return rows[0].id;
}

export async function setPassword(db: Db, userId: number, password: string): Promise<void> {
  await db.query('update users set password_hash = $2 where id = $1', [userId, await hashPassword(password)]);
  await db.query('delete from sessions where user_id = $1', [userId]);
}

export async function login(db: Db, email: string, password: string): Promise<string> {
  const key = cleanEmail(email);
  const [{ n }] = await db.query<{ n: number }>(
    `select count(*)::int as n from login_attempts where email = $1 and at > now() - interval '15 minutes'`, [key]);
  if (n >= MAX_FAILURES) throw new UserError('Too many attempts. Try again in 15 minutes.');

  const [user] = await db.query<{ id: number; password_hash: string }>(
    'select id, password_hash from users where email = $1 and active', [key]);
  if (!user || !(await passwordMatches(password, user.password_hash))) {
    await db.query('insert into login_attempts (email) values ($1)', [key]);
    throw new UserError('Wrong email or password.');
  }
  await db.query('delete from login_attempts where email = $1', [key]);
  await db.query('delete from sessions where expires_at < now()');
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3::int))`,
    [sha256(token), user.id, SESSION_DAYS]);
  return token;
}

export async function userForToken(db: Db, token: string): Promise<User | null> {
  const [user] = await db.query<User>(
    `select u.id, u.name, u.email, u.role from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now() and u.active`, [sha256(token)]);
  return user ?? null;
}

export async function logout(db: Db, token: string): Promise<void> {
  await db.query('delete from sessions where token_hash = $1', [sha256(token)]);
}

/** Creates the first manager account from configuration; does nothing once any manager exists. */
export async function ensureManager(db: Db, c: { email: string; password: string; name?: string }): Promise<void> {
  const existing = await db.query(`select 1 from users where role = 'manager' limit 1`);
  if (!existing.length) await createUser(db, { name: c.name ?? 'Manager', email: c.email, password: c.password, role: 'manager' });
}
