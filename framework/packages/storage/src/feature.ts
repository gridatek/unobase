import type { Feature, FeatureContext } from '@unobase/core';

import { checkBuckets, loadSharp, type StoragePolicy } from './buckets.ts';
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

/** Read without a login: a public file, or a private one by its temporary link. */
const isPublicFile = (path: string) => /^\/api\/storage\/(public|temporary)\//.test(path);

/** The storage feature (docs/features/storage.md): `/api/storage`, files on local disk or S3, with their rights in SQL. */
export function storage(policy: StoragePolicy = {}): Feature {
  checkBuckets(policy);
  const cleaners = new WeakMap<FeatureContext, DeletedFiles>();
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
    routes(backend) {
      const { config, storage, publicStore } = backend;
      storageRoutes(backend, { store: storage!, publicStore: publicStore!, config: config.storage }, policy);
    },
    async start({ config: { storage: settings } }) {
      if (Object.values(policy.buckets ?? {}).some(bucket => bucket.image)) await loadSharp();
      if (settings.type === 'local') await checkWritable(settings.local.path);
    },
    async ready(backend) {
      const deleted = new DeletedFiles(backend.db, [backend.storage!, backend.publicStore!]);
      cleaners.set(backend, deleted);
      await deleted.start();
    },
    async stop(backend) {
      await cleaners.get(backend)?.stop();
    },
  };
}
