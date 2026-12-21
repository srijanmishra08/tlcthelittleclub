import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type Db } from '../lib/db.ts';
import { createUser, login, userForToken } from '../lib/auth.ts';
import * as b from '../lib/bookings.ts';
import { TERMS, TERMS_VERSION } from '../lib/terms.ts';
import type { BookingInput } from '../lib/rules.ts';
import { UserError } from '../lib/errors.ts';

const now = { day: '2026-11-30', min: 600 };
const DAY = '2026-12-02'; // Wednesday
let db: Db;
let manager: number, asha: number, bina: number;

const input = (over: Partial<BookingInput> = {}): BookingInput => ({
  eventType: 'Kitty party', city: 'Raipur', location: 'Test Cafe, Civil Lines', childNames: 'Mira', serviceType: 'hourly', day: DAY, start: 18 * 60, duration: 120, childAges: [3],
  parentName: 'Ananya', phone: '9876543210', email: 'a@example.com',
  emergencyName: 'Ravi', emergencyPhone: '9123456780', address: '', notes: '', ...over,
  endDay: over.endDay ?? over.day ?? DAY,
});

const makeStaff = async (name: string) => {
  const id = await createUser(db, { name, email: `${name}@example.com`, password: 'test-password-1', role: 'staff' });
  await b.setWeekly(db, id, [{ weekday: 3, start: 17 * 60, end: 22 * 60 }]);
  return id;
};
const status = async (id: number) => (await b.getBooking(db, id))!.status;

before(async () => { db = await openDb(); });
after(async () => { await db.close(); });
beforeEach(async () => {
  await db.query('truncate booking_events, passes, assignments, bookings, time_off, weekly_availability, sessions, login_attempts, users restart identity cascade');
  manager = await createUser(db, { name: 'Maya', email: 'maya@example.com', password: 'test-password-1', role: 'manager' });
  asha = await makeStaff('asha');
  bina = await makeStaff('bina');
});

test('slots cover only the hours staff are available', async () => {
  const slots = await b.availableSlots(db, { city: 'Raipur', day: DAY, duration: 120, children: 1 }, now);
  assert.equal(slots[0], 17 * 60);
  assert.equal(slots.at(-1), 20 * 60);
  assert.deepEqual(await b.availableSlots(db, { city: 'Raipur', day: '2026-12-03', duration: 60, children: 1 }, now), []);
});

test('a day off removes that caregiver', async () => {
  await b.addTimeOff(db, asha, DAY);
  assert.deepEqual((await b.freeStaff(db, 'Raipur', DAY, 1080, 1170)).map((s) => s.id), [bina]);
  assert.deepEqual(await b.availableSlots(db, { city: 'Raipur', day: DAY, duration: 60, children: 3 }, now), []);
});

test('a new enquiry is saved immediately without pricing or assignments', async () => {
  const { id, token } = await b.createBooking(db, input({ childAges: [3, 5] }), now);
  const row = (await b.getByToken(db, token))!;
  assert.equal(row.id, id);
  assert.equal(row.status, 'requested');
  assert.equal(row.total, 0);
  assert.equal(row.advance, 0);
  assert.ok(token.length >= 32);
});

test('keeps the client\u2019s own location, children and the terms version they accepted', async () => {
  const { id } = await b.createBooking(db, input({ location: 'Hotel Example, hall 2' }), now);
  const row = (await b.getBooking(db, id))!;
  assert.deepEqual([row.location, row.child_names, row.terms_version], ['Hotel Example, hall 2', 'Mira', TERMS_VERSION]);
  assert.equal(TERMS.length, 7);
});

test('enquiries accept preferred times regardless of staff coverage and without two-hour notice', async () => {
  assert.ok(await b.createBooking(db, input({ start: 10 * 60 }), now));
  assert.ok(await b.createBooking(db, input({ day: now.day, start: 11 * 60 }), now));
  await assert.rejects(b.createBooking(db, input({ day: now.day, start: 570 }), now), /future/);
});

test('a fourth enquiry from the same phone is accepted', async () => {
  for (let i = 0; i < 4; i++) await b.createBooking(db, input(), now);
  assert.equal((await b.bookingsBetween(db, DAY, DAY, 'Raipur')).length, 4);
});

