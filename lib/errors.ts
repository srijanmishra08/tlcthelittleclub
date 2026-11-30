/** An error whose message is safe and useful to show to the person using the site. */
export class UserError extends Error {}

/**
 * The functions in lib/schema.ts raise 'USER:<message>' for failures meant for the person using
 * the site. Every database adapter passes its errors through this; anything else is left as it is.
 */
export function fromDatabase(error: unknown): unknown {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.startsWith('USER:') ? new UserError(message.slice(5)) : error;
}
