import { randomBytes } from 'node:crypto';
import type { Db } from './db.ts';
import { UserError } from './errors.ts';
import { hashIp } from './ip.ts';
import {
  CHILDREN_PER_STAFF, SLOT_STEP, advanceFor, dayPriceFor, daysBetween, isCity, noticeOk, priceFor, staffNeeded, weekdayOf, isDay,
  type BookingInput, type City,
  fmtDay,
} from './rules.ts';
import { TERMS_VERSION } from './terms.ts';

type Now = { day: string; min: number };
export type Person = { id: number; name: string };
export type Booking = {
  id: number; token: string; status: string; service_type: string; end_day: string | null; event_type: string; city: City; location: string; child_names: string;
  /** Timestamps are ISO 8601 text on every backend (see lib/db.ts). */
  terms_version: string; consent_at: string;
  day: string; start_min: number; end_min: number; child_ages: number[]; parent_name: string; phone: string;
  email: string; emergency_name: string; emergency_phone: string; address: string; notes: string;
  total: number; advance: number; created_at: string; assigned: number;
};

/** Statuses that keep a caregiver's time reserved and a request open. */
const LIVE_STATUSES = ['requested', 'staff_accepted', 'manager_accepted', 'confirmed'];
const LIVE = `(${LIVE_STATUSES.map((s) => `'${s}'`).join(',')})`;
const MAX_OPEN_PER_PHONE = 3;
const MAX_REQUESTS_PER_IP_PER_HOUR = 5;

const SELECT_BOOKING = `
  select b.*, (select count(*)::int from assignments a where a.booking_id = b.id) as assigned
  from bookings b`;

// ---------- caregiver availability ----------