test('flow: staff accepts, manager approves, payment confirms, then completed', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await assert.rejects(b.approve(db, id, manager), /cannot/);
  await b.acceptBooking(db, id, asha);
  assert.equal(await status(id), 'staff_accepted');
  await assert.rejects(b.markPaid(db, id, manager), /cannot/);
  await b.approve(db, id, manager);
  assert.equal(await status(id), 'manager_accepted');
  await b.markPaid(db, id, manager);
  assert.equal(await status(id), 'confirmed');
  await b.complete(db, id, manager);
  assert.equal(await status(id), 'completed');
  await assert.rejects(b.cancel(db, id, manager), /cannot/);
  const actions = (await b.history(db, id)).map((e) => e.action);
  assert.deepEqual(actions, ['requested', 'accepted', 'approved', 'paid', 'completed']);
});

test('three children need two caregivers before the manager sees it', async () => {
  const { id } = await b.createBooking(db, input({ childAges: [2, 4, 6] }), now);
  await b.acceptBooking(db, id, asha);
  assert.equal(await status(id), 'requested');
  await assert.rejects(b.acceptBooking(db, id, asha), /not free/);
  await b.acceptBooking(db, id, bina);
  assert.equal(await status(id), 'staff_accepted');
});

test('a caregiver cannot take two overlapping bookings', async () => {
  const first = await b.createBooking(db, input(), now);
  const second = await b.createBooking(db, input({ start: 19 * 60 }), now);
  await b.acceptBooking(db, first.id, asha);
  await assert.rejects(b.acceptBooking(db, second.id, asha), /not free/);
  assert.deepEqual((await b.openRequestsFor(db, asha, now)).map((r) => r.id), []);
  assert.deepEqual((await b.openRequestsFor(db, bina, now)).map((r) => r.id), [second.id]);
});

test('back to back bookings are allowed', async () => {
  const first = await b.createBooking(db, input({ start: 17 * 60, duration: 60 }), now);
  const second = await b.createBooking(db, input({ start: 18 * 60, duration: 60 }), now);
  await b.acceptBooking(db, first.id, asha);
  await b.acceptBooking(db, second.id, asha);
});

test('passing hides a request from that caregiver only', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.passBooking(db, id, asha);
  assert.equal((await b.openRequestsFor(db, asha, now)).length, 0);
  assert.equal((await b.openRequestsFor(db, bina, now)).length, 1);
});

test('removing the caregiver before approval reopens the request', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  await b.unassign(db, id, asha, manager);
  assert.equal(await status(id), 'requested');
});

test('after approval only a manager can put in a replacement', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  await b.approve(db, id, manager);
  await b.unassign(db, id, asha, manager);
  assert.equal(await status(id), 'manager_accepted');
  await assert.rejects(b.acceptBooking(db, id, bina), /cannot/);
  await b.acceptBooking(db, id, bina, manager);
  assert.deepEqual((await b.assignedStaff(db, id)).map((s) => s.id), [bina]);
  await assert.rejects(b.acceptBooking(db, id, asha, manager), /enough/);
});

test('cancelling frees the caregiver again', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  await b.cancel(db, id, manager);
  assert.equal((await b.freeStaff(db, 'Raipur', DAY, 1080, 1170)).length, 2);
});

test('cannot take a day off while booked', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  await assert.rejects(b.addTimeOff(db, asha, DAY), /booked/);
});

test('weekly hours must end after they start', async () => {
  await assert.rejects(b.setWeekly(db, asha, [{ weekday: 1, start: 600, end: 600 }]), /end/);
});

test('day roster shows each caregiver hours, days off and bookings', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  await b.addTimeOff(db, bina, DAY);
  const [a, bi] = await b.dayRoster(db, DAY);
  assert.deepEqual([a.name, a.start_min, a.end_min, a.off], ['asha', 1020, 1320, false]);
  assert.deepEqual(a.bookings.map((x) => x.id), [id]);
  assert.deepEqual([bi.off, bi.bookings.length], [true, 0]);
});

const makeDelhiStaff = async () => {
  const id = await createUser(db, { name: 'dev', email: 'dev@example.com', password: 'test-password-1', role: 'staff', city: 'Delhi' });
  await b.setWeekly(db, id, [{ weekday: 3, start: 17 * 60, end: 22 * 60 }]);
  return id;
};

test('caregivers only cover their own city', async () => {
  const dev = await makeDelhiStaff();
  assert.deepEqual((await b.freeStaff(db, 'Delhi', DAY, 1080, 1170)).map((s) => s.id), [dev]);
  assert.deepEqual((await b.freeStaff(db, 'Raipur', DAY, 1080, 1170)).map((s) => s.id), [asha, bina]);
  const { id } = await b.createBooking(db, input(), now);
  assert.deepEqual(await b.openRequestsFor(db, dev, now), []);
  await assert.rejects(b.acceptBooking(db, id, dev), /not free/);
  await assert.rejects(b.acceptBooking(db, id, dev, manager), /not free/);
});

