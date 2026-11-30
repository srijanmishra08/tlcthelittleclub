import Link from 'next/link';
import { notFound } from 'next/navigation';
import { listStaff } from '../../../../lib/bookings.ts';
import { CITIES, istNow } from '../../../../lib/rules.ts';
import { db, requireUser } from '../../../../lib/server.ts';
import Availability from '../../../ui/Availability.tsx';
import { ErrorNote, TeamNav } from '../../../ui/parts.tsx';
import { changeCity, resetPassword } from '../../actions.ts';
import Submit from '../../../ui/Submit.tsx';

export default async function Caregiver({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const user = await requireUser('manager');
  const id = Number((await params).id);
  const person = (await listStaff(await db())).find((s) => s.id === id);
  if (!person) notFound();
  const { error } = await searchParams;
  return (
    <>
      <TeamNav user={user} />
      <main className="narrow">
        <p><Link href="/admin/team">← Team</Link></p>
        <ErrorNote message={error} />
        <h1>{person.name}</h1>
        <form action={changeCity} className="card row">
          <input type="hidden" name="staffId" value={person.id} />
          <label htmlFor="city" style={{ margin: 0 }}>City</label>
          <select id="city" name="city" defaultValue={person.city} key={person.city} style={{ width: 'auto' }}>
            {CITIES.map((c) => <option key={c}>{c}</option>)}
          </select>
          <Submit>Save city</Submit>
        </form>
        <Availability staffId={person.id} today={istNow().day} />
        <h2>Reset password</h2>
        <form action={resetPassword} className="card row">
          <input type="hidden" name="staffId" value={person.id} />
          <input name="password" type="password" autoComplete="new-password" minLength={8} required aria-label="New password" style={{ width: 'auto' }} />
          <Submit>Set password</Submit>
        </form>
      </main>
    </>
  );
}
