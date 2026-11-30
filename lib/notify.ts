// Tells the manager about a new request, by email through Resend (https://resend.com).
// The email carries no names, phone numbers or health notes: the manager opens the link for those.
import type { Booking } from './bookings.ts';
import { fmtDay, fmtTime } from './rules.ts';

type Env = Record<string, string | undefined>;

/** Returns whether an email was sent. Never throws: a booking must not fail because email did. */
export async function notifyNewBooking(b: Booking, site: string, env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const key = env.RESEND_API_KEY ?? '';
  const to = (env.NOTIFY_EMAIL || env.ADMIN_EMAIL || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!key.startsWith('re_') || !to.length) return false;

  const dates = b.end_day && b.end_day !== b.day ? `${fmtDay(b.day)} to ${fmtDay(b.end_day)}, daily` : fmtDay(b.day);
  const text = [
    `New booking request #${b.id}`,
    '',
    `When: ${dates} ${fmtTime(b.start_min)} - ${fmtTime(b.end_min)}`,
    `Service: ${b.service_type === 'day' ? 'Day service' : 'Hourly'}`,
    `City: ${b.city}`,
    `Occasion: ${b.event_type}`,
    `Children: ${b.child_ages.length}`,
    `Fee: ₹${b.total} (advance ₹${b.advance})`,
    '',
    `Open it: ${site}/admin/booking/${b.id}`,
  ].join('\n');

  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.NOTIFY_FROM || 'TLC Bookings <onboarding@resend.dev>',
        to, subject: `New TLC booking request #${b.id} (${b.city}, ${fmtDay(b.day)})`, text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    // Only the status: the body and errors can repeat the key or the addresses.
    if (!response.ok) console.error(`Booking email not sent: Resend answered ${response.status}`);
    return response.ok;
  } catch (error) {
    console.error('Booking email not sent:', (error as Error).name);
    return false;
  }
}
