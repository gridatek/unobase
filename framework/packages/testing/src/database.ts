/**
 * Shared setup for the integration tests: a real PostgreSQL (Testcontainers), migrated by the real Flyway image with
 * the same settings as the Compose migrate services: the framework's SQL (@unobase/core's sql/), then the demo
 * project's db/ folder. Needs Docker.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgres from 'postgres';
import { Network, type StartedNetwork } from 'testcontainers';

import type { Sql } from '@unobase/core';
import { FRAMEWORK_SQL, TYPE_OPTIONS } from '@unobase/core/internal';

import { FLYWAY_IMAGE } from '../../cli/src/flyway.ts';
import { TEST_SETTINGS } from './settings.ts';

/** The framework's SQL: @unobase/core's sql/ folder. */
export { FRAMEWORK_SQL };
export const DEMO_DB = resolve(import.meta.dirname, '../../../../projects/demo/unobase/db');
export const APP_USER = 'demo_app';
export const APP_PASSWORD = 'demo_app_test';
export const ENVIRONMENT = 'local';

export interface Database {
  network: StartedNetwork;
  container: StartedPostgreSqlContainer;
  /** Superuser (the owner account of the tests). */
  owner: Sql;
  /** The application account. */
  app: Sql;
  /** Runs the migrate step: `flyway migrate` for the framework's SQL, then for `db`, with more of Flyway's settings (`FLYWAY_…`) if given; rejects with Flyway's output. */
  migrate(db?: string, settings?: Record<string, string>): Promise<string>;
  /** A pool for any account. */
  pool(user: string, password: string, max?: number, database?: string): Sql;
  /** Environment variables for `start()` / `loadConfig()`, pointing at this database. */
  env(): Record<string, string>;
  /** A copy of the project's db/ folder, removed by `stop()`. */
  copyDb(): string;
  stop(): Promise<void>;
}

/** The demo's database, or that of the project whose `db/` folder is given. */
export async function startDatabase(projectDb = DEMO_DB): Promise<Database> {
  const network = await new Network().start();
  const container = await new PostgreSqlContainer('postgres:19')
    .withNetwork(network)
    .withNetworkAliases('postgres')
    .start();
  const temp: string[] = [];

  const pool = (user: string, password: string, max = 2, database = container.getDatabase()): Sql =>
    postgres({
      host: container.getHost(),
      port: container.getPort(),
      database,
      username: user,
      password,
      max,
      onnotice: () => {},
      // The backend's values (dates as text, bigint and numeric as numbers): the tests see what it sees.
      ...TYPE_OPTIONS,
    });

  /** One Flyway run, as a Compose migrate service: the framework's run, or the project's. */
  const flyway = async (db: string, step: 'framework' | 'project', settings: Record<string, string>): Promise<string> => {
    const project = ['migrations', 'functions', 'seeds/shared', `seeds/${ENVIRONMENT}`].map(
      (f) => `/db/${f}`,
    );
    const folders =
      step === 'framework'
        ? ['/framework/callbacks', '/framework/migrations', '/framework/functions']
        : ['/framework/callbacks', ...project];
    const schema = step === 'framework' ? 'ub' : 'public';
    const env: Record<string, string> = {
      FLYWAY_URL: `jdbc:postgresql://postgres:5432/${container.getDatabase()}`,
      FLYWAY_USER: container.getUsername(),
      FLYWAY_PASSWORD: container.getPassword(),
      FLYWAY_LOCATIONS: folders.map((folder) => `filesystem:${folder}`).join(','),
      FLYWAY_DEFAULT_SCHEMA: schema,
      FLYWAY_SCHEMAS: schema,
      FLYWAY_CREATE_SCHEMAS: 'true',
      FLYWAY_IGNORE_MIGRATION_PATTERNS: '*:future,repeatable:missing',
      FLYWAY_PLACEHOLDER_PREFIX: '${ub:',
      FLYWAY_PLACEHOLDERS_APP_USER: APP_USER,
      FLYWAY_PLACEHOLDERS_APP_PASSWORD: APP_PASSWORD,
      REDGATE_DISABLE_TELEMETRY: 'true',
      FLYWAY_INIT_SQL: "SET TimeZone = 'UTC'",
      ...(step === 'project' ? { FLYWAY_BASELINE_ON_MIGRATE: 'true', FLYWAY_BASELINE_VERSION: '0' } : {}),
      ...settings,
    };
    const args = ['run', '--rm', '--network', network.getName()];
    args.push('--mount', `type=bind,src=${FRAMEWORK_SQL},dst=/framework,readonly`);
    args.push('--mount', `type=bind,src=${db},dst=/db,readonly`);
    for (const [name, value] of Object.entries(env)) {
      args.push('-e', `${name}=${value}`);
    }
    args.push(FLYWAY_IMAGE, 'migrate');
    try {
      const { stdout, stderr } = await promisify(execFile)('docker', args, { maxBuffer: 10 * 1024 * 1024 });
      return stdout + stderr;
    } catch (e) {
      const { stdout = '', stderr = '' } = e as { stdout?: string; stderr?: string };
      throw new Error(`flyway migrate failed (${step}):\n${stdout}${stderr}`);
    }
  };

  const migrate = async (db = projectDb, settings: Record<string, string> = {}): Promise<string> =>
    (await flyway(db, 'framework', settings)) + (await flyway(db, 'project', settings));

  await migrate();
  const owner = pool(container.getUsername(), container.getPassword());
  const app = pool(APP_USER, APP_PASSWORD);

  return {
    network,
    container,
    owner,
    app,
    migrate,
    pool,
    env: () => ({
      ...TEST_SETTINGS,
      port: '0',
      'db.host': container.getHost(),
      'db.port': String(container.getPort()),
      'db.name': container.getDatabase(),
      'db.app-user': APP_USER,
      'db.app-password': APP_PASSWORD,
      'db.location': projectDb,
      url: 'http://localhost:10100',
      'main-frontend': 'web',
      'frontends.web.url': 'http://localhost:10100',
      'auth.secret': 'unobase-integration-tests-secret-0123456789',
    }),
    copyDb: () => {
      const dir = mkdtempSync(join(tmpdir(), 'unobase-db-'));
      temp.push(dir);
      cpSync(projectDb, dir, { recursive: true });
      return dir;
    },
    stop: async () => {
      await app.end();
      await owner.end();
      await container.stop();
      await network.stop();
      for (const dir of temp) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
