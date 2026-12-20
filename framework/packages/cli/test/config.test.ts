import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  checkProjectFile,
  configSchema,
  environmentSchema,
  environmentSettings,
  readProjectFile,
  settingsTable,
} from '@unobase/core/settings';

import {
  addEnvironment,
  checkEnvironments,
  type Config,
  composeSettings,
  localSettings,
  parseProjectText,
} from '../src/config.ts';

const config = (text: string): Config => checkProjectFile(parseProjectText(text), 'unobase.yaml');

test("local: what the backend gets, from the files only; the services' ports", () => {
  const shop = config(`
project: shop
environments:
  local:
    storage:
      type: s3
      s3:
        endpoint: http://localhost:10303
    db:
      port: 10302
      app-password: \${SHOP_LOCAL_PASSWORD:from-default}
    email:
      smtp:
        port: 10306
    services:
      s3-console: 10304
      mailpit: 10305
      mailpit-smtp: 10306
      keycloak: 10307
`);
  const local = localSettings(shop, { UB_STORAGE_TYPE: 'local', UB_ENV: 'staging', OTHER: 'x' });
  assert.equal(local['db.port'], '10302');
  assert.equal(local['db.app-password'], 'from-default');
  assert.equal(local['storage.type'], 's3', 'as written: a variable of a setting is not read');
  assert.equal(local['UB_ENV'], undefined, 'not a setting');
  assert.equal(local['OTHER'], undefined);
  // No local block: nothing made up.
  const bare = config('project: shop\n');
  assert.deepEqual(localSettings(bare, {}), {});
  // Docker Compose: the services' settings as written, as compose.yaml's own variables (never a setting's name);
  // RustFS's S3 port is its endpoint's.
  const accounts = {
    'db.name': 'shop',
    'db.app-user': 'shop_app',
    'db.migration-user': 'shop_owner',
    'db.migration-password': 'x',
    'storage.s3.access-key': 'k',
    'storage.s3.secret-key': 's',
  };
  assert.deepEqual(composeSettings(shop, { ...local, ...accounts }), {
    UB_DB_NAME: 'shop',
    UB_DB_APP_USER: 'shop_app',
    UB_DB_APP_PASSWORD: 'from-default',
    UB_DB_MIGRATION_USER: 'shop_owner',
    UB_DB_MIGRATION_PASSWORD: 'x',
    UB_STORAGE_S3_ACCESS_KEY: 'k',
    UB_STORAGE_S3_SECRET_KEY: 's',
    UB_DB_PORT: '10302',
    UB_SERVICES_MAILPIT_SMTP: '10306',
    UB_SERVICES_S3_CONSOLE: '10304',
    UB_SERVICES_MAILPIT: '10305',
    UB_SERVICES_KEYCLOAK: '10307',
    UB_S3_PORT: '10303',
  });
  assert.throws(
    () => composeSettings(bare, localSettings(bare, {})),
    /unobase\.yaml or unobase-local\.yaml: db\.name, db\.app-user, db\.app-password, db\.migration-user, db\.migration-password, storage\.s3\.access-key, storage\.s3\.secret-key, db\.port, services\.s3-console, services\.mailpit, services\.mailpit-smtp, services\.keycloak, storage\.s3\.endpoint missing/,
  );
});

