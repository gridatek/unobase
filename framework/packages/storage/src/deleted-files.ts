import type { Db } from '@unobase/core';
import { logError } from '@unobase/core/internal';

import type { FileStore } from './store.ts';

/** The notification `ub.files`' trigger sends at commit when files are deleted (it carries no data). */
const CHANNEL = 'unobase_deleted_files';
/** Contents removed at the same time. */
const BATCH = 20;

/**
 * Removes the contents of the deleted files (`ub.deleted_files`, docs/features/storage.md): when a transaction deletes
 * some, those left when the backend starts, and again a minute later those the storage failed to remove.
 */
export class DeletedFiles {
  readonly #db: Db;
  readonly #store: FileStore;
  readonly #publicStore: FileStore;
  #removing: Promise<void> | undefined;
  #again = false;
  #stopped = false;
  #timer: NodeJS.Timeout | undefined;
  #unlisten: (() => Promise<void>) | undefined;

  constructor(db: Db, store: FileStore, publicStore: FileStore) {
    this.#db = db;
    this.#store = store;
    this.#publicStore = publicStore;
  }

  async start(): Promise<void> {
    const remove = () => this.#remove();
    // The second: once it listens, also after the connection was lost.
    const listener = await this.#db.sql.listen(CHANNEL, remove, remove);
    this.#unlisten = () => listener.unlisten();
    this.#timer = setInterval(remove, 60 * 1000).unref();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearInterval(this.#timer);
    await this.#unlisten?.().catch(() => undefined);
    await this.#removing;
  }

  #remove(): void {
    if (this.#removing) {
      this.#again = true;
      return;
    }
    this.#again = false;
    this.#removing = this.#removeAll()
      .catch((e: unknown) => logError('storage', e))
      .finally(() => {
        this.#removing = undefined;
        if (this.#again && !this.#stopped) this.#remove();
      });
  }

  async #removeAll(): Promise<void> {
    while (!this.#stopped && (await this.#removeSome()));
  }

  /** One batch, which no other instance takes meanwhile. True when there may be more, and the storage works. */
  #removeSome(): Promise<boolean> {
    return this.#db.asSystem(async (sql) => {
      const files = await sql<{ path: string; public: boolean }[]>`
        SELECT path, public FROM ub.deleted_files WHERE remove_at <= now()
        ORDER BY remove_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
      const removed: string[] = [];
      const failed: string[] = [];
      let error: unknown;
      await Promise.all(
        files.map((file) =>
          (file.public ? this.#publicStore : this.#store).delete(file.path).then(
            () => removed.push(file.path),
            (e: unknown) => {
              failed.push(file.path);
              error = e;
            },
          ),
        ),
      );
      await sql`DELETE FROM ub.deleted_files WHERE path = ANY(${removed})`;
      if (failed.length > 0) {
        await sql`UPDATE ub.deleted_files SET remove_at = now() + interval '1 minute' WHERE path = ANY(${failed})`;
        console.error(
          `Unobase: the content of ${failed.length} deleted file(s) is still in the storage, tried again in a minute:`,
          error,
        );
      }
      return files.length === BATCH && removed.length > 0;
    });
  }
}
