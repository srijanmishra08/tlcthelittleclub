'use server';
import * as bookings from '../../lib/bookings.ts';
import { createUser, setPassword } from '../../lib/auth.ts';
import { istNow, type City } from '../../lib/rules.ts';
import { attempt, db, requireUser } from '../../lib/server.ts';
import type { Db } from '../../lib/db.ts';

const text = (form: FormData, key: string) => String(form.get(key) ?? '');
const num = (form: FormData, key: string) => Number(form.get(key));

async function onBooking(form: FormData, run: (d: Db, id: number, managerId: number) => Promise<unknown>) {
  const user = await requireUser('manager');
  const id = num(form, 'bookingId');
  await attempt(`/admin/booking/${id}`, async () => run(await db(), id, user.id));
}

export async function approve(form: FormData) { await onBooking(form, bookings.approve); }
export async function decline(form: FormData) { await onBooking(form, bookings.decline); }
export async function markPaid(form: FormData) { await onBooking(form, bookings.markPaid); }
export async function complete(form: FormData) { await onBooking(form, bookings.complete); }
export async function cancel(form: FormData) { await onBooking(form, bookings.cancel); }
export async function assign(form: FormData) {
  await onBooking(form, (d, id, managerId) => bookings.acceptBooking(d, id, num(form, 'staffId'), managerId));
}
export async function unassign(form: FormData) {
  await onBooking(form, (d, id, managerId) => bookings.unassign(d, id, num(form, 'staffId'), managerId));
}

async function onTeam(back: string, run: (d: Db) => Promise<unknown>) {
  await requireUser('manager');
  await attempt(back, async () => run(await db()));
}

export async function addStaff(form: FormData) {
  await onTeam('/admin/team', (d) => createUser(d, {
    name: text(form, 'name'), email: text(form, 'email'), password: text(form, 'password'), role: 'staff',
    city: text(form, 'city') as City,
  }));
}
export async function toggleStaff(form: FormData) {
  await onTeam('/admin/team', (d) => bookings.setStaffActive(d, num(form, 'staffId'), text(form, 'active') === 'true', istNow()));
}
export async function changeCity(form: FormData) {
  const id = num(form, 'staffId');
  await onTeam(`/admin/team/${id}`, (d) => bookings.setStaffCity(d, id, text(form, 'city') as City, istNow()));
}
export async function resetPassword(form: FormData) {
  const id = num(form, 'staffId');
  await onTeam(`/admin/team/${id}`, async (d) => {
    // Staff accounts only: this form must not be able to change a manager's password.
    if ((await bookings.listStaff(d)).some((s) => s.id === id)) await setPassword(d, id, text(form, 'password'));
  });
}
