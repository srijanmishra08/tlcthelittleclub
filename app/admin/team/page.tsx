import Link from 'next/link';
import { listStaff } from '../../../lib/bookings.ts';
import { CITIES } from '../../../lib/rules.ts';
import { db, requireUser } from '../../../lib/server.ts';
import { ErrorNote, TeamNav } from '../../ui/parts.tsx';
import { addStaff, toggleStaff } from '../actions.ts';
import Submit from '../../ui/Submit.tsx';

export default async function Team({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await requireUser('manager');
  const { error } = await searchParams;
  const staff = await listStaff(await db());
  return (
    <>
      <TeamNav user={user} />
      <main className="narrow">
        <ErrorNote message={error} />
        <h1>Caregivers</h1>
        {staff.map((s) => (
          <div className="card row between" key={s.id}>
            <div><strong>{s.name}</strong> {!s.active && <span className="tag">Inactive</span>}<div className="muted">{s.city} · {s.email}</div></div>
            <div className="row">
              <Link className="btn ghost" href={`/admin/team/${s.id}`}>Hours</Link>
              <form action={toggleStaff}>
                <input type="hidden" name="staffId" value={s.id} /><input type="hidden" name="active" value={String(!s.active)} />
                <Submit className="ghost" confirm={s.active ? `Deactivate ${s.name}? They are signed out and stop getting requests.` : undefined}>
                  {s.active ? 'Deactivate' : 'Activate'}
                </Submit>
              </form>
            </div>
          </div>
        ))}
        <form action={addStaff} className="card">
          <h3>Add caregiver</h3>
          <div className="two">
            <div className="field">
              <label htmlFor="sc">City</label>
              <select id="sc" name="city">{CITIES.map((c) => <option key={c}>{c}</option>)}</select>
            </div>
            <div className="field"><label htmlFor="sn">Name</label><input id="sn" name="name" required /></div>
            <div className="field"><label htmlFor="se">Email</label><input id="se" name="email" type="email" autoComplete="off" required /></div>
            <div className="field"><label htmlFor="sp">Temporary password (8+ characters)</label><input id="sp" name="password" type="password" autoComplete="new-password" minLength={8} required /></div>
          </div>
          <Submit>Add caregiver</Submit>
        </form>
      </main>
    </>
  );
}
