'use server';
import { redirect } from 'next/navigation';
import { changeOwnEmail, changePassword, login, logout, userForToken } from '../../lib/auth.ts';
import { attempt, clearSession, clientIp, db, requireUser, sessionToken, setSession } from '../../lib/server.ts';
import { UserError } from '../../lib/errors.ts';

const text = (form: FormData, key: string) => String(form.get(key) ?? '');

export async function signIn(form: FormData) {
  let error = '';
  try {
    const database = await db();
    const token = await login(database, text(form, 'email'), text(form, 'password'), await clientIp());
    if ((await userForToken(database, token))?.role !== 'manager') {
      await logout(database, token);
      throw new UserError('Manager access is required.');
    }
    await setSession(token);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    error = e.message;
  }
  redirect(error ? `/staff/login?error=${encodeURIComponent(error)}` : '/admin');
}

export async function signOut() {
  await logout(await db(), await sessionToken());
  await clearSession();
  redirect('/staff/login');
}

/** For caregivers and managers alike, and only ever for the person signed in. */
export async function changeOwnPassword(form: FormData) {
  const user = await requireUser('manager');
  await attempt('/staff/password', async () => {
    const next = text(form, 'password');
    // A manager has nobody to reset a mistyped password, so ask twice.
    if (next !== text(form, 'repeat')) throw new UserError('The two new passwords do not match.');
    await changePassword(await db(), user.id, text(form, 'current'), next, await sessionToken());
  }, '/staff/password?done=1');
}

export async function changeMyEmail(form: FormData) {
  const user = await requireUser('manager');
  await attempt('/staff/password', async () => changeOwnEmail(await db(), user.id, text(form, 'current'), text(form, 'email')),
    undefined, 'Email changed. Use it the next time you sign in.');
}
