/**
 * After publishing (.github/workflows/publish-packages.yml): waits until every package of the release can be installed
 * from npm, at its version and under its npm tag (`npm install @unobase/<name>` gets latest), and fails otherwise. npm
 * may accept a package ("Your package is being processed") and serve it minutes later, or never; its tag may stay on
 * the previous version a while. 0.9.0's @unobase/fastify did both.
 *
 *   node tools/wait-for-npm.ts <version> <npm tag> <package>...
 *   node tools/wait-for-npm.ts 0.9.0 latest client core auth …
 */
export interface WaitOptions {
  /** What keeps `spec` (`@unobase/<name>@<version>`) from being installed under `tag`, in npm's words; null: nothing. */
  problem(spec: string, tag: string): Promise<string | null>;
  wait(ms: number): Promise<void>;
  /** Checks of each package, at most. */
  attempts: number;
  /** Between two rounds of checks. */
  interval: number;
  log(message: string): void;
}

/**
 * The packages still not ready after the last attempt, each with npm's last answer (none: all ready). Only the ones
 * not ready are checked again.
 */
export async function waitForPackages(
  names: string[],
  version: string,
  tag: string,
  options: WaitOptions,
): Promise<string[]> {
  let pending = names.map((name) => ({ spec: `@unobase/${name}@${version}`, problem: '' }));
  for (let attempt = 1; ; attempt++) {
    // All at once: a round takes about a second, so 30 attempts are 15 minutes.
    const answers = await Promise.all(pending.map((p) => options.problem(p.spec, tag)));
    pending.forEach((p, i) => (p.problem = answers[i] ?? ''));
    pending = pending.filter((p) => p.problem !== '');
    const missing = pending.map((p) => `${p.spec}: ${p.problem}`);
    if (missing.length === 0 || attempt === options.attempts) return missing;
    options.log(`Not ready yet (attempt ${attempt} of ${options.attempts}): ${missing.join(', ')}`);
    await options.wait(options.interval);
  }
}

const REGISTRY = 'https://registry.npmjs.org';

/**
 * What npm install would get: the version's document and its tarball, and the tag on that version. Straight from the
 * registry (its CDN may answer from its cache for a moment: a later attempt sees the change).
 */
export async function npmProblem(spec: string, tag: string): Promise<string | null> {
  const at = spec.lastIndexOf('@');
  const name = spec.slice(0, at).replace('/', '%2f');
  const version = spec.slice(at + 1);
  try {
    const doc = await fetch(`${REGISTRY}/${name}/${version}`);
    if (!doc.ok) return `not on npm (${doc.status})`;
    const tarball = ((await doc.json()) as { dist?: { tarball?: string } }).dist?.tarball;
    if (!tarball) return 'no tarball';
    const download = await fetch(tarball, { method: 'HEAD' });
    if (!download.ok) return `its tarball answers ${download.status}`;
    const tags = await fetch(`${REGISTRY}/-/package/${name}/dist-tags`);
    if (!tags.ok) return `its tags answer ${tags.status}`;
    const tagged = ((await tags.json()) as Record<string, string>)[tag];
    return tagged === version ? null : `${tag} is ${tagged ?? 'not set'}`;
  } catch (e) {
    return `the registry can't be reached (${(e as Error).message})`;
  }
}

if (import.meta.main) {
  const [version, tag, ...names] = process.argv.slice(2);
  if (!version || !tag || names.length === 0) {
    console.error('Usage: node tools/wait-for-npm.ts <version> <npm tag> <package>...');
    process.exit(2);
  }
  const missing = await waitForPackages(names, version, tag, {
    problem: npmProblem,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    attempts: 30,
    interval: 30_000,
    log: console.log,
  });
  if (missing.length > 0) {
    console.error(`Not ready on npm after 15 minutes:\n  ${missing.join('\n  ')}`);
    // A rerun skips the versions npm view finds, and npm refuses to publish over one it accepted: only for the others.
    console.error(
      `npm may still be processing them: check later with npm view @unobase/<name>@${version} (and npm dist-tag ls ` +
        '@unobase/<name>). Rerun the workflow only for a package npm never accepted.',
    );
    process.exit(1);
  }
  console.log(`Every package installable from npm: ${names.length} at ${version}, under ${tag}`);
}
