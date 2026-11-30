import Link from 'next/link';
import { bookingsBetween, bookingsWithStatus, dayRoster } from '../../lib/bookings.ts';
import { addDays, fmtDay, fmtTime, isDay, istNow, staffNeeded, weekdayOf } from '../../lib/rules.ts';
import { db, requireUser } from '../../lib/server.ts';
import { BookingLine, TeamNav } from '../ui/parts.tsx';

const shiftMonth = (month: string, by: number) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};

export default async function Admin({ searchParams }: { searchParams: Promise<{ month?: string; day?: string }> }) {
  const user = await requireUser('manager');
  const query = await searchParams;
  const today = istNow().day;
  const day = query.day && isDay(query.day) ? query.day : undefined;
  const month = query.month && isDay(`${query.month}-01`) ? query.month : (day ?? today).slice(0, 7);
  const selected = day ?? (today.startsWith(month) ? today : `${month}-01`);
  const first = `${month}-01`;
  const last = addDays(`${shiftMonth(month, 1)}-01`, -1);

  const database = await db();
  const [inMonth, onDay, roster, liveAll] = await Promise.all([
    bookingsBetween(database, first, last),
    bookingsBetween(database, selected, selected),
    dayRoster(database, selected),
    bookingsWithStatus(database, ['requested', 'staff_accepted', 'manager_accepted', 'confirmed']),
  ]);
  const live = liveAll
    .filter((b) => (b.end_day ?? b.day) >= today);
  const needsApproval = live.filter((b) => b.status === 'staff_accepted');
  const needsPayment = live.filter((b) => b.status === 'manager_accepted');
  const needsStaff = live.filter((b) => b.assigned < staffNeeded(b.child_ages.length));

  const days: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
  const title = new Date(`${first}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const queue = (heading: string, list: typeof live) => list.length > 0 && (
    <>
      <h2>{heading} ({list.length})</h2>
      {list.map((b) => (
        <BookingLine b={b} key={b.id}><Link className="btn ghost" href={`/admin/booking/${b.id}`}>Open</Link></BookingLine>
      ))}
    </>
  );

  return (
    <>
      <TeamNav user={user} />
      <main>
        <div className="row between">
          <h1>{title}</h1>
          <div className="row">
            <Link className="btn ghost" href={`/admin?month=${shiftMonth(month, -1)}`}>← Prev</Link>
            <Link className="btn ghost" href="/admin">Today</Link>
            <Link className="btn ghost" href={`/admin?month=${shiftMonth(month, 1)}`}>Next →</Link>
          </div>
        </div>
        <div className="cal">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div className="head" key={d}>{d}</div>)}
          {Array.from({ length: (weekdayOf(first) + 6) % 7 }, (_, i) => <div key={`pad${i}`} />)}
          {days.map((d) => {
            const list = inMonth.filter((b) => b.day <= d && d <= (b.end_day ?? b.day) && !['declined', 'cancelled'].includes(b.status));
            return (
              <Link key={d} href={`/admin?day=${d}`} aria-label={`${fmtDay(d)}, ${list.length} bookings`}
                className={`cell${d === selected ? ' selected' : ''}${d === today ? ' today' : ''}`}>
                <span className="num">{Number(d.slice(8))}</span>
                {list.slice(0, 3).map((b) => <span className={`tag s-${b.status}`} key={b.id}>{fmtTime(b.start_min)} {b.parent_name}</span>)}
                {list.length > 3 && <span className="muted">+{list.length - 3}</span>}
              </Link>
            );
          })}
        </div>

        <h2>{fmtDay(selected)}</h2>
        {!onDay.length && <p className="muted">No bookings this day.</p>}
        {onDay.map((b) => (
          <BookingLine b={b} key={b.id}><Link className="btn ghost" href={`/admin/booking/${b.id}`}>Open</Link></BookingLine>
        ))}
        <h3>Caregivers this day</h3>
        <div className="card scroll">
          {!roster.length ? <p className="muted">No caregivers yet. Add them under Team.</p> : (
            <table>
              <thead><tr><th>Caregiver</th><th>City</th><th>Available</th><th>Booked</th></tr></thead>
              <tbody>
                {roster.map((s) => (
                  <tr key={s.id}>
                    <td><Link href={`/admin/team/${s.id}`}>{s.name}</Link></td>
                    <td>{s.city}</td>
                    <td>{s.off ? 'Day off' : s.start_min === null ? 'Not working' : `${fmtTime(s.start_min)} – ${fmtTime(s.end_min!)}`}</td>
                    <td>{s.bookings.map((b) => (
                      <div key={b.id}><Link href={`/admin/booking/${b.id}`}>{fmtTime(b.start_min)} – {fmtTime(b.end_min)}</Link></div>
                    ))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {queue('Waiting for your approval', needsApproval)}
        {queue('Awaiting advance payment', needsPayment)}
        {queue('Still need a caregiver', needsStaff)}
      </main>
    </>
  );
}
