'use server';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { createBooking, getBooking } from '../../lib/bookings.ts';
import { UserError } from '../../lib/errors.ts';
import { notifyNewBooking } from '../../lib/notify.ts';
import { istNow, parseBookingInput } from '../../lib/rules.ts';
import { clientIp, db } from '../../lib/server.ts';

export type FormState = { errors: Record<string, string>; message: string };

export async function submitBooking(_: FormState, form: FormData): Promise<FormState> {
  // Honeypot: people never see this field, so anything in it is a bot.
  if (form.get('website')) return { errors: {}, message: 'Could not send the request.' };
  const parsed = parseBookingInput(Object.fromEntries(form));
  if (!parsed.ok) return { errors: parsed.errors, message: 'Please check the highlighted fields.' };
  let id: number;
  let token: string;
  try {
    ({ id, token } = await createBooking(await db(), parsed.value, istNow(), await clientIp()));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { errors: {}, message: e.message };
  }
  // Sent after the response, so the parent never waits for (or sees) the manager's email.
  const h = await headers();
  const site = `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('host')}`;
  after(async () => {
    const booking = await getBooking(await db(), id);
    if (booking) await notifyNewBooking(booking, site);
  });
  redirect(`/booking/${token}`);
}
