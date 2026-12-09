import type { Piece } from '@unobase/core';

import { JobWorker } from './worker.ts';

declare module '@unobase/core' {
  interface Backend {
    /** Background jobs run by this instance (the jobs piece): add handlers with `jobs.handle()`. */
    jobs?: JobWorker;
  }
}

/** The jobs piece (docs/features/jobs.md): runs the jobs and schedules of `ub_jobs`, with the project's handlers. */
export function jobs(): Piece {
  return {
    name: 'jobs',
    setup(backend) {
      backend.jobs = new JobWorker(backend.db, backend.config.jobs);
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
