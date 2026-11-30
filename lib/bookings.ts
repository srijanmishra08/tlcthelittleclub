import { randomBytes } from 'node:crypto';
import type { Db } from './db.ts';
import { UserError } from './errors.ts';
import { hashIp } from './ip.ts';
import {
  SLOT_STEP, advanceFor, isCity, noticeOk, priceFor, staffNeeded, weekdayOf, isDay, type BookingInput, type City,
} from './rules.ts';
import { TERMS_VERSION } from './terms.ts';

type Now = { day: string; min: number };
export type Person = { id: number; name: string };
export type Booking = {
  id: number; token: string; status: string; event_type: string; city: City; location: string; child_names: string;
  terms_version: string; consent_at: Date;
  day: string; start_min: number; end_min: number; child_ages: number[]; parent_name: string; phone: string;
  email: string; emergency_name: string; emergency_phone: string; address: string; notes: string;
  total: number; advance: number; created_at: Date; assigned: number;
};

/** Statuses that keep a caregiver's time reserved and a request open. */
const LIVE = `('requested','staff_accepted','manager_accepted','confirmed')`;
const MAX_OPEN_PER_PHONE = 3;
const MAX_REQUESTS_PER_IP_PER_HOUR = 5;

const SELECT_BOOKING = `
  select b.*, (select count(*)::int from assignments a where a.booking_id = b.id) as assigned
  from bookings b`;

const log = (db: Db, bookingId: number, action: string, actor: number | null = null) =>
  db.query('insert into booking_events (booking_id, actor_id, action) values ($1,$2,$3)', [bookingId, actor, action]);

// ---------- caregiver availability ----------

export async function setWeekly(db: Db, staffId: number, rows: { weekday: number; start: number; end: number }[]) {
  if (rows.some((r) => !(r.start >= 0 && r.end <= 1440 && r.end > r.start))) {
    throw new UserError('Each day must end after it starts.');
  }
  await db.tx(async (t) => {
    await t.query('delete from weekly_availability where user_id = $1', [staffId]);
    for (const r of rows) {
      await t.query('insert into weekly_availability (user_id, weekday, start_min, end_min) values ($1,$2,$3,$4)',
        [staffId, r.weekday, r.start, r.end]);
    }
  });
}

export const weeklyFor = (db: Db, staffId: number) =>
  db.query<{ weekday: number; start_min: number; end_min: number }>(
    'select weekday, start_min, end_min from weekly_availability where user_id = $1 order by weekday', [staffId]);

export const timeOffFor = (db: Db, staffId: number, fromDay: string) =>
  db.query<{ day: string }>('select day from time_off where user_id = $1 and day >= $2 order by day', [staffId, fromDay]);

export async function addTimeOff(db: Db, staffId: number, day: string) {
  if (!isDay(day)) throw new UserError('Choose a date.');
  const booked = await db.query(
    `select 1 from assignments a join bookings b on b.id = a.booking_id
     where a.staff_id = $1 and b.day = $2 and b.status in ${LIVE}`, [staffId, day]);
  if (booked.length) throw new UserError('Already booked that day. A manager needs to reassign that booking first.');
  await db.query('insert into time_off (user_id, day) values ($1,$2) on conflict do nothing', [staffId, day]);
}

export const removeTimeOff = (db: Db, staffId: number, day: string) =>
  db.query('delete from time_off where user_id = $1 and day = $2', [staffId, day]);

export const freeStaff = (db: Db, city: City, day: string, start: number, end: number) =>
  db.query<Person>(
    `select u.id, u.name from users u
     join weekly_availability w on w.user_id = u.id and w.weekday = $2 and w.start_min <= $3 and w.end_min >= $4
     where u.role = 'staff' and u.active and u.city = $5
       and not exists (select 1 from time_off t where t.user_id = u.id and t.day = $1)
       and not exists (
         select 1 from assignments a join bookings b on b.id = a.booking_id
         where a.staff_id = u.id and b.day = $1 and b.status in ${LIVE} and b.start_min < $4 and b.end_min > $3)
     order by u.name`,
    [day, weekdayOf(day), start, end, city]);

