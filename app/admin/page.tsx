import Link from 'next/link';
import { bookingsBetween } from '../../lib/bookings.ts';
import { addDays, fmtDay, fmtTime, isDay, istNow, weekdayOf } from '../../lib/rules.ts';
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
  const [inMonth, onDay] = await Promise.all([
    bookingsBetween(database, first, last, user.city),
    bookingsBetween(database, selected, selected, user.city),
  ]);

  const days: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
  const title = new Date(`${first}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (
    <>
      <TeamNav user={user} />
      <main>
        <div className="row between">
          <h1>{user.city} enquiries · {title}</h1>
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
            const list = inMonth.filter((b) => b.day <= d && d <= (b.end_day ?? b.day));
            return (
              <Link key={d} href={`/admin?day=${d}`} aria-label={`${fmtDay(d)}, ${list.length} enquiries`}
                className={`cell${d === selected ? ' selected' : ''}${d === today ? ' today' : ''}`}>
                <span className="num">{Number(d.slice(8))}</span>
                {list.slice(0, 3).map((b) => <span className={"tag s-requested"} key={b.id}>{fmtTime(b.start_min)} {b.parent_name}</span>)}
                {list.length > 3 && <span className="muted">+{list.length - 3}</span>}
              </Link>
            );
          })}
        </div>

        <h2>{fmtDay(selected)}</h2>
        {!onDay.length && <p className="muted">No enquiries this day.</p>}
        {onDay.map((b) => (
          <BookingLine b={b} key={b.id}><Link className="btn ghost" href={`/admin/booking/${b.id}`}>Open</Link></BookingLine>
        ))}
      </main>
    </>
  );
}
