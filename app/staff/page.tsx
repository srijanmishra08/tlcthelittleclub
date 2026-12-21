import { redirect } from 'next/navigation';
import { currentUser } from '../../lib/server.ts';

export default async function Staff() {
  const user = await currentUser();
  redirect(user?.role === 'manager' ? '/admin' : '/staff/login');
}