export async function dayRoster(db: Db, day: string) {
  const staff = await db.query<Person & { city: City; start_min: number | null; end_min: number | null; off: boolean }>(
    `select u.id, u.name, u.city, w.start_min, w.end_min,
       exists (select 1 from time_off t where t.user_id = u.id and t.day = $1) as off
     from users u left join weekly_availability w on w.user_id = u.id and w.weekday = $2
     where u.role = 'staff' and u.active order by u.city, u.name`, [day, weekdayOf(day)]);
  return Promise.all(staff.map(async (s) => ({
    ...s,
    bookings: await db.query<{ id: number; start_min: number; end_min: number; status: string }>(
      `select b.id, b.start_min, b.end_min, b.status from assignments a join bookings b on b.id = a.booking_id
       where a.staff_id = $1 and b.day = $2 and b.status in ${LIVE} order by b.start_min`, [s.id, day]),
  })));
}

export async function availableSlots(db: Db, q: { city: City; day: string; duration: number; children: number }, now: Now) {
  const slots: number[] = [];
  const need = staffNeeded(q.children);
  // ponytail: one query per half hour (48 at most). Compute in one pass if the form ever feels slow.
  for (let start = 0; start + q.duration <= 1440; start += SLOT_STEP) {
    if (noticeOk(q.day, start, now) && (await freeStaff(db, q.city, q.day, start, start + q.duration)).length >= need) {
      slots.push(start);
    }
  }
  return slots;
}

// ---------- bookings ----------

export async function createBooking(
  db: Db, input: BookingInput, now: Now, ip = '',
): Promise<{ id: number; token: string }> {
  if (!noticeOk(input.day, input.start, now)) {
    throw new UserError('Bookings need at least 2 hours’ notice and can be made up to 60 days ahead.');
  }
  const end = input.start + input.duration;
  const children = input.childAges.length;
  if (end > 1440 || (await freeStaff(db, input.city, input.day, input.start, end)).length < staffNeeded(children)) {
    throw new UserError('That time is no longer available. Please pick another.');
  }
  const total = priceFor(input.city, input.duration, children);
  const token = randomBytes(24).toString('base64url');
  const client = hashIp(ip);
  await db.query(`delete from booking_requests where at <= now() - interval '1 hour'`);
  return db.tx(async (t) => {
    // Locked so parallel requests are counted one after another. Always phone first, then address.
    await t.query('select pg_advisory_xact_lock(2, hashtext($1))', [input.phone]);
    if (client) {
      await t.query('select pg_advisory_xact_lock(3, hashtext($1))', [client]);
      const [{ n }] = await t.query<{ n: number }>(
        `select count(*)::int as n from booking_requests where client = $1 and at > now() - interval '1 hour'`, [client]);
      if (n >= MAX_REQUESTS_PER_IP_PER_HOUR) {
        throw new UserError('Too many requests from your connection. Try again in an hour, or message us on WhatsApp.');
      }
    }
    const [{ n }] = await t.query<{ n: number }>(
      `select count(*)::int as n from bookings where phone = $1 and day >= $2 and status in ('requested','staff_accepted')`,
      [input.phone, now.day]);
    if (n >= MAX_OPEN_PER_PHONE) throw new UserError('You already have open requests with us. We will be in touch.');

    const [{ id }] = await t.query<{ id: number }>(
      `insert into bookings (token, location, day, start_min, end_min, child_ages, parent_name, phone, email,
         emergency_name, emergency_phone, address, notes, total, advance, child_names, terms_version, city, event_type)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) returning id`,
      [token, input.location, input.day, input.start, end, input.childAges, input.parentName, input.phone, input.email,
        input.emergencyName, input.emergencyPhone, input.address, input.notes, total, advanceFor(total),
        input.childNames, TERMS_VERSION, input.city, input.eventType]);
    await log(t, id, 'requested');
    if (client) await t.query('insert into booking_requests (client) values ($1)', [client]);
    return { id, token };
  });
}