test('a caregiver can be moved to another city only when nothing is booked', async () => {
  await b.setStaffCity(db, bina, 'Delhi', now);
  assert.equal((await b.freeStaff(db, 'Delhi', DAY, 1080, 1170)).length, 1);
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  await assert.rejects(b.setStaffCity(db, asha, 'Delhi', now), /booked/);
  await assert.rejects(b.setStaffCity(db, bina, 'Pune' as never, now), /city/);
});

test('the booking records its city', async () => {
  const { id } = await b.createBooking(db, input(), now);
  assert.equal((await b.getBooking(db, id))!.city, 'Raipur');
});

test('the booking records the occasion', async () => {
  const { id } = await b.createBooking(db, input({ eventType: 'Birthday party' }), now);
  assert.equal((await b.getBooking(db, id))!.event_type, 'Birthday party');
});

const settled = async (jobs: Promise<unknown>[]) => (await Promise.allSettled(jobs)).filter((r) => r.status === 'fulfilled').length;
const phone = (i: number) => `98765${String(i).padStart(5, '0')}`;

test('open requests for days that have passed do not count against a phone', async () => {
  for (let i = 0; i < 3; i++) await b.createBooking(db, input(), now);
  await db.query(`update bookings set day = '2026-11-01', end_day = '2026-11-01'`);
  await b.createBooking(db, input(), now);
});

test('parallel enquiries from one phone are all stored', async () => {
  assert.equal(await settled(Array.from({ length: 7 }, () => b.createBooking(db, input(), now))), 7);
});

test('one address gets a few requests an hour, whatever phone it types', async () => {
  const ip = '203.0.113.20';
  assert.equal(await settled(Array.from({ length: 9 }, (_, i) => b.createBooking(db, input({ phone: phone(i) }), now, ip))), 5);
  await assert.rejects(b.createBooking(db, input({ phone: phone(20) }), now, ip), /Too many/);
  await b.createBooking(db, input({ phone: phone(21) }), now, '198.51.100.8');
  assert.ok(!JSON.stringify(await db.query('select * from booking_requests')).includes(ip));

  await db.query(`update booking_requests set at = now() - interval '61 minutes'`);
  await b.createBooking(db, input({ phone: phone(22) }), now, ip);
  assert.equal((await db.query('select 1 from booking_requests')).length, 1);
});

test('caregivers see where the family is only once their booking is confirmed', async () => {
  const { id } = await b.createBooking(db, input(), now);
  const seen = async () => (await b.scheduleFor(db, asha, now.day)).map((x) => x.location);
  assert.deepEqual((await b.openRequestsFor(db, bina, now)).map((x) => [x.location, x.city]), [['', 'Raipur']]);
  await b.acceptBooking(db, id, asha);
  assert.deepEqual(await seen(), ['']);
  await b.approve(db, id, manager);
  assert.deepEqual(await seen(), ['']);
  await b.markPaid(db, id, manager);
  assert.deepEqual(await seen(), ['Test Cafe, Civil Lines']);
  assert.equal((await b.getBooking(db, id))!.location, 'Test Cafe, Civil Lines');
  assert.equal((await b.bookingsBetween(db, DAY, DAY))[0].location, 'Test Cafe, Civil Lines');
});

test('payment does not confirm a booking that is short of caregivers', async () => {
  const { id } = await b.createBooking(db, input({ childAges: [2, 4, 6] }), now);
  await b.acceptBooking(db, id, asha);
  await b.acceptBooking(db, id, bina);
  await b.approve(db, id, manager);
  await b.unassign(db, id, bina, manager);
  await assert.rejects(b.markPaid(db, id, manager), /caregiver/);
  assert.equal(await status(id), 'manager_accepted');
  await b.acceptBooking(db, id, bina, manager);
  await b.markPaid(db, id, manager);
  assert.equal(await status(id), 'confirmed');
});

test('timestamps come back as ISO 8601 text, as they do through Supabase', async () => {
  const { id } = await b.createBooking(db, input(), now);
  const row = (await b.getBooking(db, id))!;
  const [event] = await b.history(db, id);
  for (const value of [row.created_at, row.consent_at, event.at]) {
    assert.equal(typeof value, 'string');
    assert.match(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?[+-]\d\d:\d\d$/);
    assert.ok(Math.abs(new Date(value).getTime() - Date.now()) < 60_000);
  }
});

