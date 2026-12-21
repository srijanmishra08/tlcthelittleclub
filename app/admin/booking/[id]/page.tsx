import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getBooking } from '../../../../lib/bookings.ts';
import { db, requireUser } from '../../../../lib/server.ts';
import { TeamNav, when } from '../../../ui/parts.tsx';

export default async function BookingAdmin({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser('manager');
  const id = Number((await params).id);
  const b = Number.isInteger(id) ? await getBooking(await db(), id, user.city) : null;
  if (!b) notFound();
  const message = `Hi ${b.parent_name}, thanks for your enquiry #${b.id} with TLC for ${when(b)}. We'd love to discuss your childcare needs.`;

  return (
    <>
      <TeamNav user={user} />
      <main className="narrow">
        <p><Link href={`/admin?day=${b.day}`}>← Calendar</Link></p>
        <h1>Enquiry #{b.id}</h1>
        <div className="card">
          <dl>
            <dt>Service</dt><dd>{b.service_type === 'day' ? 'Day service' : 'Hourly'}</dd>
            <dt>When</dt><dd>{when(b)} ({b.end_min - b.start_min} minutes)</dd>
            <dt>Occasion</dt><dd>{b.event_type}</dd>
            <dt>Where</dt><dd>{b.location}, {b.city}</dd>
            <dt>Parent</dt><dd>{b.parent_name}<br /><a href={`tel:+91${b.phone}`}>{b.phone}</a><br />{b.email || 'No email'}{b.address && <><br />{b.address}</>}</dd>
            <dt>Emergency</dt><dd>{b.emergency_name}, <a href={`tel:+91${b.emergency_phone}`}>{b.emergency_phone}</a></dd>
            <dt>Children</dt><dd>{b.child_names}, age {b.child_ages.join(', ')}</dd>
            <dt>Health &amp; care</dt><dd>{b.notes || '–'}</dd>
            <dt>Terms</dt><dd>Accepted {new Date(b.consent_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} (version {b.terms_version})</dd>
            <dt>Submitted</dt><dd>{new Date(b.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</dd>
          </dl>
        </div>
        <a className="btn" target="_blank" rel="noopener noreferrer" href={`https://wa.me/91${b.phone}?text=${encodeURIComponent(message)}`}>Contact parent on WhatsApp</a>
      </main>
    </>
  );
}