export const getBooking = async (db: Db, id: number) =>
  (await db.query<Booking>(`${SELECT_BOOKING} where b.id = $1`, [id]))[0] ?? null;

export const getByToken = async (db: Db, token: string) =>
  (await db.query<Booking>(`${SELECT_BOOKING} where b.token = $1`, [token]))[0] ?? null;

export const bookingsBetween = (db: Db, from: string, to: string) =>
  db.query<Booking>(`${SELECT_BOOKING} where b.day between $1 and $2 order by b.day, b.start_min`, [from, to]);

export const bookingsWithStatus = (db: Db, statuses: string[]) =>
  db.query<Booking>(`${SELECT_BOOKING} where b.status = any($1) order by b.day, b.start_min`, [statuses]);

/** Caregivers are not told where a family will be until their job there is confirmed. */
const withoutLocation = (b: Booking): Booking => ({ ...b, location: '' });

/** A caregiver's own bookings, as that caregiver may see them. */
export const scheduleFor = async (db: Db, staffId: number, fromDay: string) =>
  (await db.query<Booking>(
    `${SELECT_BOOKING} join assignments mine on mine.booking_id = b.id
     where mine.staff_id = $1 and b.day >= $2 and b.status in ${LIVE} order by b.day, b.start_min`, [staffId, fromDay]))
    .map((b) => (b.status === 'confirmed' ? b : withoutLocation(b)));

export const assignedStaff = (db: Db, bookingId: number) =>
  db.query<Person>(
    'select u.id, u.name from assignments a join users u on u.id = a.staff_id where a.booking_id = $1 order by u.name',
    [bookingId]);

export const history = (db: Db, bookingId: number) =>
  db.query<{ action: string; at: Date; actor: string | null }>(
    `select e.action, e.at, u.name as actor from booking_events e left join users u on u.id = e.actor_id
     where e.booking_id = $1 order by e.id`, [bookingId]);

export async function openRequestsFor(db: Db, staffId: number, now: Now): Promise<Booking[]> {
  const rows = await db.query<Booking>(
    `${SELECT_BOOKING} where b.status = 'requested' and b.day >= $2
       and not exists (select 1 from passes p where p.booking_id = b.id and p.staff_id = $1)
     order by b.day, b.start_min`, [staffId, now.day]);
  const open: Booking[] = [];
  for (const r of rows) {
    if ((await freeStaff(db, r.city, r.day, r.start_min, r.end_min)).some((s) => s.id === staffId)) open.push(withoutLocation(r));
  }
  return open;
}

/**
 * Puts a caregiver on a booking. Caregivers accept for themselves while it is still a request;
 * a manager (actorId differs) may also fill a gap after approval.
 */
export async function acceptBooking(db: Db, bookingId: number, staffId: number, actorId: number = staffId) {
  const byManager = actorId !== staffId;
  await db.tx(async (t) => {
    // Row locks: one change per booking, and per caregiver, at a time, so nobody is double booked.
    const [b] = await t.query<Booking>('select * from bookings where id = $1 for update', [bookingId]);
    const allowed = byManager ? ['requested', 'staff_accepted', 'manager_accepted', 'confirmed'] : ['requested'];
    if (!b || !allowed.includes(b.status)) throw new UserError('This booking cannot take a caregiver now.');
    await t.query('select id from users where id = $1 for update', [staffId]);
    const need = staffNeeded(b.child_ages.length);
    const count = async () =>
      (await t.query<{ n: number }>('select count(*)::int as n from assignments where booking_id = $1', [bookingId]))[0].n;
    if ((await count()) >= need) throw new UserError('This booking already has enough caregivers.');
    const free = await freeStaff(t, b.city, b.day, b.start_min, b.end_min);
    if (!free.some((s) => s.id === staffId)) throw new UserError('That caregiver is not free at this time.');
    await t.query('insert into assignments (booking_id, staff_id) values ($1,$2)', [bookingId, staffId]);
    await log(t, bookingId, byManager ? 'assigned' : 'accepted', actorId);
    if (b.status === 'requested' && (await count()) >= need) {
      await t.query(`update bookings set status = 'staff_accepted' where id = $1`, [bookingId]);
    }
  });
}

