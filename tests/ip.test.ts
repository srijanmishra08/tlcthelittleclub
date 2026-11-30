import { test } from 'node:test';
import assert from 'node:assert/strict';
import { platformIp } from '../lib/ip.ts';

const headers = (h: Record<string, string>) => (name: string) => h[name] ?? null;

test('on Vercel the forwarded address is used', () => {
  assert.equal(platformIp(headers({ 'x-forwarded-for': '203.0.113.9' }), true), '203.0.113.9');
  assert.equal(platformIp(headers({ 'x-vercel-forwarded-for': '198.51.100.4', 'x-forwarded-for': '203.0.113.9' }), true), '198.51.100.4');
  assert.equal(platformIp(headers({}), true), '');
});

test('elsewhere the header is not believed, since the caller writes it', () => {
  assert.equal(platformIp(headers({ 'x-forwarded-for': '203.0.113.9' }), false), '');
});
