import { requireUser } from '../../../lib/server.ts';
import { ErrorNote, TeamNav } from '../../ui/parts.tsx';
import { changeMyEmail, changeOwnPassword } from '../actions.ts';
import Submit from '../../ui/Submit.tsx';

export default async function Password({ searchParams }: { searchParams: Promise<{ error?: string; done?: string }> }) {
  const user = await requireUser('manager');
  const { error, done } = await searchParams;
  const field = (name: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <div className="field">
      <label htmlFor={props.id ?? name}>{label}</label>
      <input id={name} name={name} type="password" required {...props} />
    </div>
  );
  return (
    <>
      <TeamNav user={user} />
      <main className="narrow">
        <ErrorNote message={error} />
        {done && <p role="status">Password changed. Any other devices have been signed out.</p>}
        {user.role === 'manager' && (
          <>
            <h1>Change email</h1>
            <form action={changeMyEmail} className="card">
              <p className="muted">You sign in with <strong>{user.email}</strong>. Enquiry notifications go there too.</p>
              <div className="field">
                <label htmlFor="email">New email</label>
                <input id="email" name="email" type="email" autoComplete="off" required />
              </div>
              {field('current', 'Current password', { autoComplete: 'current-password', id: 'email-current' })}
              <Submit>Change email</Submit>
            </form>
          </>
        )}
        <h1>Change password</h1>
        <form action={changeOwnPassword} className="card">
          {field('current', 'Current password', { autoComplete: 'current-password' })}
          {field('password', 'New password (8+ characters)', { autoComplete: 'new-password', minLength: 8 })}
          {field('repeat', 'New password again', { autoComplete: 'new-password', minLength: 8 })}
          <Submit>Change password</Submit>
        </form>
      </main>
    </>
  );
}
