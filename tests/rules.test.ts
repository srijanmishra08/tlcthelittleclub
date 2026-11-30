import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  priceFor, advanceFor, staffNeeded, istNow, weekdayOf, fmtTime, addDays,
  noticeOk, parseBookingInput, parseWeekly, CITIES, hasPricing, EVENT_TYPES,
} from '../lib/rules.ts';

const now = { day: '2026-11-30', min: 10 * 60 };

const good = {
  eventType: 'Wedding or function', city: 'Raipur', location: 'Test Cafe, Civil Lines', childNames: 'Mira, Kabir', day: '2026-12-02', start: String(19 * 60), duration: '90', childAges: '3, 6',
  parentName: 'Ananya Sahu', phone: '98765 43210', email: 'a@example.com',
  emergencyName: 'Ravi', emergencyPhone: '9123456780', address: '', notes: '', consent: 'on',
};

test('price follows published package rates per child', () => {
  assert.equal(priceFor('Raipur', 60, 1), 499);
  assert.equal(priceFor('Raipur', 90, 1), 699);
  assert.equal(priceFor('Raipur', 120, 2), 1798);
  assert.equal(priceFor('Raipur', 150, 1), 1149);
  assert.equal(priceFor('Raipur', 180, 1), 1399);
});

test('price rejects a duration that is not sold', () => {
  assert.throws(() => priceFor('Raipur', 45, 1));
});

test('parents can say which occasion it is', () => {
  for (const wanted of ['Kitty party', 'Wedding or function', 'Birthday party', 'Other']) {
    assert.ok((EVENT_TYPES as readonly string[]).includes(wanted), wanted);
  }
  const r = parseBookingInput({ ...good, eventType: 'Kitty party' });
  assert.ok(r.ok);
  assert.equal(r.value.eventType, 'Kitty party');
});

test('the two launch cities are offered', () => {
  assert.deepEqual([...CITIES], ['Raipur', 'Delhi']);
});

test('a city without announced rates is never charged another city’s price', () => {
  assert.equal(hasPricing('Raipur'), true);
  assert.equal(hasPricing('Delhi'), false);
  assert.throws(() => priceFor('Delhi', 60, 1), /Delhi/);
});

test('a Delhi request is turned away until Delhi rates exist', () => {
  const r = parseBookingInput({ ...good, city: 'Delhi' });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.errors.city, /open soon/);
});

test('advance is half the fee rounded up', () => {
  assert.equal(advanceFor(499), 250);
  assert.equal(advanceFor(1798), 899);
});

test('one caregiver per two children', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(staffNeeded), [1, 1, 2, 2, 3]);
});

test('istNow converts a UTC instant to India date and minutes', () => {
  assert.deepEqual(istNow(new Date('2026-11-30T20:00:00Z')), { day: '2026-12-01', min: 90 });
});

test('date helpers', () => {
  assert.equal(weekdayOf('2026-11-30'), 1);
  assert.equal(addDays('2026-11-30', 2), '2026-12-02');
  assert.equal(fmtTime(19 * 60 + 30), '7:30 pm');
  assert.equal(fmtTime(0), '12:00 am');
  assert.equal(fmtTime(12 * 60), '12:00 pm');
});

test('slots need two hours notice and are at most 60 days ahead', () => {
  assert.equal(noticeOk('2026-11-30', 11 * 60 + 30, now), false);
  assert.equal(noticeOk('2026-11-30', 12 * 60, now), true);
  assert.equal(noticeOk('2026-11-29', 20 * 60, now), false);
  assert.equal(noticeOk('2027-01-29', 600, now), true);
  assert.equal(noticeOk('2027-01-30', 600, now), false);
});

test('a complete request parses into typed values', () => {
  const r = parseBookingInput(good);
  assert.ok(r.ok);
  assert.equal(r.value.location, 'Test Cafe, Civil Lines');
  assert.equal(r.value.childNames, 'Mira, Kabir');
  assert.equal(r.value.start, 1140);
  assert.equal(r.value.duration, 90);
  assert.deepEqual(r.value.childAges, [3, 6]);
  assert.equal(r.value.phone, '9876543210');
});

test('email and home address are optional, as on the paper consent form', () => {
  const r = parseBookingInput({ ...good, email: '', address: '' });
  assert.ok(r.ok);
  assert.equal(r.value.email, '');
});

test('phone accepts +91 prefix', () => {
  const r = parseBookingInput({ ...good, phone: '+91 98765-43210' });
  assert.ok(r.ok);
  assert.equal(r.value.phone, '9876543210');
});

for (const [field, value] of [
  ['parentName', ''], ['phone', '12345'], ['email', 'nope'], ['childAges', '1'], ['childAges', '9'],
  ['childAges', ''], ['childAges', '3,3,3,3,3,3,3'], ['day', '2026-02-30'], ['day', 'soon'],
  ['duration', '45'], ['start', '1141'], ['eventType', ''], ['eventType', 'Rave'], ['city', ''], ['city', 'Mumbai'], ['location', ''], ['childNames', ''], ['location', 'x'.repeat(301)], ['emergencyPhone', ''],
  ['emergencyName', ''], ['consent', ''], ['notes', 'x'.repeat(1001)],
] as const) {
  test(`rejects bad ${field}: ${value.slice(0, 20) || '(empty)'}`, () => {
    const r = parseBookingInput({ ...good, [field]: value });
    assert.equal(r.ok, false);
    if (!r.ok) assert.ok(r.errors[field], `no error reported for ${field}`);
  });
}

test('weekly hours form: blank days skipped, midnight end means end of day', () => {
  const form: Record<string, string> = { from1: '17:00', to1: '22:30', from6: '10:00', to6: '00:00' };
  assert.deepEqual(parseWeekly((k) => form[k] ?? ''), [
    { weekday: 1, start: 1020, end: 1350 },
    { weekday: 6, start: 600, end: 1440 },
  ]);
});

test('weekly hours form: a day with only one time is an error', () => {
  assert.throws(() => parseWeekly((k) => (k === 'from2' ? '10:00' : '')), /Tuesday/);
});
