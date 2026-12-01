import Link from 'next/link';
import { STATUS_LABEL, fmtDay, fmtTime, staffNeeded } from '../../lib/rules.ts';
import type { Booking } from '../../lib/bookings.ts';
import type { User } from '../../lib/auth.ts';
import { signOut } from '../staff/actions.ts';
import AutoRefresh from './AutoRefresh.tsx';
import Flash from './Flash.tsx';
import Submit from './Submit.tsx';

export const Tag = ({ status }: { status: string }) => <span className={`tag s-${status}`}>{STATUS_LABEL[status]}</span>;

export const ErrorNote = ({ message }: { message?: string }) =>
  message ? <p className="alert" role="alert">{message}</p> : null;

export const when = (b: { day: string; end_day?: string | null; start_min: number; end_min: number }) => {
  const hours = `${fmtTime(b.start_min)} – ${fmtTime(b.end_min)}`;
  return b.end_day && b.end_day !== b.day
    ? `${fmtDay(b.day)} to ${fmtDay(b.end_day)}, daily ${hours}`
    : `${fmtDay(b.day)}, ${hours}`;
};

export function TeamNav({ user }: { user: User }) {
  return (
    <>
    <nav className="bar">
      <strong>TLC {user.role === 'manager' ? 'Manager' : 'Caregiver'}</strong>
      {user.role === 'manager' && (<><Link href="/admin">Calendar</Link><Link href="/admin/team">Team</Link></>)}
      {user.role === 'staff' && <Link href="/staff">Schedule</Link>}
      <Link href="/staff/password">{user.role === 'manager' ? 'Account' : 'Password'}</Link>
      <span className="muted">{user.name}</span>
      <form action={signOut}><Submit className="ghost small">Sign out</Submit></form>
    </nav>
    <Flash />
    <AutoRefresh />
    </>
  );
}

export function BookingLine({ b, children }: { b: Booking; children?: React.ReactNode }) {
  const need = staffNeeded(b.child_ages.length);
  return (
    <div className="card row between">
      <div>
        <strong>{when(b)}</strong> <Tag status={b.status} />
        <div className="muted">
          {b.service_type === 'day' && 'Day service · '}{b.event_type} · {b.city} · {b.location && `${b.location} · `}{b.child_ages.length} child(ren), age {b.child_ages.join(', ')} · caregivers {b.assigned}/{need}
        </div>
      </div>
      <div className="row">{children}</div>
    </div>
  );
}