export async function passBooking(db: Db, bookingId: number, staffId: number) {
  await db.query('insert into passes (booking_id, staff_id) values ($1,$2) on conflict do nothing', [bookingId, staffId]);
}

export async function unassign(db: Db, bookingId: number, staffId: number, actorId: number) {
  await db.tx(async (t) => {
    const [b] = await t.query<Booking>(`select * from bookings where id = $1 and status in ${LIVE} for update`, [bookingId]);
    if (!b) throw new UserError('This booking cannot be changed now.');
    const gone = await t.query('delete from assignments where booking_id = $1 and staff_id = $2 returning staff_id',
      [bookingId, staffId]);
    if (!gone.length) return;
    await log(t, bookingId, 'unassigned', actorId);
    if (b.status === 'staff_accepted') {
      await t.query(`update bookings set status = 'requested' where id = $1`, [bookingId]);
    }
  });
}

function transition(from: string[], to: string, action: string) {
  return (db: Db, bookingId: number, actorId: number, check?: (t: Db) => Promise<void>) => db.tx(async (t) => {
    const moved = await t.query('update bookings set status = $2 where id = $1 and status = any($3) returning id',
      [bookingId, to, from]);
    if (!moved.length) throw new UserError(`This booking cannot be marked ${action} from its current state.`);
    // After the update, which locks the row as assigning and removing do. Throwing undoes it.
    await check?.(t);
    await log(t, bookingId, action, actorId);
  });
}

export const approve = transition(['staff_accepted'], 'manager_accepted', 'approved');
export const decline = transition(['requested', 'staff_accepted'], 'declined', 'declined');
const confirmPaid = transition(['manager_accepted'], 'confirmed', 'paid');

/** Never confirms a booking that does not have enough caregivers for its children. */
export async function markPaid(db: Db, bookingId: number, actorId: number) {
  await confirmPaid(db, bookingId, actorId, async (t) => {
    const b = (await getBooking(t, bookingId))!;
    if (b.assigned < staffNeeded(b.child_ages.length)) {
      throw new UserError('Assign enough caregivers before marking the advance received.');
    }
  });
}
export const complete = transition(['confirmed'], 'completed', 'completed');
export const cancel = transition(['requested', 'staff_accepted', 'manager_accepted', 'confirmed'], 'cancelled', 'cancelled');

// ---------- team ----------

export const listStaff = (db: Db) =>
  db.query<Person & { email: string; active: boolean; city: City }>(
    `select id, name, email, active, city from users where role = 'staff' order by active desc, name`);

export async function setStaffActive(db: Db, staffId: number, active: boolean, now: Now) {
  if (!active) {
    if ((await scheduleFor(db, staffId, now.day)).length) {
      throw new UserError('This caregiver is booked on upcoming dates. Reassign those first.');
    }
    await db.query('delete from sessions where user_id = $1', [staffId]);
  }
  await db.query(`update users set active = $2 where id = $1 and role = 'staff'`, [staffId, active]);
}

export async function setStaffCity(db: Db, staffId: number, city: City, now: Now) {
  if (!isCity(city)) throw new UserError('Choose a city.');
  if ((await scheduleFor(db, staffId, now.day)).length) {
    throw new UserError('This caregiver is booked on upcoming dates. Reassign those first.');
  }
  await db.query(`update users set city = $2 where id = $1 and role = 'staff'`, [staffId, city]);
}
