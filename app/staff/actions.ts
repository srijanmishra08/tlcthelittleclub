'use server';
import { redirect } from 'next/navigation';
import { changeOwnEmail, changePassword, login, logout } from '../../lib/auth.ts';
import * as bookings from '../../lib/bookings.ts';
import { parseWeekly } from '../../lib/rules.ts';
import { attempt, clearSession, clientIp, db, requireUser, sessionToken, setSession } from '../../lib/server.ts';
import { UserError } from '../../lib/errors.ts';

const text = (form: FormData, key: string) => String(form.get(key) ?? '');

export async function signIn(form: FormData) {
  let error = '';
  try {
    await setSession(await login(await db(), text(form, 'email'), text(form, 'password'), await clientIp()));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    error = e.message;
  }
  redirect(error ? `/staff/login?error=${encodeURIComponent(error)}` : '/staff');
}

export async function signOut() {
  await logout(await db(), await sessionToken());
  await clearSession();
  redirect('/staff/login');
}

/** For caregivers and managers alike, and only ever for the person signed in. */
export async function changeOwnPassword(form: FormData) {
  const user = await requireUser();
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

export async function accept(form: FormData) {
  const user = await requireUser('staff');
  await attempt('/staff', async () => bookings.acceptBooking(await db(), Number(form.get('bookingId')), user.id), undefined, 'Request accepted.');
}

export async function pass(form: FormData) {
  const user = await requireUser('staff');
  await attempt('/staff', async () => bookings.passBooking(await db(), Number(form.get('bookingId')), user.id), undefined, 'Request hidden.');
}

// Availability: caregivers can only change their own; managers may change anyone's.
async function target(form: FormData) {
  const user = await requireUser();
  return user.role === 'manager'
    ? { id: Number(form.get('staffId')), back: `/admin/team/${Number(form.get('staffId'))}` }
    : { id: user.id, back: '/staff' };
}

export async function saveHours(form: FormData) {
  const { id, back } = await target(form);
  await attempt(back, async () => bookings.setWeekly(await db(), id, parseWeekly((k) => text(form, k))), undefined, 'Hours saved.');
}

export async function addDayOff(form: FormData) {
  const { id, back } = await target(form);
  await attempt(back, async () => bookings.addTimeOff(await db(), id, text(form, 'day')), undefined, 'Day off added.');
}

export async function removeDayOff(form: FormData) {
  const { id, back } = await target(form);
  await attempt(back, async () => bookings.removeTimeOff(await db(), id, text(form, 'day')), undefined, 'Day off removed.');
}
