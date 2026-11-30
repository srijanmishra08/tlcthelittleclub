import type { Db } from './db.ts';
import { UserError } from './errors.ts';

const reply = (ok: boolean) =>
  Response.json({ ok }, { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });

export async function health(open: () => Promise<Db>): Promise<Response> {
  try {
    await (await open()).query('select 1');
    return reply(true);
  } catch (error) {
    // Only a code or a message written for users: driver messages can name the host and user.
    const e = error as Error & { code?: string };
    console.error('Health check failed:', e instanceof UserError ? e.message : (e.code ?? e.name));
    return reply(false);
  }
}
