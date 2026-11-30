import { openRequestsFor, scheduleFor } from '../../lib/bookings.ts';
import { istNow } from '../../lib/rules.ts';
import { db, requireUser } from '../../lib/server.ts';
import Availability from '../ui/Availability.tsx';
import { BookingLine, ErrorNote, TeamNav } from '../ui/parts.tsx';
import { accept, pass } from './actions.ts';

export default async function Staff({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await requireUser('staff');
  const { error } = await searchParams;
  const database = await db();
  const now = istNow();
  const open = await openRequestsFor(database, user.id, now);
  const mine = await scheduleFor(database, user.id, now.day);
  return (
    <>
      <TeamNav user={user} />
      <main>
        <ErrorNote message={error} />
        <h1>New requests</h1>
        {!open.length && <p className="muted">Nothing waiting for you.</p>}
        {open.map((b) => (
          <BookingLine b={b} key={b.id}>
            <form action={accept}><input type="hidden" name="bookingId" value={b.id} /><button>Accept</button></form>
            <form action={pass}><input type="hidden" name="bookingId" value={b.id} /><button className="ghost">Can’t take it</button></form>
          </BookingLine>
        ))}
        <h2>My schedule</h2>
        {!mine.length && <p className="muted">No upcoming bookings.</p>}
        {mine.map((b) => (
          <BookingLine b={b} key={b.id}>
            {b.status === 'confirmed' && (
              <span className="muted">
                {b.child_names} · Parent {b.parent_name}, <a href={`tel:+91${b.phone}`}>{b.phone}</a>
                <br />Emergency: {b.emergency_name}, <a href={`tel:+91${b.emergency_phone}`}>{b.emergency_phone}</a>
                {b.notes && <><br />Health &amp; care: {b.notes}</>}
              </span>
            )}
          </BookingLine>
        ))}
        <Availability staffId={user.id} today={now.day} />
      </main>
    </>
  );
}
