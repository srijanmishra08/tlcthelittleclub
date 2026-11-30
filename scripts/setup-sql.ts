// Writes supabase/setup.sql from lib/schema.ts. Run after changing the schema, and commit the result:
// tests/supabase.test.ts fails while the file is out of date.
import { writeFileSync } from 'node:fs';
import { setupSql } from '../lib/db.ts';

writeFileSync(new URL('../supabase/setup.sql', import.meta.url), setupSql());
console.log('Wrote supabase/setup.sql');
