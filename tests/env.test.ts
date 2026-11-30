import { test } from 'node:test';
import assert from 'node:assert/strict';
import { databaseChoice, databaseUrl } from '../lib/env.ts';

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

test('a connection string wins, then the Supabase URL and secret key, then the embedded database', () => {
  const supa = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_x' };
  assert.deepEqual(databaseChoice({ ...supa, POSTGRES_URL: 'postgres://b' }), { kind: 'postgres', url: 'postgres://b' });
  assert.deepEqual(databaseChoice({ ...supa, VERCEL: '1' }), { kind: 'supabase', url: supa.SUPABASE_URL, key: supa.SUPABASE_SECRET_KEY });
  assert.deepEqual(databaseChoice({ SUPABASE_URL: supa.SUPABASE_URL }), { kind: 'embedded' });
  assert.deepEqual(databaseChoice({}), { kind: 'embedded' });
});

test('on Vercel without either, DATABASE_URL_MISSING names both routes', () => {
  for (const env of [{ VERCEL: '1' }, { VERCEL: '1', SUPABASE_URL: 'https://x.supabase.co' }]) {
    assert.throws(() => databaseChoice(env), (e: Error & { code?: string }) =>
      e.code === 'DATABASE_URL_MISSING' && /SUPABASE_URL/.test(e.message) && /SUPABASE_SECRET_KEY/.test(e.message)
      && /DATABASE_URL/.test(e.message) && !e.message.includes('x.supabase.co'));
  }
});
