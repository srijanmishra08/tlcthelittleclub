import { WEEKDAYS, fmtDay } from '../../lib/rules.ts';
import { weeklyFor, timeOffFor } from '../../lib/bookings.ts';
import { db } from '../../lib/server.ts';
import { saveHours, addDayOff, removeDayOff } from '../staff/actions.ts';
import Submit from './Submit.tsx';

const hhmm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Weekly hours and days off. Used by caregivers for themselves and by managers for anyone. */
export default async function Availability({ staffId, today }: { staffId: number; today: string }) {
  const database = await db();
  const [hours, off] = await Promise.all([weeklyFor(database, staffId), timeOffFor(database, staffId, today)]);
  const weekly = new Map(hours.map((w) => [w.weekday, w]));
  return (
    <>
      <h2>Weekly hours</h2>
      <form action={saveHours} className="card">
        <input type="hidden" name="staffId" value={staffId} />
        <p className="muted">Leave a day blank if not available. A finish time of 12:00 am means midnight.</p>
        <table>
          <thead><tr><th>Day</th><th>From</th><th>To</th></tr></thead>
          <tbody>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => {
              const w = weekly.get(d);
              return (
                <tr key={d}>
                  <td>{WEEKDAYS[d]}</td>
                  <td><input type="time" step={1800} name={`from${d}`} aria-label={`${WEEKDAYS[d]} from`} defaultValue={w ? hhmm(w.start_min) : ''} /></td>
                  <td><input type="time" step={1800} name={`to${d}`} aria-label={`${WEEKDAYS[d]} to`} defaultValue={w ? hhmm(w.end_min) : ''} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p><Submit>Save hours</Submit></p>
      </form>

      <h2>Days off</h2>
      <div className="card">
        <form action={addDayOff} className="row">
          <input type="hidden" name="staffId" value={staffId} />
          <input type="date" name="day" min={today} required aria-label="Day off" style={{ width: 'auto' }} />
          <Submit>Add day off</Submit>
        </form>
        {off.map(({ day }) => (
          <form action={removeDayOff} className="row" key={day} style={{ marginTop: 8 }}>
            <input type="hidden" name="staffId" value={staffId} />
            <input type="hidden" name="day" value={day} />
            <span>{fmtDay(day)}</span><Submit className="ghost small">Remove</Submit>
          </form>
        ))}
      </div>
    </>
  );
}
