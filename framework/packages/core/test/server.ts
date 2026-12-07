/**
 * The backend for the integration tests: every piece (or the ones given), served in a Hono app by `@unobase/hono`, as
 * a project's backend is (docs/backend.md); its parts typed as present (each piece adds them to `Backend`, optional).
 */
import { Hono } from 'hono';

import { admin } from '../../admin/src/index.ts';
import { auth } from '../../auth/src/index.ts';
import { email, type Mailer } from '../../email/src/index.ts';
import { serve, unobase } from '../../hono/src/index.ts';
import { type JobWorker, jobs } from '../../jobs/src/index.ts';
import { openapi } from '../../openapi/src/index.ts';
import { type LiveHub, realtime, type RealtimeHub } from '../../realtime/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';
import { type FileStore, storage } from '../../storage/src/index.ts';
import { type BackendOptions, createBackend, type Piece, type RunningBackend } from '../src/index.ts';

/** Every piece, in their order. */
export function allPieces(): Piece[] {
  return [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()];
}

/** Paths open without a session with every piece. */
export function isOpenPath(path: string): boolean {
  return (
    path === '/actuator/health' ||
    path.startsWith('/actuator/health/') ||
    allPieces().some((piece) => piece.isOpen?.(path))
  );
}

export interface RunningServer extends RunningBackend {
  store: FileStore;
  realtime: RealtimeHub;
  live: LiveHub;
  jobs: JobWorker;
  mailer: Mailer;
}

export interface StartOptions extends BackendOptions {
  /** The project's routes and job handlers, in its Hono app. */
  configure?: (app: Hono, backend: RunningServer) => void | Promise<void>;
}

/** Starts the backend with every piece (or `pieces`), in a Hono app. */
export async function start(options: StartOptions = {}): Promise<RunningServer> {
  const { configure, ...rest } = options;
  const backend = await createBackend({ pieces: allPieces(), ...rest });
  try {
    const app = new Hono();
    app.use(unobase(backend));
    await configure?.(app, backend as unknown as RunningServer);
    return (await serve(app, backend)) as RunningServer;
  } catch (e) {
    await backend.close();
    throw e;
  }
}
