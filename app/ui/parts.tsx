import Link from 'next/link';
import { fmtDay, fmtTime } from '../../lib/rules.ts';
import type { Booking } from '../../lib/bookings.ts';
import type { User } from '../../lib/auth.ts';
import { signOut } from '../staff/actions.ts';
import AutoRefresh from './AutoRefresh.tsx';
import Flash from './Flash.tsx';
import Submit from './Submit.tsx';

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
      <strong>TLC {user.city} Manager</strong>
      <Link href="/admin">Calendar</Link>
      <Link href="/staff/password">Account</Link>
      <span className="muted">{user.name}</span>
      <form action={signOut}><Submit className="ghost small">Sign out</Submit></form>
    </nav>
    <Flash />
    <AutoRefresh />
    </>
  );
}

export function BookingLine({ b, children }: { b: Booking; children?: React.ReactNode }) {
  return (
    <div className="card row between">
      <div>
        <strong>{b.parent_name} · {when(b)}</strong>
        <div className="muted">
          {b.service_type === 'day' && 'Day service · '}{b.event_type} · {b.city} · {b.location && `${b.location} · `}{b.child_ages.length} child(ren), age {b.child_ages.join(', ')}
        </div>
      </div>
      <div className="row">{children}</div>
    </div>
  );
}
