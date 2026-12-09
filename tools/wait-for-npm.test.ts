/**
 * After publishing (.github/workflows/publish-packages.yml): every package of the release can be installed, or the
 * workflow fails. npm may accept a package ("being processed") and serve it later, or never.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { waitForPackages } from './wait-for-npm.ts';

/** npm, as the test plays it: each package installable from its nth check on (never: Infinity). */
function registry(from: Record<string, number>) {
  const checks: string[] = [];
  const waits: number[] = [];
  return {
    checks,
    waits,
    options: {
      installable: async (spec: string) => {
        checks.push(spec);
        return checks.filter((s) => s === spec).length >= (from[spec] ?? 1);
      },
      wait: async (ms: number) => void waits.push(ms),
      attempts: 4,
      interval: 30_000,
      log: () => {},
    },
  };
}

test('every package installable: nothing missing, no wait', async () => {
  const npm = registry({});
  assert.deepEqual(await waitForPackages(['core', 'fastify'], '0.9.0', npm.options), []);
  assert.deepEqual(npm.checks, ['@unobase/core@0.9.0', '@unobase/fastify@0.9.0']);
  assert.deepEqual(npm.waits, []);
});

test('a package npm is still processing: waited for, only it checked again', async () => {
  const npm = registry({ '@unobase/fastify@0.9.0': 3 });
  assert.deepEqual(await waitForPackages(['core', 'fastify'], '0.9.0', npm.options), []);
  assert.deepEqual(npm.checks, [
    '@unobase/core@0.9.0',
    '@unobase/fastify@0.9.0',
    '@unobase/fastify@0.9.0',
    '@unobase/fastify@0.9.0',
  ]);
  assert.deepEqual(npm.waits, [30_000, 30_000]);
});

test('a package that never comes: named, after the last attempt', async () => {
  const npm = registry({ '@unobase/fastify@0.9.0': Infinity });
  assert.deepEqual(await waitForPackages(['core', 'fastify'], '0.9.0', npm.options), ['@unobase/fastify@0.9.0']);
  assert.equal(npm.checks.filter((s) => s === '@unobase/fastify@0.9.0').length, 4);
  assert.equal(npm.waits.length, 3, 'no wait after the last attempt');
});
