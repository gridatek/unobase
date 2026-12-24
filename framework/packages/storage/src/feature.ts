import type { Feature } from '@unobase/core';

import { storageRoutes } from './routes.ts';
import { createFileStore, createPublicFileStore, type FileStore } from './store.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** Where the files are (the storage feature): local disk or S3. */
    storage?: FileStore;
    /** Where the public files are (the storage feature). */
    publicStore?: FileStore;
  }
}

const isPublicFile = (path: string) => path.startsWith('/api/storage/public/');

/** The storage feature (docs/features/storage.md): `/api/storage`, files on local disk or S3, with their rights in SQL. */
export function storage(): Feature {
  return {
    name: 'storage',
    // Public files, when local storage has no web address of its own: open, even with a refused token.
    isOpen: isPublicFile,
    allowsRefusedToken: isPublicFile,
    setup(backend) {
      const { storage: settings } = backend.config;
      backend.storage = createFileStore(settings);
      backend.publicStore = createPublicFileStore(settings);
      backend.log(`storage = ${backend.storage.description}, public files: ${backend.publicStore.description}`);
      // Their rows go with the user (ON DELETE CASCADE); the files themselves are ours to remove.
      const { db, storage, publicStore } = backend;
      backend.sessionEvents.onUserDelete(async (userId) => {
        const files = await db.sql<{ path: string; public: boolean }[]>`
          SELECT path, public FROM ub.files WHERE owner_id = ${userId}`;
        return async () => {
          for (const file of files) {
            await (file.public ? publicStore : storage).delete(file.path).catch((e: unknown) => {
              console.error(`Unobase: the file ${file.path} of a deleted user is still in the storage:`, e);
            });
          }
        };
      });
    },
    routes({ app, db, config, storage, publicStore }) {
      storageRoutes(app, db, { store: storage!, publicStore: publicStore!, limits: config.storage });
    },
  };
}
