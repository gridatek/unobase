import type { Db } from '@unobase/core';
import { logError } from '@unobase/core/internal';

import type { FileStore } from './store.ts';

/** The notification `ub.files`' trigger sends at commit when files are deleted (it carries no data). */
const CHANNEL = 'unobase_deleted_files';
/** Contents removed at the same time. */
const BATCH = 20;

/**
 * Removes the contents of the deleted files, and of the uploads that didn't finish (`ub.deleted_files`,
 * docs/features/storage.md): when a transaction deletes some, those left when the backend starts, and again a minute
 * later those the storage failed to remove.
 */
export class DeletedFiles {
  readonly #db: Db;
  /** By their place: `ub.deleted_files.store`. */
  readonly #stores: Map<string, FileStore>;
  #removing: Promise<void> | undefined;
  #again = false;
  #stopped = false;
  #timer: NodeJS.Timeout | undefined;
  #unlisten: (() => Promise<void>) | undefined;
  /** What was last said of the contents in another storage. */
  #said = '';

  constructor(db: Db, stores: FileStore[]) {
    this.#db = db;
    this.#stores = new Map(stores.map((store) => [store.place, store]));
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
    this.#removing = this.#sweep().finally(() => {
      this.#removing = undefined;
      if (this.#again && !this.#stopped) this.#remove();
    });
  }

  async #sweep(): Promise<void> {
    // A blocked expiration must not hold up the queue of physical deletes, or vice versa.
    const report = (e: unknown) => logError('storage', e);
    await Promise.all([this.#expire().catch(report), this.#expireUploads().catch(report), this.#removeAll().catch(report)]);
  }

  /** The uploads in parts left aside: their contents follow, as those of the deleted files. */
  async #expireUploads(): Promise<void> {
    // Not one that is getting a part: it goes on, and a slow storage would hold this connection too.
    await this.#db.sql`DELETE FROM ub.uploads WHERE id IN (SELECT id FROM ub.uploads WHERE expires_at <= now() FOR UPDATE SKIP LOCKED)`;
  }

  async #removeAll(): Promise<void> {
    while (!this.#stopped && (await this.#removeSome()));
    if (!this.#stopped) await this.#sayElsewhere();
  }

  /** Each expiration is independent. Advance past referenced files and retry them on the next sweep. */
  async #expire(): Promise<void> {
    const { sql } = this.#db;
    let after: string | null = null;
    let failed = 0;
    let firstError: unknown;
    while (!this.#stopped) {
      const files: { id: string }[] = await sql`
        SELECT id FROM ub.files WHERE expires_at <= now() AND (${after}::uuid IS NULL OR id > ${after})
        ORDER BY id LIMIT ${BATCH}`;
      for (const { id } of files) {
        if (this.#stopped) return;
        // A claim may have committed since the SELECT. Skip an upload still being claimed.
        try {
          await sql`DELETE FROM ub.files WHERE id = (
            SELECT id FROM ub.files WHERE id = ${id} AND expires_at <= now() FOR UPDATE SKIP LOCKED)`;
        } catch (e) {
          if (failed === 0) firstError = e;
          failed++;
        }
        after = id;
      }
      if (files.length < BATCH) break;
    }
    if (failed) {
      const reason = String(firstError).replace(/[\r\n]+/g, ' ');
      console.error(`Unobase: could not remove ${failed} expired file${failed === 1 ? '' : 's'}. Will retry. First error: ${reason}`);
    }
  }

  /**
   * One batch, taken for a minute: no other instance removes it meanwhile, and what fails is tried again after it. The
   * storage may be slow: no connection waits for it. True when there may be more, and the storage works.
   */
  async #removeSome(): Promise<boolean> {
    const { sql } = this.#db;
    const files = await sql<{ path: string; store: string; remove_at: string; multipart_id: string | null }[]>`
      UPDATE ub.deleted_files SET remove_at = now() + interval '1 minute'
      WHERE path IN (
        SELECT path FROM ub.deleted_files WHERE remove_at <= now() AND store = ANY(${[...this.#stores.keys()]})
        ORDER BY remove_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
      RETURNING path, store, remove_at, multipart_id`;
    const removed: typeof files[number][] = [];
    const errors: unknown[] = [];
    await Promise.all(
      files.map((file) =>
        this.#stores.get(file.store)!.delete(file.path, file.multipart_id).then(
          () => removed.push(file),
          (e: unknown) => errors.push(e),
        ),
      ),
    );
    if (removed.length > 0) {
      // As they were taken: one to remove again, or from another storage, stays.
      await sql`
        DELETE FROM ub.deleted_files d
        USING unnest(${removed.map((file) => file.path)}::text[], ${removed.map((file) => file.store)}::text[]) AS r (path, store)
        WHERE d.path = r.path AND d.store = r.store AND d.remove_at = ${removed[0]!.remove_at}`;
    }
    if (errors.length > 0) {
      console.error(`Unobase: ${errors.length} file(s) to remove are still in the storage, tried again in a minute:`, errors[0]);
    }
    return files.length === BATCH && removed.length > 0;
  }

  /** The configuration changed, and these are in the storage it had: not removed from there, nor forgotten. */
  async #sayElsewhere(): Promise<void> {
    const elsewhere = await this.#db.sql<{ store: string; files: number }[]>`
      SELECT store, count(*)::int AS files FROM ub.deleted_files
      WHERE remove_at <= now() AND store <> ALL(${[...this.#stores.keys()]}) GROUP BY store ORDER BY store`;
    const said = elsewhere.map(({ store, files }) => `${files} file(s) to remove are in ${store}`).join(', ');
    if (said && said !== this.#said) {
      console.error(
        `Unobase: ${said}, which isn't the storage of the configuration: they stay there. If you moved the files, say so: ` +
          'docs/features/storage.md (Moving to another storage)',
      );
    }
    this.#said = said;
  }
}
