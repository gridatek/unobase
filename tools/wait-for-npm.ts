/**
 * After publishing (.github/workflows/publish-packages.yml): waits until every package of the release can be installed
 * from npm, and fails otherwise. npm may accept a package ("Your package is being processed") and serve it minutes
 * later, or never: 0.9.0's @unobase/fastify answered 404 for a while after a successful publish.
 *
 *   node tools/wait-for-npm.ts 0.9.0 client core auth …
 */
export interface WaitOptions {
  /** `@unobase/<name>@<version>` can be installed: npm knows it, and its tarball downloads. */
  installable(spec: string): Promise<boolean>;
  wait(ms: number): Promise<void>;
  /** Checks of each package, at most. */
  attempts: number;
  /** Between two rounds of checks. */
  interval: number;
  log(message: string): void;
}

/** The packages still missing after the last attempt (none: all installable). Only the missing ones are checked again. */
export async function waitForPackages(names: string[], version: string, options: WaitOptions): Promise<string[]> {
  let missing = names.map((name) => `@unobase/${name}@${version}`);
  for (let attempt = 1; ; attempt++) {
    const results = await Promise.all(missing.map((spec) => options.installable(spec)));
    missing = missing.filter((_, i) => !results[i]);
    if (missing.length === 0 || attempt === options.attempts) return missing;
    options.log(`Not installable yet (attempt ${attempt} of ${options.attempts}): ${missing.join(', ')}`);
    await options.wait(options.interval);
  }
}

const REGISTRY = 'https://registry.npmjs.org';

/** The registry knows the version (its document, not a cache's), and its tarball downloads, as npm install gets it. */
async function installable(spec: string): Promise<boolean> {
  const at = spec.lastIndexOf('@');
  const name = spec.slice(0, at).replace('/', '%2f');
  try {
    const doc = await fetch(`${REGISTRY}/${name}/${spec.slice(at + 1)}`, { cache: 'no-store' });
    if (!doc.ok) return false;
    const tarball = ((await doc.json()) as { dist?: { tarball?: string } }).dist?.tarball;
    return !!tarball && (await fetch(tarball, { method: 'HEAD' })).ok;
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const [version, ...names] = process.argv.slice(2);
  if (!version || names.length === 0) {
    console.error('Usage: node tools/wait-for-npm.ts <version> <package>...');
    process.exit(2);
  }
  const missing = await waitForPackages(names, version, {
    installable,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    attempts: 30,
    interval: 30_000,
    log: console.log,
  });
  if (missing.length > 0) {
    console.error(`Not installable from npm after 15 minutes: ${missing.join(', ')}`);
    console.error('Run "Publish the packages" again on this version: it publishes only what is missing.');
    process.exit(1);
  }
  console.log(`Every package installable from npm: ${names.length} at ${version}`);
}
