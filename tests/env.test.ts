import { test } from 'node:test';
import assert from 'node:assert/strict';
import { databaseUrl } from '../lib/env.ts';

test('DATABASE_URL is used when set', () => {
  assert.equal(databaseUrl({ DATABASE_URL: 'postgres://a', POSTGRES_URL: 'postgres://b' }), 'postgres://a');
});

test('falls back to POSTGRES_URL, which the Supabase integration for Vercel fills in', () => {
  assert.equal(databaseUrl({ POSTGRES_URL: 'postgres://b' }), 'postgres://b');
  assert.equal(databaseUrl({ DATABASE_URL: '', POSTGRES_URL: 'postgres://b' }), 'postgres://b');
});

test('is undefined when neither is set, so the embedded database is used locally', () => {
  assert.equal(databaseUrl({}), undefined);
});
