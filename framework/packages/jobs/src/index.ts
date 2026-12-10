/** @unobase/jobs: the job worker and schedules (docs/features/jobs.md). */
export { jobs, type JobsOptions } from './piece.ts';
export { type Job, type JobHandler, JobWorker, type JobWorkerOptions, JOBS_CHANNEL } from './worker.ts';
