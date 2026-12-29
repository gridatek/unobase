/** One copy of the test app. Different releases write the same rows during a rolling migration. */
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import { auth } from '@unobase/auth';
import { email } from '@unobase/email';
import { mountUnobase, unobaseErrorHandler } from '@unobase/hono';
import { jobs, type BackendJobHandler } from '@unobase/jobs';
import { realtime } from '@unobase/realtime';

const [copy, previous, version] = process.argv.slice(2);
const record: BackendJobHandler = async (job, backend) => {
  await backend.db.asSystem((sql) => sql`
    INSERT INTO public.runs (job, kind, attempt, worker) VALUES (${job.id}, ${job.kind}, ${job.attempt}, ${copy})`);
};
const app = new Hono();
const ub = await mountUnobase(app, {
  settings: JSON.parse(process.env['SETTINGS']!),
  features: [
    auth(), realtime([{ name: 'updates', public: true }]),
    jobs({ handlers: {
      work: record,
      tick: record,
      // Only this copy can start this job. Its replacement can finish the next attempt.
      [`held_${copy}`]: async (job, backend) => {
        await record(job, backend);
        await new Promise<void>(() => {});
      },
      [`held_${previous}`]: record,
    } }),
    email(),
  ],
});
app.onError(unobaseErrorHandler(ub));
app.get('/me', (c) => c.json({ copy, email: ub.getCurrentUserOrThrow().email }));
app.get('/hold', async (c) => {
  await ub.db.asSystem((sql) => sql`SELECT pg_advisory_xact_lock(7321)`);
  return c.text(copy!);
});
app.post('/write', async (c) => {
  const { n } = await c.req.json<{ n: number }>();
  await ub.db.asSystem(async (sql) => {
    if (version === '1') await sql`INSERT INTO public.writes (n, worker) VALUES (${n}, ${copy})`;
    else if (version === '2') await sql`INSERT INTO public.writes (n, worker, version) VALUES (${n}, ${copy}, ${version})`;
    else await sql`INSERT INTO public.writes (n, worker, version, added_at) VALUES (${n}, ${copy}, ${version}, now())`;
    await sql`SELECT ub.publish('updates', 'written', to_jsonb(${n}::int))`;
  });
  return c.json({ n, copy });
});

const server = createServer(getRequestListener(app.fetch));
await ub.start(server);
server.listen(3000);
process.once('SIGTERM', () => {
  server.close(() => void ub.close());
  void ub.stop();
});
