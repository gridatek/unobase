/**
 * @unobase/core's public API (docs/get-started/backend.md, "Versions"): what a builder's backend uses, the names a
 * version promises. The features' and the adapters' plumbing (router, cookies, SSE, tokens, migrations…) is
 * @unobase/core/internal: the framework's own packages, released together, no promise between versions.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';

const REPO = resolve(import.meta.dirname, '../../../..');

test("@unobase/core: the builder's names only", async () => {
  assert.deepEqual(Object.keys(await import('../src/index.ts')).sort(), ['ApiError', 'ConfigError', 'createUnobase']);
});

test('each HTTP adapter exposes a single integration API', () => {
  const adapters = {
    hono: ['mountUnobase', 'roleGuard', 'unobaseErrorHandler', 'unobaseNotFoundHandler'],
    express: ['mountUnobase', 'roleGuard', 'unobaseErrorHandler', 'unobaseNotFoundHandler'],
    fastify: ['roleGuard', 'unobaseErrorHandler', 'unobaseNotFoundHandler', 'unobasePlugin'],
    nestjs: ['CurrentUser', 'Roles', 'UNOBASE', 'UnobaseDb', 'UnobaseModule'],
  };
  for (const [name, expected] of Object.entries(adapters)) {
    const entry = resolve(REPO, 'framework/packages', name, 'src/index.ts');
    assert.deepEqual([...exportedNames(entry)].sort(), expected, name);
  }
});

test('@unobase/core/internal: everything the public entry has, and the plumbing', async () => {
  const internal = await import('../src/internal.ts');
  for (const name of Object.keys(await import('../src/index.ts'))) assert.ok(name in internal, name);
  for (const name of ['Router', 'Context', 'setCookie', 'streamSSE', 'readToken', 'verifyDatabase', 'loadConfig']) {
    assert.ok(name in internal, name);
  }
  const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'));
  assert.equal(manifest.exports['./internal'], './src/internal.ts');
});

test("a builder's code never imports @unobase/core/internal: the examples and the builder backend CI starts", () => {
  const files = execFileSync('git', ['ls-files', '--', 'projects', 'tools/builder-backend.ts'], { cwd: REPO, encoding: 'utf8' })
    .split('\n')
    .filter((f) => /\.(ts|md)$/.test(f));
  const found = files.filter((f) => readFileSync(resolve(REPO, f), 'utf8').includes('@unobase/core/internal'));
  assert.deepEqual(found, []);
});

test("the release's smoke test imports public names only: a package installed from npm has nothing else", async () => {
  // .github/workflows/publish-packages.yml checks the staged packages before publishing them.
  const workflow = readFileSync(resolve(REPO, '.github/workflows/publish-packages.yml'), 'utf8');
  const imports = [...workflow.matchAll(/import \{([^}]*)\} from '(@unobase\/[a-z-]+)'/g)];
  assert.ok(imports.length > 0, 'the smoke test imports named exports');
  const missing: string[] = [];
  for (const [, names, from] of imports) {
    const exported = exportedNames(resolve(REPO, 'framework/packages', from!.slice('@unobase/'.length), 'src/index.ts'));
    for (const name of names!.split(',').map((n) => n.trim()).filter(Boolean)) {
      if (!exported.has(name)) missing.push(`${name} from ${from}`);
    }
  }
  assert.deepEqual(missing, []);
});

/** The names a package's entry exports, read with TypeScript's parser (the client's sources aren't run by Node). */
function exportedNames(file: string): Set<string> {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) names.add(element.name.text);
    } else if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(statement)) {
        for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
      } else if ('name' in statement && statement.name && ts.isIdentifier(statement.name as ts.Node)) {
        names.add((statement.name as ts.Identifier).text);
      }
    }
  }
  return names;
}
