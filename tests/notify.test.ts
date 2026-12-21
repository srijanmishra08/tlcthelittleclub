import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { notifyNewBooking } from '../lib/notify.ts';

const env = { RESEND_API_KEY: 're_TESTONLY123', ADMIN_EMAIL: 'manager@example.com' };
const booking = {
  id: 7, service_type: 'day', day: '2026-12-02', end_day: '2026-12-04', start_min: 600, end_min: 1080,
  city: 'Raipur', event_type: 'Kitty party', child_ages: [3, 5], total: 16200, advance: 8100,
  parent_name: 'Secret Parent', phone: '9876543210', notes: 'peanut allergy', child_names: 'Mira',
} as never;
type Sent = { url: string; headers: Headers; body: any };
const fake = (sent: Sent[], status = 200) => (async (url: string | URL | Request, init: RequestInit = {}) => {
  sent.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
  return Response.json({ id: 'x' }, { status });
}) as typeof fetch;

test('emails the manager through Resend with the booking and a link to it', async () => {
  const sent: Sent[] = [];
  assert.equal(await notifyNewBooking(booking, 'https://tlc.example', env, fake(sent)), true);
  const [m] = sent;
  assert.equal(m.url, 'https://api.resend.com/emails');
  assert.equal(m.headers.get('authorization'), 'Bearer re_TESTONLY123');
  assert.deepEqual(m.body.to, ['manager@example.com']);
  assert.match(m.body.from, /onboarding@resend\.dev/);
  assert.match(m.body.subject, /#7/);
  assert.match(m.body.text, /https:\/\/tlc\.example\/admin\/booking\/7/);
  assert.match(m.body.text, /Raipur/);
  assert.doesNotMatch(m.body.text, /₹|advance|fee/i);
});

test('keeps names, phone numbers and health notes out of the email', async () => {
  const sent: Sent[] = [];
  await notifyNewBooking(booking, 'https://tlc.example', env, fake(sent));
  assert.doesNotMatch(JSON.stringify(sent[0].body), /Secret Parent|9876543210|peanut|Mira/);
});

test('NOTIFY_EMAIL and NOTIFY_FROM override the defaults', async () => {
  const sent: Sent[] = [];
  await notifyNewBooking(booking, 'https://tlc.example',
    { ...env, NOTIFY_EMAIL: 'a@x.in, b@x.in', NOTIFY_FROM: 'TLC <bookings@x.in>' }, fake(sent));
  assert.deepEqual(sent[0].body.to, ['a@x.in', 'b@x.in']);
  assert.equal(sent[0].body.from, 'TLC <bookings@x.in>');
});

test('does nothing without a usable key or recipient', async () => {
  const sent: Sent[] = [];
  for (const e of [{ ADMIN_EMAIL: 'm@x.in' }, { RESEND_API_KEY: 'PASTE_HERE', ADMIN_EMAIL: 'm@x.in' }, { RESEND_API_KEY: 're_x' }]) {
    assert.equal(await notifyNewBooking(booking, 'https://tlc.example', e, fake(sent)), false);
  }
  assert.equal(sent.length, 0);
});

test('a failed send never throws and never logs the key', async () => {
  const log = mock.method(console, 'error', () => {});
  assert.equal(await notifyNewBooking(booking, 'https://tlc.example', env, fake([], 403)), false);
  assert.equal(await notifyNewBooking(booking, 'https://tlc.example', env,
    (async () => { throw new Error('re_TESTONLY123 boom'); }) as typeof fetch), false);
  assert.ok(!inspect(log.mock.calls.map((c) => c.arguments)).includes('re_TESTONLY123'));
  log.mock.restore();
});
