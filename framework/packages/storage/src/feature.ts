import type { Feature } from '@unobase/core';

import { storageRoutes } from './routes.ts';
import { createFileStore, createPublicFileStore, type FileStore } from './store.ts';

declare module '@unobase/core' {
  interface Backend {
    /** Where the files are (the storage feature): local disk or S3. */
    store?: FileStore;
    storage?: FileStore;
    /** Where the public files are (the storage feature). */
    publicStore?: FileStore;
  }
}

const isPublicFile = (path: string) => path.startsWith('/storage/public/');

/** The storage feature (docs/features/storage.md): `/storage`, files on local disk or S3, with their rights in SQL. */
export function storage(): Feature {
  return {
    name: 'storage',
    // Public files, when local storage has no web address of its own: open, even with a refused token.
    isOpen: isPublicFile,
    allowsRefusedToken: isPublicFile,
    setup(backend) {
      const { storage: settings } = backend.config;
      backend.storage = backend.store = createFileStore(settings);
      backend.publicStore = createPublicFileStore(settings);
      backend.log(`storage = ${backend.store.description}, public files: ${backend.publicStore.description}`);
    },
    routes({ app, db, config, store, publicStore }) {
      storageRoutes(app, db, { store: store!, publicStore: publicStore!, limits: config.storage });
    },
  };
}
