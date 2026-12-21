import { signIn } from '../actions.ts';
import { ErrorNote } from '../../ui/parts.tsx';
import Submit from '../../ui/Submit.tsx';

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="narrow">
      <h1>Manager sign in</h1>
      <ErrorNote message={error} />
      <form action={signIn} className="card">
        <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="username" required /></div>
        <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required /></div>
        <Submit>Sign in</Submit>
      </form>
    </main>
  );
}
