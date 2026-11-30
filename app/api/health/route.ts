import { health } from '../../../lib/health.ts';
import { db } from '../../../lib/server.ts';

export const dynamic = 'force-dynamic';

export const GET = () => health(db);
