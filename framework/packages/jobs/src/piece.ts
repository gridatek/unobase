import type { Piece } from '@unobase/core';

import { checkKind, type JobHandler, JobWorker } from './worker.ts';

declare module '@unobase/core' {
  interface Backend {
    /** Background jobs run by this instance (the jobs piece). The project's handlers: `jobs({ handlers })`. */
    jobs?: JobWorker;
  }
}

export interface JobsOptions {
  /**
   * The project's code handlers, by job kind (docs/features/jobs.md): `{ send_welcome_email: async (job) => { … } }`.
   * A kind is lowercase letters, digits and _, starting with a letter.
   */
  handlers?: Readonly<Record<string, JobHandler>>;
}

/** The jobs piece (docs/features/jobs.md): runs the jobs and schedules of `ub_jobs`, with the project's handlers. */
export function jobs(options: JobsOptions = {}): Piece {
  const handlers = Object.entries(options.handlers ?? {});
  // Refused here, where the backend's code lists them, before anything starts.
  for (const [kind] of handlers) checkKind(kind);
  return {
    name: 'jobs',
    setup(backend) {
      backend.jobs = new JobWorker(backend.db, backend.config.jobs);
      for (const [kind, handler] of handlers) backend.jobs.handle(kind, handler);
    },
    async listening({ jobs }) {
      await jobs!.start();
    },
    async stop({ jobs }) {
      // Running jobs finish first (or are left to their lease).
      await jobs!.stop();
    },
  };
}