export async function setWeekly(db: Db, staffId: number, rows: { weekday: number; start: number; end: number }[]) {
  if (rows.some((r) => !(r.start >= 0 && r.end <= 1440 && r.end > r.start))) {
    throw new UserError('Each day must end after it starts.');
  }
  await db.query('select tlc_set_weekly($1, $2, $3, $4) as saved',
    [staffId, rows.map((r) => r.weekday), rows.map((r) => r.start), rows.map((r) => r.end)]);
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
     where a.staff_id = $1 and $2 between b.day and coalesce(b.end_day, b.day) and b.status in ${LIVE}`, [staffId, day]);
  if (booked.length) throw new UserError('Already booked that day. A manager needs to reassign that booking first.');
  await db.query('insert into time_off (user_id, day) values ($1,$2) on conflict do nothing', [staffId, day]);
}

export const removeTimeOff = (db: Db, staffId: number, day: string) =>
  db.query('delete from time_off where user_id = $1 and day = $2', [staffId, day]);

/** Defined once, in lib/schema.ts, where acceptBooking's check uses it too. */
export const freeStaff = (db: Db, city: City, day: string, start: number, end: number, endDay = day) =>
  db.query<Person>('select id, name from tlc_free_staff_range($1, $2, $3, $4, $5, $6) order by name',
    [city, day, endDay, start, end, LIVE_STATUSES]);

export async function dayRoster(db: Db, day: string) {
  type Slot = { id: number; start_min: number; end_min: number; status: string };
  return db.query<Person & { city: City; start_min: number | null; end_min: number | null; off: boolean; bookings: Slot[] }>(
    `select u.id, u.name, u.city, w.start_min, w.end_min,
       exists (select 1 from time_off t where t.user_id = u.id and t.day = $1) as off,
       coalesce((select json_agg(json_build_object('id', b.id, 'start_min', b.start_min, 'end_min', b.end_min,
                   'status', b.status) order by b.start_min)
                 from assignments a join bookings b on b.id = a.booking_id
                 where a.staff_id = u.id and $1 between b.day and coalesce(b.end_day, b.day) and b.status in ${LIVE}), '[]'::json) as bookings
     from users u left join weekly_availability w on w.user_id = u.id and w.weekday = $2
     where u.role = 'staff' and u.active order by u.city, u.name`, [day, weekdayOf(day)]);
}

export async function availableSlots(db: Db, q: { city: City; day: string; duration: number; children: number }, now: Now) {
  // One query, not one per half hour: on the Supabase backend each query is an HTTPS round trip.
  const rows = await db.query<{ s: number }>(
    `select s from generate_series(0, 1440 - $1::int, $2::int) as s
     where (select count(*) from tlc_free_staff($3, $4, s, s + $1::int, $5)) >= $6::int order by s`,
    [q.duration, SLOT_STEP, q.city, q.day, LIVE_STATUSES, staffNeeded(q.children)]);
  return rows.map((r) => r.s).filter((start) => noticeOk(q.day, start, now));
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
  const byDay = input.serviceType === 'day';
  if (end > 1440 || (await freeStaff(db, input.city, input.day, input.start, end, input.endDay)).length < staffNeeded(children)) {
    throw new UserError(byDay
      ? 'No caregiver is free for those hours on every one of those days. Try other dates or hours.'
      : 'That time is no longer available. Please pick another.');
  }
  const total = byDay
    ? dayPriceFor(input.city, daysBetween(input.day, input.endDay), children)
    : priceFor(input.city, input.duration, children);
  const token = randomBytes(24).toString('base64url');
  const client = hashIp(ip);
  await db.query(`delete from booking_requests where at <= now() - interval '1 hour'`);
  // Counts the limits per phone and per address under advisory locks, then inserts (lib/schema.ts).
  const [{ id }] = await db.query<{ id: number }>(
    `select tlc_create_booking($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) as id`,
    [token, input.location, input.day, input.start, end, input.childAges, input.parentName, input.phone, input.email,
      input.emergencyName, input.emergencyPhone, input.address, input.notes, total, advanceFor(total),
      input.childNames, TERMS_VERSION, input.city, input.eventType,
      client, now.day, MAX_OPEN_PER_PHONE, MAX_REQUESTS_PER_IP_PER_HOUR, input.endDay, input.serviceType]);
  return { id, token };
}

export const getBooking = async (db: Db, id: number) =>
  (await db.query<Booking>(`${SELECT_BOOKING} where b.id = $1`, [id]))[0] ?? null;

export const getByToken = async (db: Db, token: string) =>
  (await db.query<Booking>(`${SELECT_BOOKING} where b.token = $1`, [token]))[0] ?? null;

export const bookingsBetween = (db: Db, from: string, to: string) =>
  db.query<Booking>(`${SELECT_BOOKING} where b.day <= $2 and coalesce(b.end_day, b.day) >= $1 order by b.day, b.start_min`, [from, to]);

export const bookingsWithStatus = (db: Db, statuses: string[]) =>
  db.query<Booking>(`${SELECT_BOOKING} where b.status = any($1) order by b.day, b.start_min`, [statuses]);

/** Caregivers are not told where a family will be until their job there is confirmed. */
const withoutLocation = (b: Booking): Booking => ({ ...b, location: '' });

/** A caregiver's own bookings, as that caregiver may see them. */
export const scheduleFor = async (db: Db, staffId: number, fromDay: string) =>
  (await db.query<Booking>(
    `${SELECT_BOOKING} join assignments mine on mine.booking_id = b.id
     where mine.staff_id = $1 and coalesce(b.end_day, b.day) >= $2 and b.status in ${LIVE} order by b.day, b.start_min`, [staffId, fromDay]))
    .map((b) => (b.status === 'confirmed' ? b : withoutLocation(b)));

export const assignedStaff = (db: Db, bookingId: number) =>
  db.query<Person>(
    'select u.id, u.name from assignments a join users u on u.id = a.staff_id where a.booking_id = $1 order by u.name',
    [bookingId]);

export const history = (db: Db, bookingId: number) =>
  db.query<{ action: string; at: string; actor: string | null }>(
    `select e.action, e.at, u.name as actor from booking_events e left join users u on u.id = e.actor_id
     where e.booking_id = $1 order by e.id`, [bookingId]);

export async function openRequestsFor(db: Db, staffId: number, now: Now): Promise<Booking[]> {
  const rows = await db.query<Booking>(
    `${SELECT_BOOKING} where b.status = 'requested' and b.day >= $2
       and not exists (select 1 from passes p where p.booking_id = b.id and p.staff_id = $1)
       and exists (select 1 from tlc_free_staff_range(b.city, b.day, coalesce(b.end_day, b.day), b.start_min, b.end_min, $3) f
                   where f.id = $1)
     order by b.day, b.start_min`, [staffId, now.day, LIVE_STATUSES]);
  return rows.map(withoutLocation);
}

/**
 * Puts a caregiver on a booking. Caregivers accept for themselves while it is still a request;
 * a manager (actorId differs) may also fill a gap after approval.
 */
export async function acceptBooking(db: Db, bookingId: number, staffId: number, actorId: number = staffId) {
  // Locks the booking and the caregiver, checks status, numbers and freedom, then assigns (lib/schema.ts).
  await db.query('select tlc_accept_booking($1, $2, $3, $4, $5) as status',
    [bookingId, staffId, actorId, CHILDREN_PER_STAFF, LIVE_STATUSES]);
}

export async function passBooking(db: Db, bookingId: number, staffId: number) {
  await db.query('insert into passes (booking_id, staff_id) values ($1,$2) on conflict do nothing', [bookingId, staffId]);
}

export async function unassign(db: Db, bookingId: number, staffId: number, actorId: number) {
  await db.query('select tlc_unassign($1, $2, $3, $4) as removed', [bookingId, staffId, actorId, LIVE_STATUSES]);
}

/**
 * A status change and its log entry. With `enoughCaregivers`, also refused while the booking is
 * short of caregivers for its children, checked after the update locks the row (lib/schema.ts).
 */
function transition(from: string[], to: string, action: string, enoughCaregivers = false) {
  return async (db: Db, bookingId: number, actorId: number) => {
    await db.query('select tlc_transition($1, $2, $3, $4, $5, $6) as status',
      [bookingId, actorId, from, to, action, enoughCaregivers ? CHILDREN_PER_STAFF : null]);
  };
}

export const approve = transition(['staff_accepted'], 'manager_accepted', 'approved');
export const decline = transition(['requested', 'staff_accepted'], 'declined', 'declined');
/** Never confirms a booking that does not have enough caregivers for its children. */
export const markPaid = transition(['manager_accepted'], 'confirmed', 'paid', true);
export const complete = transition(['confirmed'], 'completed', 'completed');
export const cancel = transition(['requested', 'staff_accepted', 'manager_accepted', 'confirmed'], 'cancelled', 'cancelled');

// ---------- team ----------

export const listStaff = (db: Db) =>
  db.query<Person & { email: string; active: boolean; city: City }>(
    `select id, name, email, active, city from users where role = 'staff' and not deleted order by name`);

const bookedMessage = (booked: Booking[]) =>
  `Still booked on ${booked.map((x) => `#${x.id} (${fmtDay(x.day)})`).join(', ')}. ` +
  'Open each one from the calendar and remove them first.';

/** Removes a caregiver. Returns the upcoming bookings they were taken off. */
export async function deleteStaff(db: Db, staffId: number, managerId: number, now: Now) {
  const [{ freed }] = await db.query<{ freed: { id: number; day: string }[] }>(
    'select tlc_delete_staff($1, $2, $3, $4) as freed', [staffId, managerId, now.day, LIVE_STATUSES]);
  return freed;
}

export async function setStaffCity(db: Db, staffId: number, city: City, now: Now) {
  if (!isCity(city)) throw new UserError('Choose a city.');
  const booked = await scheduleFor(db, staffId, now.day);
  if (booked.length) {
    throw new UserError(bookedMessage(booked));
  }
  await db.query(`update users set city = $2 where id = $1 and role = 'staff'`, [staffId, city]);
}

/** Goes up with every change to any booking (each one writes an event), so dashboards know when to reload. */
export async function latestChange(db: Db): Promise<number> {
  const [{ v }] = await db.query<{ v: number }>('select coalesce(max(id), 0)::int as v from booking_events');
  return v;
}
