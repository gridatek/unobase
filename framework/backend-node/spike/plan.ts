// Prints the SQL Better Auth's migration planner wants for spike/auth.ts on the database in SPIKE_DATABASE_URL.
import { getMigrations } from 'better-auth/db/migration';

import { createAuth } from './auth.ts';

const { auth, sql } = createAuth(process.env['SPIKE_DATABASE_URL']!);
const plan = await getMigrations(auth.options, { throwOnUnsafe: false });
console.log('to create:', plan.toBeCreated.map((t) => t.table).join(', ') || '(none)');
console.log(
  'to add:',
  plan.toBeAdded.map((t) => `${t.table}(${Object.keys(t.fields).join(', ')})`).join('; ') || '(none)',
);
console.log(await plan.compileMigrations());
await sql.end();