test('environments and seeds folders: each has the other', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-config-'));
  try {
    for (const folder of ['shared', 'local', 'staging']) mkdirSync(join(dir, 'seeds', folder), { recursive: true });
    const base = 'project: shop\n';
    assert.throws(
      () => checkEnvironments(config(base), dir),
      /seeds\/staging\/ has no environment: write the app's settings in unobase\.yaml, or add unobase-staging\.yaml/,
    );
    checkEnvironments(config(`${base}environments:\n  staging:`), dir);
    // The app's settings in unobase.yaml: every seeds folder's environment runs with them.
    checkEnvironments(config(`${base}frontend.url: https://shop.example.com\n`), dir);
    assert.throws(
      () => checkEnvironments(config(`${base}environments:\n  staging:\n  qa:`), dir),
      /environments\.qa in unobase\.yaml, but no db\/seeds\/qa\/ folder next to it/,
    );
    // Production: no seeds folder needed, and seeds there are refused (they never run in production).
    checkEnvironments(config(`${base}environments:\n  staging:\n  production:`), dir);
    mkdirSync(join(dir, 'seeds', 'production'));
    writeFileSync(join(dir, 'seeds', 'production', '.gitkeep'), '');
    checkEnvironments(config(`${base}environments:\n  staging:`), dir);
    writeFileSync(join(dir, 'seeds', 'production', 'R__4_010_plans.sql'), 'SELECT 1;');
    assert.throws(
      () => checkEnvironments(config(`${base}environments:\n  staging:`), dir),
      /db\/seeds\/production\/ has seeds \(R__4_010_plans\.sql\), but seeds never run in production: put the data production needs in a migration/,
    );
    rmSync(join(dir, 'seeds', 'production'), { recursive: true });
    // policies/ is no longer run: its files would silently leave tables without their policies, so they are refused.
    mkdirSync(join(dir, 'policies'));
    writeFileSync(join(dir, 'policies', '.gitkeep'), '');
    checkEnvironments(config(`${base}environments:\n  staging:`), dir);
    writeFileSync(join(dir, 'policies', 'R__2_010_projects.sql'), 'SELECT 1;');
    assert.throws(
      () => checkEnvironments(config(`${base}environments:\n  staging:`), dir),
      /db\/policies\/ has files \(R__2_010_projects\.sql\), but policies now go in migrations: move each into a migration \(unobase new migration <name>\), with ENABLE ROW LEVEL SECURITY, then remove the folder \(docs\/database\/database-structure\.md\)/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unobase.yaml changed by commands: a new environment, its comments kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-config-'));
  try {
    const file = join(dir, 'unobase.yaml');
    writeFileSync(file, '# The project.\nproject: shop\n\n# Its environments.\nenvironments:\n  local:\n');
    addEnvironment(dir, 'qa');
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^# The project\.\n/);
    assert.match(text, /# Its environments\.\nenvironments:\n/);
    const updated = config(text);
    assert.deepEqual(Object.keys(updated.environments), ['local', 'qa']);
    // backend: is a section (url, port, client-address-header, config-dir), not a value; types names the spec.
    assert.throws(() => config('project: shop\nbackend: api\n'), /backend: a section \(url, port, max-body-size-kb, client-address-header, config-dir\), not a value/);
    assert.equal(config('project: shop\ntypes: { spec: api/openapi.yaml }\n').types?.spec, 'api/openapi.yaml');
    // The environments in their own files: a new one too, with the environment files' schema.
    writeFileSync(
      file,
      '# yaml-language-server: $schema=../node_modules/@unobase/cli/config.schema.json\nproject: shop\n',
    );
    assert.equal(addEnvironment(dir, 'staging'), join(dir, 'unobase-staging.yaml'));
    assert.match(
      readFileSync(join(dir, 'unobase-staging.yaml'), 'utf8'),
      /^# yaml-language-server: \$schema=\.\.\/node_modules\/@unobase\/cli\/environment\.schema\.json\n# The staging environment /,
    );
    assert.deepEqual(readProjectFile(file).sources, { staging: 'unobase-staging.yaml' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the schemas and docs/get-started/configuration.md's table: the catalog's, up to date (node tools/config-reference.ts)", () => {
  const schema = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, '..', name), 'utf8'));
  assert.deepEqual(schema('config.schema.json'), configSchema());
  assert.deepEqual(schema('environment.schema.json'), environmentSchema());
  const docs = readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'docs', 'get-started', 'configuration.md'), 'utf8');
  assert.ok(
    docs.includes(`<!-- settings-table:start -->
${settingsTable()}<!-- settings-table:end -->`),
  );
});

test("the examples' unobase.yaml: every environment checked, its secrets as variables", () => {
  const projects = join(import.meta.dirname, '..', '..', '..', '..', 'projects');
  const examples = readdirSync(projects).filter((name) => existsSync(join(projects, name, 'unobase', 'unobase.yaml')));
  assert.ok(examples.includes('demo'));
  for (const name of examples) {
    const project = readProjectFile(join(projects, name, 'unobase', 'unobase.yaml'));
    for (const environment of Object.keys(project.environments)) {
      // The deployment's variables: any value checks the rest.
      const env = new Proxy({} as NodeJS.ProcessEnv, { get: (_, key) => (typeof key === 'string' ? 'x' : undefined) });
      const settings = environmentSettings(project, environment, env);
      assert.ok(settings['db.name'], `${name} ${environment}`);
    }
  }
});
