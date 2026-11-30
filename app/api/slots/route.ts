import { availableSlots } from '../../../lib/bookings.ts';
import { DURATIONS, MAX_CHILDREN, isCity, isDay, istNow } from '../../../lib/rules.ts';
import { db } from '../../../lib/server.ts';

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const city = q.get('city') ?? '';
  const day = q.get('day') ?? '';
  const duration = Number(q.get('duration'));
  const children = Number(q.get('children'));
  if (!isCity(city) || !isDay(day) || !DURATIONS.includes(duration) || !Number.isInteger(children) || children < 1 || children > MAX_CHILDREN) {
    return Response.json({ error: 'Bad request' }, { status: 400 });
  }
  return Response.json({ slots: await availableSlots(await db(), { city, day, duration, children }, istNow()) });
}
