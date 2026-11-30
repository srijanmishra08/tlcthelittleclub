'use server';
import { redirect } from 'next/navigation';
import { createBooking } from '../../lib/bookings.ts';
import { UserError } from '../../lib/errors.ts';
import { istNow, parseBookingInput } from '../../lib/rules.ts';
import { clientIp, db } from '../../lib/server.ts';

export type FormState = { errors: Record<string, string>; message: string };

export async function submitBooking(_: FormState, form: FormData): Promise<FormState> {
  // Honeypot: people never see this field, so anything in it is a bot.
  if (form.get('website')) return { errors: {}, message: 'Could not send the request.' };
  const parsed = parseBookingInput(Object.fromEntries(form));
  if (!parsed.ok) return { errors: parsed.errors, message: 'Please check the highlighted fields.' };
  let token: string;
  try {
    ({ token } = await createBooking(await db(), parsed.value, istNow(), await clientIp()));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { errors: {}, message: e.message };
  }
  redirect(`/booking/${token}`);
}
