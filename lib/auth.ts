import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db.ts';
import { UserError } from './errors.ts';
import { hashIp } from './ip.ts';
import { isCity, type City } from './rules.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: string, len: number) => Promise<Buffer>;
export const SESSION_DAYS = 14;
/** Per account and address; for password changes, per account. */
const MAX_FAILURES = 5;
/** Across all addresses: high, so that one stranger cannot lock somebody out. */
const MAX_PER_ACCOUNT = 50;
const MAX_EMAIL = 254;
const MAX_PASSWORD = 200;
/** Stands in for an unknown account, so that it costs the same scrypt as a real one. */
const NO_ACCOUNT = `${'0'.repeat(32)}:${'0'.repeat(128)}`;

export type Role = 'staff' | 'manager';
export type User = { id: number; name: string; email: string; role: Role };

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const cleanEmail = (email: string) => email.trim().toLowerCase();

function checkNewPassword(password: string) {
  if (password.length < 8) throw new UserError('Password needs at least 8 characters.');
  if (password.length > MAX_PASSWORD) throw new UserError(`Keep the password to ${MAX_PASSWORD} characters or fewer.`);
}

async function hashPassword(password: string): Promise<string> {
  checkNewPassword(password);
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
  if (!name || !email.includes('@') || email.length > MAX_EMAIL) throw new UserError('Add a name and a valid email.');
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

/**
 * Counts and records an attempt in one locked step, before the password is looked at, so that
 * parallel requests cannot all slip under the limit. A success clears it again.
 */
async function reserveAttempt(db: Db, key: string, client: string) {
  await db.query(`delete from login_attempts where at <= now() - interval '15 minutes'`);
  await db.tx(async (t) => {
    await t.query('select pg_advisory_xact_lock(1, hashtext($1))', [key]);
    const [{ mine, total }] = await t.query<{ mine: number; total: number }>(
      `select count(*) filter (where client = $2)::int as mine, count(*)::int as total
       from login_attempts where email = $1 and at > now() - interval '15 minutes'`, [key, client]);
    if (mine >= MAX_FAILURES || total >= MAX_PER_ACCOUNT) throw new UserError('Too many attempts. Try again in 15 minutes.');
    await t.query('insert into login_attempts (email, client) values ($1,$2)', [key, client]);
  });
}

export async function login(db: Db, email: string, password: string, ip = ''): Promise<string> {
  const key = cleanEmail(email);
  const wrong = () => new UserError('Wrong email or password.');
  // Every account has an '@', which also keeps these keys apart from the password-change ones.
  if (!key.includes('@') || key.length > MAX_EMAIL || password.length > MAX_PASSWORD) throw wrong();
  const client = hashIp(ip);
  await reserveAttempt(db, key, client);

  const [user] = await db.query<{ id: number; password_hash: string }>(
    'select id, password_hash from users where email = $1 and active', [key]);
  const matches = await passwordMatches(password, user?.password_hash ?? NO_ACCOUNT);
  if (!user || !matches) throw wrong();
  await db.query('delete from login_attempts where email = $1 and client = $2', [key, client]);
  await db.query('delete from sessions where expires_at < now()');
  const token = randomBytes(32).toString('base64url');
  // Only while the password is still the one just checked: a change made meanwhile ends all sessions.
  const made = await db.query(
    `insert into sessions (token_hash, user_id, expires_at)
     select $1, id, now() + make_interval(days => $3::int) from users
     where id = $2 and password_hash = $4 and active for share
     returning user_id`,
    [sha256(token), user.id, SESSION_DAYS, user.password_hash]);
  if (!made.length) throw wrong();
  return token;
}

/** Someone changing their own password. The session `token` stays; every other one ends. */
export async function changePassword(db: Db, userId: number, current: string, next: string, token: string): Promise<void> {
  checkNewPassword(next);
  const wrong = () => new UserError('Current password is wrong.');
  if (current.length > MAX_PASSWORD) throw wrong();
  const key = `change:${userId}`;
  await reserveAttempt(db, key, '');
  const [user] = await db.query<{ password_hash: string }>(
    'select password_hash from users where id = $1 and active', [userId]);
  if (!user || !(await passwordMatches(current, user.password_hash))) throw wrong();
  const hash = await hashPassword(next);
  await db.tx(async (t) => {
    const changed = await t.query('update users set password_hash = $2 where id = $1 and password_hash = $3 returning id',
      [userId, hash, user.password_hash]);
    if (!changed.length) throw wrong();
    await t.query('delete from sessions where user_id = $1 and token_hash <> $2', [userId, sha256(token)]);
    await t.query('delete from login_attempts where email = $1', [key]);
  });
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

/**
 * Creates the first manager account from configuration; does nothing once any manager exists.
 * A setting that cannot be used is logged, not thrown: this runs before every page.
 */
export async function ensureManager(db: Db, c: { email: string; password: string; name?: string }): Promise<void> {
  const existing = await db.query(`select 1 from users where role = 'manager' limit 1`);
  if (existing.length) return;
  try {
    await createUser(db, { name: c.name ?? 'Manager', email: c.email, password: c.password, role: 'manager' });
  } catch (error) {
    // Also what the loser of two simultaneous first starts gets. These messages repeat no values.
    if (!(error instanceof UserError)) throw error;
    console.error('First manager not created:', error.message);
  }
}
