import type { Feature } from '@unobase/core';

import { DeletedFiles } from './deleted-files.ts';
import { storageRoutes } from './routes.ts';
import { checkWritable, createFileStore, createPublicFileStore, type FileStore } from './store.ts';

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
  let deleted: DeletedFiles | undefined;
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
    },
    routes({ app, db, config, storage, publicStore }) {
      storageRoutes(app, db, { store: storage!, publicStore: publicStore!, limits: config.storage });
    },
    async start({ config: { storage: settings } }) {
      if (settings.type === 'local') await checkWritable(settings.local.path);
    },
    async ready({ db, storage, publicStore }) {
      deleted = new DeletedFiles(db, [storage!, publicStore!]);
      await deleted.start();
    },
    async stop() {
      await deleted?.stop();
    },
  };
}
