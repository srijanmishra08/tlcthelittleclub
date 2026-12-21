import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enquiryWhatsAppUrl } from '../lib/whatsapp.ts';
import { type BookingInput } from '../lib/rules.ts';
import { TERMS_VERSION } from '../lib/terms.ts';

const input: BookingInput = {
  serviceType: 'day', city: 'Delhi', eventType: 'Wedding or function', location: 'Test venue & hall',
  childNames: 'Mira, Kabir', childAges: [3, 6], day: '2026-12-02', endDay: '2026-12-04',
  start: 600, duration: 480, parentName: 'Ananya', phone: '9876543210', email: 'parent@example.com',
  address: 'Test address', emergencyName: 'Ravi', emergencyPhone: '9123456780', notes: 'Notes & care',
};

test('the pre-filled WhatsApp message includes all submitted fields, dates and consent', () => {
  const url = new URL(enquiryWhatsAppUrl(25, input));
  assert.equal(url.origin + url.pathname, 'https://wa.me/919630173001');
  const message = url.searchParams.get('text')!;
  for (const value of ['Enquiry #25', 'Delhi', 'Wedding or function', 'Test venue & hall', 'Day service',
    '2 Dec, 2026', '4 Dec, 2026', '10:00 am – 6:00 pm', '480 minutes per day', 'Mira, Kabir', '3, 6', 'Ananya',
    '+919876543210', 'parent@example.com', 'Test address', 'Ravi', '+919123456780', 'Notes & care', TERMS_VERSION]) {
    assert.ok(message.includes(value), value);
  }
});

test('hourly enquiries include the preferred hours and omitted optional fields', () => {
  const url = new URL(enquiryWhatsAppUrl(26, { ...input, serviceType: 'hourly', duration: 120, endDay: input.day, email: '', notes: '', address: '' }));
  const message = url.searchParams.get('text')!;
  assert.match(message, /Hourly/);
  assert.match(message, /10:00 am – 12:00 pm/);
  assert.match(message, /Email: Not provided/);
  assert.match(message, /Health & care notes: None provided/);
  assert.doesNotMatch(message, /To date:/);
});
