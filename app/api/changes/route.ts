import { latestChange } from '../../../lib/bookings.ts';
import { currentUser, db } from '../../../lib/server.ts';

export const dynamic = 'force-dynamic';

/** A single number that goes up when any booking changes. For signed-in team members only. */
export async function GET() {
  const user = await currentUser();
  if (user?.role !== 'manager') return Response.json({ error: 'Sign in' }, { status: 401 });
  return Response.json({ v: await latestChange(await db(), user.city) }, { headers: { 'cache-control': 'no-store' } });
}