test('a refusal raised in the database arrives as a UserError with only its message', async () => {
  const { id } = await b.createBooking(db, input({ childAges: [3] }), now);
  await b.acceptBooking(db, id, asha);
  await assert.rejects(b.acceptBooking(db, id, bina, manager),
    (e) => e instanceof UserError && e.message === 'This booking already has enough caregivers.');
  await assert.rejects(db.query('select 1 / 0'), (e) => !(e instanceof UserError) && /division by zero/.test((e as Error).message));
});

const counting = (inner: Db) => {
  let n = 0;
  return { db: { ...inner, query: (sql: string, params?: unknown[]) => { n++; return inner.query(sql, params); } } as Db, count: () => n };
};

test('the day roster is one database call however many caregivers there are', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  const c = counting(db);
  const roster = await b.dayRoster(c.db, DAY);
  assert.equal(c.count(), 1);
  assert.deepEqual(roster.find((s) => s.id === asha)!.bookings.map((x) => x.id), [id]);
  assert.deepEqual(roster.find((s) => s.id === bina)!.bookings, []);
});

test('a caregiver’s open requests are one database call however many requests there are', async () => {
  await b.createBooking(db, input(), now);
  await b.createBooking(db, input({ start: 19 * 60, phone: '9876543211' }), now);
  const c = counting(db);
  const open = await b.openRequestsFor(c.db, asha, now);
  assert.equal(c.count(), 1);
  assert.equal(open.length, 2);
  assert.ok(open.every((r) => r.location === ''));
});

const emails = async () => (await b.listStaff(db)).map((x) => x.email);

test('deleting a new caregiver removes them completely and frees the email', async () => {
  assert.deepEqual(await b.deleteStaff(db, bina, manager, now), []);
  assert.deepEqual(await emails(), ['asha@example.com']);
  assert.equal((await db.query('select 1 from users where id = $1', [bina])).length, 0);
  await makeStaff('bina');
});

test('deleting a booked caregiver frees the booking and says which one needs another', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  const freed = await b.deleteStaff(db, asha, manager, now);
  assert.deepEqual(freed, [{ id, day: DAY }]);
  assert.equal(await status(id), 'requested');
  assert.deepEqual(await b.assignedStaff(db, id), []);
  assert.deepEqual(await emails(), ['bina@example.com']);
  assert.equal((await b.history(db, id)).at(-1)!.action, 'unassigned');
  assert.deepEqual((await b.freeStaff(db, 'Raipur', DAY, 1080, 1170)).map((x) => x.id), [bina]);
});

test('a confirmed booking stays confirmed but short, and history keeps the name', async () => {
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  await b.approve(db, id, manager);
  await b.markPaid(db, id, manager);
  assert.equal((await b.deleteStaff(db, asha, manager, now)).length, 1);
  assert.equal(await status(id), 'confirmed');
  assert.equal((await b.getBooking(db, id))!.assigned, 0);
  assert.equal((await b.history(db, id)).find((e) => e.action === 'accepted')!.actor, 'asha');
  await makeStaff('asha');
});

test('a deleted caregiver cannot sign in and their sessions end', async () => {
  const token = await login(db, 'asha@example.com', 'test-password-1');
  const { id } = await b.createBooking(db, input(), now);
  await b.acceptBooking(db, id, asha);
  await b.deleteStaff(db, asha, manager, now);
  assert.equal(await userForToken(db, token), null);
  await assert.rejects(login(db, 'asha@example.com', 'test-password-1'), /Wrong/);
});

test('only caregivers can be deleted, and only once', async () => {
  await assert.rejects(b.deleteStaff(db, manager, manager, now), /no longer exists/);
  await b.deleteStaff(db, bina, manager, now);
  await assert.rejects(b.deleteStaff(db, bina, manager, now), /no longer exists/);
});

const everyDay = (id: number) => b.setWeekly(db, id, [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: 600, end: 1320 })));
const week = (over: Partial<BookingInput> = {}) =>
  input({ serviceType: 'day', day: DAY, endDay: '2026-12-04', start: 600, duration: 480, ...over });

test('day enquiries have no price and keep their date range', async () => {
  await everyDay(asha);
  const { id } = await b.createBooking(db, week(), now);
  const row = (await b.getBooking(db, id))!;
  assert.deepEqual([row.service_type, row.day, row.end_day, row.start_min, row.end_min], ['day', DAY, '2026-12-04', 600, 1080]);
  assert.equal(row.total, 0);
  assert.equal(row.advance, 0);
});

