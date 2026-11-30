import { createHash } from 'node:crypto';

/**
 * The caller's address as Vercel reports it, or '' when there is none to trust: anywhere else
 * these headers hold whatever the caller typed.
 */
export function platformIp(header: (name: string) => string | null, onVercel = Boolean(process.env.VERCEL)): string {
  if (!onVercel) return '';
  return (header('x-vercel-forwarded-for') ?? header('x-forwarded-for') ?? '').split(',')[0].trim();
}

/** What gets stored in place of an address. '' stays ''. */
export const hashIp = (ip: string) => ip && createHash('sha256').update(ip).digest('hex');
