/**
 * After publishing (.github/workflows/publish-packages.yml): every package of the release can be installed, at its
 * version and under its npm tag, or the workflow fails. npm may accept a package ("being processed") and serve it
 * later, or never; its tag may stay on the previous version a while.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { waitForPackages } from './wait-for-npm.ts';

/** npm, as the test plays it: each package's problems, one per check, then none. */
function registry(problems: Record<string, (string | null)[]>) {
  const checks: string[] = [];
  const waits: number[] = [];
  return {
    checks,
    waits,
    options: {
      problem: async (spec: string, tag: string) => {
        checks.push(`${spec} ${tag}`);
        return problems[spec]?.shift() ?? null;
      },
      wait: async (ms: number) => void waits.push(ms),
      attempts: 4,
      interval: 30_000,
      log: () => {},
    },
  };
}

test('every package installable under its tag: nothing missing, no wait', async () => {
  const npm = registry({});
  assert.deepEqual(await waitForPackages(['core', 'fastify'], '0.9.0', 'latest', npm.options), []);
  assert.deepEqual(npm.checks, ['@unobase/core@0.9.0 latest', '@unobase/fastify@0.9.0 latest']);
  assert.deepEqual(npm.waits, []);
});

test('a package npm is still processing, or whose tag is still on the last version: waited for, only it checked again', async () => {
  const npm = registry({
    '@unobase/fastify@0.9.0': ['not on npm (404)', 'latest is 0.8.0'],
  });
  assert.deepEqual(await waitForPackages(['core', 'fastify'], '0.9.0', 'latest', npm.options), []);
  assert.deepEqual(npm.checks, [
    '@unobase/core@0.9.0 latest',
    '@unobase/fastify@0.9.0 latest',
    '@unobase/fastify@0.9.0 latest',
    '@unobase/fastify@0.9.0 latest',
  ]);
  assert.deepEqual(npm.waits, [30_000, 30_000]);
});

test("a package that never comes: named with npm's last answer, after the last attempt", async () => {
  const npm = registry({ '@unobase/fastify@0.9.0': Array(4).fill('latest is 0.8.0') });
  assert.deepEqual(await waitForPackages(['core', 'fastify'], '0.9.0', 'latest', npm.options), [
    '@unobase/fastify@0.9.0: latest is 0.8.0',
  ]);
  assert.equal(npm.checks.filter((s) => s.startsWith('@unobase/fastify')).length, 4);
  assert.equal(npm.waits.length, 3, 'no wait after the last attempt');
});
