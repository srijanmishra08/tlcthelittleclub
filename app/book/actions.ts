'use server';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { managerEmails } from '../../lib/auth.ts';
import { createBooking, getBooking } from '../../lib/bookings.ts';
import { enquiryWhatsAppUrl } from '../../lib/whatsapp.ts';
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
  try {
    ({ id } = await createBooking(await db(), parsed.value, istNow(), await clientIp()));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { errors: {}, message: e.message };
  }
  // Sent after the response, so the parent never waits for (or sees) the manager's email.
  const h = await headers();
  const site = `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('host')}`;
  after(async () => {
    const database = await db();
    const booking = await getBooking(database, id);
    // To the managers' current sign-in emails, unless NOTIFY_EMAIL says otherwise.
    if (booking) await notifyNewBooking(booking, site, { ...process.env, ADMIN_EMAIL: (await managerEmails(database, booking.city)).join(',') });
  });
  redirect(enquiryWhatsAppUrl(id, parsed.value));
}