test('day enquiries can be saved even if no caregiver is free', async () => {
  await everyDay(asha);
  assert.deepEqual((await b.freeStaff(db, 'Raipur', DAY, 600, 1080, '2026-12-04')).map((s) => s.id), [asha]);
  await b.addTimeOff(db, asha, '2026-12-03');
  assert.deepEqual(await b.freeStaff(db, 'Raipur', DAY, 600, 1080, '2026-12-04'), []);
  assert.ok(await b.createBooking(db, week(), now));
});

test('day enquiries are accepted even if caregiver hours miss a date', async () => {
  // bina only works Wednesdays, so cannot cover Wednesday to Thursday
  assert.ok(await b.createBooking(db, week({ endDay: '2026-12-03', start: 1020, duration: 120 }), now));
});

test('a day booking blocks the same hours on each of its dates only', async () => {
  await everyDay(asha);
  const { id } = await b.createBooking(db, week(), now);
  await b.acceptBooking(db, id, asha);
  const middle = (start: number, end: number) => b.freeStaff(db, 'Raipur', '2026-12-03', start, end);
  assert.deepEqual(await middle(660, 780), []);
  assert.equal((await middle(1140, 1260)).length, 1);
  assert.equal((await b.freeStaff(db, 'Raipur', '2026-12-05', 660, 780)).length, 1);
  assert.deepEqual(await b.freeStaff(db, 'Raipur', '2026-12-01', 660, 780, DAY), []);
});

test('a day booking counts on every one of its dates: calendar, roster, schedule, time off, delete', async () => {
  await everyDay(asha);
  const { id } = await b.createBooking(db, week(), now);
  await b.acceptBooking(db, id, asha);
  assert.deepEqual((await b.bookingsBetween(db, '2026-12-03', '2026-12-03')).map((x) => x.id), [id]);
  assert.deepEqual((await b.dayRoster(db, '2026-12-04')).find((s) => s.id === asha)!.bookings.map((x) => x.id), [id]);
  const later = { day: '2026-12-03', min: 0 };
  assert.deepEqual((await b.scheduleFor(db, asha, later.day)).map((x) => x.id), [id]);
  await assert.rejects(b.addTimeOff(db, asha, '2026-12-04'), /booked/);
  assert.equal((await b.deleteStaff(db, asha, manager, later)).length, 1);
});

test('the earlier create-booking function signature still works while an old deployment runs', async () => {
  const [{ id }] = await db.query<{ id: number }>(
    `select tlc_create_booking('tok-old', 'Hall', $1, 600, 660, '{3}', 'P', '9876543210', '', 'E', '9123456780', '', '',
       499, 250, 'Kid', 'v1', 'Raipur', 'Other', '', '2026-11-30', 3, 5) as id`, [DAY]);
  const row = (await b.getBooking(db, id))!;
  assert.deepEqual([row.end_day, row.service_type], [DAY, 'hourly']);
});

test('the change marker moves whenever a booking changes', async () => {
  const start = await b.latestChange(db);
  const { id } = await b.createBooking(db, input(), now);
  const created = await b.latestChange(db);
  assert.ok(created > start);
  assert.equal(await b.latestChange(db), created);
  await b.acceptBooking(db, id, asha);
  assert.ok((await b.latestChange(db)) > created);
});

test('Delhi hourly and multi-day enquiries are immediately visible only in their city calendar', async () => {
  const raipur = await b.createBooking(db, input(), now);
  const delhi = await b.createBooking(db, week({ city: 'Delhi' }), now);
  assert.equal(await b.getBooking(db, delhi.id, 'Raipur'), null);
  assert.equal(await b.getBooking(db, raipur.id, 'Delhi'), null);
  assert.equal((await b.getBooking(db, delhi.id, 'Delhi'))?.id, delhi.id);
  assert.deepEqual((await b.bookingsBetween(db, DAY, DAY, 'Raipur')).map(x => x.id), [raipur.id]);
  assert.deepEqual((await b.bookingsBetween(db, '2026-12-03', '2026-12-03', 'Delhi')).map(x => x.id), [delhi.id]);
  const raipurChange = await b.latestChange(db, 'Raipur');
  await b.createBooking(db, input({ city: 'Delhi' }), now);
  assert.equal(await b.latestChange(db, 'Raipur'), raipurChange);
  assert.ok(await b.latestChange(db, 'Delhi') > raipurChange);
});
