/**
 * @unobase/server: every piece of a Unobase backend, assembled (docs/backend.md). The pieces are also packages of
 * their own, for a backend that needs only some of them (docs/architecture.md, "The backend").
 */
export * from '@unobase/core';
export * from '@unobase/auth';
export * from '@unobase/rpc';
export * from '@unobase/storage';
export * from '@unobase/realtime';
export * from '@unobase/jobs';
export * from '@unobase/email';
export * from '@unobase/openapi';
export * from '@unobase/admin';
export { allPieces, isOpenPath } from './pieces.ts';
export { type RunningServer, type ServerContext, start, type StartOptions } from './server.ts';
