/**
 * The backend with every piece, for the integration tests: `start()` of core with them all, and its parts typed as
 * present (each piece adds them to `Backend`, optional).
 */
import { admin } from '../../admin/src/index.ts';
import { auth } from '../../auth/src/index.ts';
import { email, type Mailer } from '../../email/src/index.ts';
import { type JobWorker, jobs } from '../../jobs/src/index.ts';
import { openapi } from '../../openapi/src/index.ts';
import { type LiveHub, realtime, type RealtimeHub } from '../../realtime/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';
import { type FileStore, storage } from '../../storage/src/index.ts';
import { type Piece, type RunningBackend, start as startBackend, type StartOptions } from '../src/index.ts';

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

type ServerOptions = Omit<StartOptions, 'pieces' | 'configure'> & {
  configure?: (app: RunningServer['app'], backend: RunningServer) => void | Promise<void>;
};

/** Starts the backend with every piece. */
export async function start(options: ServerOptions = {}): Promise<RunningServer> {
  const { configure, ...rest } = options;
  const running = await startBackend({
    ...rest,
    pieces: allPieces(),
    configure: configure && ((app, backend) => configure(app, backend as RunningServer)),
  });
  return running as RunningServer;
}
