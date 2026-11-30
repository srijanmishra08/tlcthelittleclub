import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import pg from 'pg';
import { poolConfig } from '../lib/db.ts';

const REMOTE = 'postgresql://postgres.abcd:p%40ss%23word@aws-0-ap-south-1.pooler.supabase.com:6543/postgres';
const PEM = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----';
/** What pg itself ends up using, after its own merging of options. */
const effective = (url: string, ca = '') => new pg.Client(poolConfig(url, ca));

test('a remote database is reached over verified TLS', () => {
  const c = effective(REMOTE);
  assert.deepEqual(c.ssl, { rejectUnauthorized: true });
  assert.deepEqual([c.host, c.port, c.user, c.password, c.database],
    ['aws-0-ap-south-1.pooler.supabase.com', 6543, 'postgres.abcd', 'p@ss#word', 'postgres']);
});

test('nothing in the query string can weaken TLS or change the host', () => {
  for (const query of ['sslmode=disable', 'sslmode=no-verify', 'sslmode=require&uselibpqcompat=true', 'ssl=0',
    'ssl=no-verify', 'sslrootcert=/nonexistent', 'host=localhost']) {
    const c = effective(`${REMOTE}?${query}`);
    assert.deepEqual(c.ssl, { rejectUnauthorized: true }, query);
    assert.equal(c.host, 'aws-0-ap-south-1.pooler.supabase.com', query);
  }
});

test('DATABASE_CA_CERT becomes the trusted CA, with or without literal \\n', () => {
  for (const value of [PEM, PEM.replaceAll('\n', '\\n'), `${PEM}\n`]) {
    assert.deepEqual(poolConfig(REMOTE, value).ssl, { rejectUnauthorized: true, ca: PEM });
  }
  assert.throws(() => poolConfig(REMOTE, '/path/to/prod-ca-2021.crt'), /DATABASE_CA_CERT/);
});

test('a database on this machine needs no TLS', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(effective(`postgres://u:p@${host}:5432/app?sslmode=require`).ssl, false, host);
  }
});

test('the pool is small and gives up instead of hanging', () => {
  const c = poolConfig(REMOTE, '');
  assert.ok(c.max! >= 1 && c.max! <= 5);
  assert.ok(c.idleTimeoutMillis! > 0 && c.idleTimeoutMillis! <= 30_000);
  assert.ok(c.connectionTimeoutMillis! > 0 && c.connectionTimeoutMillis! <= 15_000);
});

test('a bad connection string is reported without repeating it', () => {
  for (const url of ['postgres://u:s3cret#x@db.example.com/app', 'postgres://u:s3cret%zz@db.example.com/app',
    'https://s3cret.supabase.co', 's3cret']) {
    assert.throws(() => poolConfig(url, ''), (error: Error) => {
      assert.match(error.message, /DATABASE_URL/);
      assert.ok(!inspect(error).includes('s3cret'), url);
      return true;
    });
  }
});
