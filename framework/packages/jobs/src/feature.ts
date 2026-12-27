import type { FeatureContext, Feature } from '@unobase/core';
import { checkOptions, createOwnConnection } from '@unobase/core/internal';

import { checkKind, type Job, JobWorker } from './worker.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** Background jobs run by this instance (the jobs feature). The project's handlers: `jobs({ handlers })`. */
    jobs?: JobWorker;
  }
}

/**
 * A code handler given to `jobs({ handlers })`: the job, and `ub`, which runs as who the job runs as (`ub.db.transaction`,
 * `ub.sendEmail`…), without a closure on the variable being declared.
 */
export type BackendJobHandler = (job: Job, ub: FeatureContext) => Promise<void> | void;

export interface JobsOptions {
  /**
   * The project's code handlers, by job kind (docs/features/jobs.md): `{ send_welcome_email: async (job, ub) => { … } }`.
   * A kind is at most 59 lowercase letters, digits and _, starting with a letter.
   */
  handlers?: Readonly<Record<string, BackendJobHandler>>;
}

/** The jobs feature (docs/features/jobs.md): runs the jobs and schedules of `ub.jobs`, with the project's handlers. */
export function jobs(options: JobsOptions = {}): Feature {
  checkOptions('jobs', options, { handlers: true });
  const handlers = Object.entries(options.handlers ?? {});
  // Refused here, where the backend's code lists them, before anything starts.
  for (const [kind] of handlers) checkKind(kind);
  return {
    name: 'jobs',
    setup(backend) {
      backend.jobs = new JobWorker(backend.db, createOwnConnection(backend.config.db, 'unobase-jobs'), backend.config.jobs);
      for (const [kind, handler] of handlers) backend.jobs.handle(kind, (job) => handler(job, backend));
    },
    async ready({ jobs }) {
      await jobs!.start();
    },
    async stop({ jobs }) {
      // Running jobs finish first (or are left to their lease).
      await jobs!.stop();
    },
  };
}
