import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import type { Piece } from '@unobase/core';
import { email } from '@unobase/email';
import { jobs } from '@unobase/jobs';
import { openapi } from '@unobase/openapi';
import { realtime } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';

/** Every piece, in their order: what `start()` of @unobase/server runs. */
export function allPieces(): Piece[] {
  return [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()];
}

/**
 * Paths open without a session with every piece. Everything else, including the project's own routes, requires a
 * logged-in user: 401 otherwise.
 */
export function isOpenPath(path: string): boolean {
  return (
    path === '/actuator/health' ||
    path.startsWith('/actuator/health/') ||
    allPieces().some((piece) => piece.isOpen?.(path))
  );
}
