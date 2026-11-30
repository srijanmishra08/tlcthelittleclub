import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { assignedStaff, freeStaff, getBooking, history } from '../../../../lib/bookings.ts';
import { STATUS_LABEL, staffNeeded } from '../../../../lib/rules.ts';
import { db, requireUser } from '../../../../lib/server.ts';
import { ErrorNote, Tag, TeamNav, when } from '../../../ui/parts.tsx';
import { approve, assign, cancel, complete, decline, markPaid, unassign } from '../../actions.ts';
import Submit from '../../../ui/Submit.tsx';

export default async function BookingAdmin({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const user = await requireUser('manager');
  const id = Number((await params).id);
  const database = await db();
  const b = Number.isInteger(id) ? await getBooking(database, id) : null;
  if (!b) notFound();
  const { error } = await searchParams;
  const [assigned, log] = await Promise.all([assignedStaff(database, id), history(database, id)]);
  const need = staffNeeded(b.child_ages.length);
  const open = ['requested', 'staff_accepted', 'manager_accepted', 'confirmed'].includes(b.status);
  const free = open && assigned.length < need ? await freeStaff(database, b.city, b.day, b.start_min, b.end_min, b.end_day ?? b.day) : [];

  const h = await headers();
  const link = `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('host')}/booking/${b.token}`;
  const message = `Hi ${b.parent_name}, your TLC booking for ${when(b)} is now: ${STATUS_LABEL[b.status]}. Details: ${link}`;

  const action = (label: string, run: (f: FormData) => Promise<void>, ghost = false, confirm?: string) => (
    <form action={run}><input type="hidden" name="bookingId" value={b.id} /><Submit className={ghost ? 'ghost' : ''} confirm={confirm}>{label}</Submit></form>
  );

  return (
    <>
      <TeamNav user={user} />
      <main className="narrow">
        <p><Link href={`/admin?day=${b.day}`}>← Calendar</Link></p>
        <ErrorNote message={error} />
        <h1>Booking #{b.id}</h1>
        <p><Tag status={b.status} /></p>
        <div className="card">
          <dl>
            <dt>When</dt><dd>{when(b)}</dd>
            <dt>Occasion</dt><dd>{b.event_type}</dd>
            <dt>Where</dt><dd>{b.location}, {b.city}</dd>
            <dt>Parent</dt><dd>{b.parent_name}<br /><a href={`tel:+91${b.phone}`}>{b.phone}</a><br />{b.email || 'No email'}{b.address && <><br />{b.address}</>}</dd>
            <dt>Emergency</dt><dd>{b.emergency_name}, <a href={`tel:+91${b.emergency_phone}`}>{b.emergency_phone}</a></dd>
            <dt>Children</dt><dd>{b.child_names}, age {b.child_ages.join(', ')}</dd>
            <dt>Health &amp; care</dt><dd>{b.notes || '–'}</dd>
            <dt>Fee</dt><dd>₹{b.total} (advance ₹{b.advance})</dd>
            <dt>Terms</dt><dd>Accepted {new Date(b.consent_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} (version {b.terms_version})</dd>
          </dl>
        </div>

        <h2>Caregivers ({assigned.length}/{need})</h2>
        {assigned.map((s) => (
          <form action={unassign} className="card row between" key={s.id}>
            <input type="hidden" name="bookingId" value={b.id} /><input type="hidden" name="staffId" value={s.id} />
            <span>{s.name}</span>{open && <Submit className="ghost small" confirm={`Remove ${s.name} from this booking?`}>Remove</Submit>}
          </form>
        ))}
        {open && assigned.length < need && (free.length ? (
          <form action={assign} className="card row">
            <input type="hidden" name="bookingId" value={b.id} />
            <select name="staffId" aria-label="Caregiver" style={{ width: 'auto' }}>
              {free.map((s) => <option value={s.id} key={s.id}>{s.name}</option>)}
            </select>
            <Submit>Assign</Submit>
          </form>
        ) : <p className="muted">No caregiver is free at this time.</p>)}

        <h2>Next step</h2>
        <div className="row">
          {b.status === 'staff_accepted' && action('Approve booking', approve)}
          {b.status === 'manager_accepted' && action('Mark advance received', markPaid)}
          {b.status === 'confirmed' && action('Mark completed', complete)}
          {['requested', 'staff_accepted'].includes(b.status) && action('Decline', decline, true, 'Decline this booking request?')}
          {['manager_accepted', 'confirmed'].includes(b.status) && action('Cancel booking', cancel, true, 'Cancel this booking? The caregiver is freed and it cannot be undone.')}
          <a className="btn ghost" target="_blank" rel="noopener noreferrer"
            href={`https://wa.me/91${b.phone}?text=${encodeURIComponent(message)}`}>Send update on WhatsApp</a>
        </div>
        <p className="muted">Parent’s status page: <a href={`/booking/${b.token}`}>{link}</a></p>

        <h2>History</h2>
        <ul>
          {log.map((e, i) => (
            <li key={i}>{e.action}{e.actor && ` by ${e.actor}`} · {new Date(e.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</li>
          ))}
        </ul>
      </main>
    </>
  );
}
