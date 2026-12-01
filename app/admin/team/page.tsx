import Link from 'next/link';
import { listStaff } from '../../../lib/bookings.ts';
import { CITIES } from '../../../lib/rules.ts';
import { db, requireUser } from '../../../lib/server.ts';
import { ErrorNote, TeamNav } from '../../ui/parts.tsx';
import { addStaff, changeStaffEmail, deleteStaff, resetPassword } from '../actions.ts';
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
        {!staff.length && <p className="muted">No caregivers yet. Add one below.</p>}
        {staff.map((s) => (
          <div className="card" key={s.id}>
            <div className="row between">
              <div>
                <strong>{s.name}</strong> {!s.active && <span className="tag s-requested">Cannot sign in: set a new password</span>}
                <div className="muted">{s.city} · {s.email}</div>
              </div>
              <div className="row">
                <Link className="btn ghost" href={`/admin/team/${s.id}`}>Hours</Link>
                <form action={deleteStaff}>
                  <input type="hidden" name="staffId" value={s.id} />
                  <Submit className="ghost danger"
                    confirm={`Delete ${s.name}? This cannot be undone. Any upcoming bookings they are on will need another caregiver.`}>
                    Delete
                  </Submit>
                </form>
              </div>
            </div>
            <details>
              <summary>Change email</summary>
              <form action={changeStaffEmail} className="row">
                <input type="hidden" name="staffId" value={s.id} />
                <input name="email" type="email" autoComplete="off" required placeholder="New email" aria-label={`New email for ${s.name}`} style={{ width: 'auto', flex: 1 }} />
                <Submit>Save email</Submit>
              </form>
            </details>
            <details>
              <summary>Change password</summary>
              <form action={resetPassword} className="row">
                <input type="hidden" name="staffId" value={s.id} />
                <input name="password" type="password" autoComplete="new-password" minLength={8} required
                  placeholder="New password (8+ characters)" aria-label={`New password for ${s.name}`} style={{ width: 'auto', flex: 1 }} />
                <Submit>Save password</Submit>
              </form>
            </details>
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
            <div className="field"><label htmlFor="sp">Password (8+ characters)</label><input id="sp" name="password" type="password" autoComplete="new-password" minLength={8} required /></div>
          </div>
          <Submit>Add caregiver</Submit>
        </form>
      </main>
    </>
  );
}
