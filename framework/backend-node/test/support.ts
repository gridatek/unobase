/**
 * Shared setup for the integration tests: a real PostgreSQL (Testcontainers), migrated by the real Flyway image with
 * the same settings as the Compose migrate service, using the demo project's db/ folder. Needs Docker.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgres from 'postgres';
import { Network, type StartedNetwork } from 'testcontainers';

import type { Sql } from '../src/db.ts';

export const FLYWAY_IMAGE = 'flyway/flyway:13.13.0-alpine';
export const DEMO_DB = resolve(import.meta.dirname, '../../../projects/demo/db');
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
  /** Runs `flyway migrate`; rejects with Flyway's output. */
  migrate(db?: string): Promise<string>;
  /** A pool for any account. */
  pool(user: string, password: string, max?: number, database?: string): Sql;
  /** Environment variables for `start()` / `loadConfig()`, pointing at this database. */
  env(): Record<string, string>;
  /** A copy of the demo's db/ folder, removed by `stop()`. */
  copyDb(): string;
  stop(): Promise<void>;
}

export async function startDatabase(): Promise<Database> {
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
    });

  const migrate = async (db = DEMO_DB): Promise<string> => {
    const locations = ['callbacks', 'migrations', 'functions', 'policies', 'seeds/shared', `seeds/${ENVIRONMENT}`]
      .map((folder) => `filesystem:/db/${folder}`)
      .join(',');
    const env = {
      FLYWAY_URL: `jdbc:postgresql://postgres:5432/${container.getDatabase()}`,
      FLYWAY_USER: container.getUsername(),
      FLYWAY_PASSWORD: container.getPassword(),
      FLYWAY_LOCATIONS: locations,
      FLYWAY_DEFAULT_SCHEMA: 'private',
      FLYWAY_SCHEMAS: 'private',
      FLYWAY_CREATE_SCHEMAS: 'true',
      FLYWAY_PLACEHOLDERS_APP_USER: APP_USER,
      FLYWAY_PLACEHOLDERS_APP_PASSWORD: APP_PASSWORD,
      REDGATE_DISABLE_TELEMETRY: 'true',
    };
    const args = ['run', '--rm', '--network', network.getName(), '--mount', `type=bind,src=${db},dst=/db,readonly`];
    for (const [name, value] of Object.entries(env)) {
      args.push('-e', `${name}=${value}`);
    }
    args.push(FLYWAY_IMAGE, 'migrate');
    try {
      const { stdout, stderr } = await promisify(execFile)('docker', args, { maxBuffer: 10 * 1024 * 1024 });
      return stdout + stderr;
    } catch (e) {
      const { stdout = '', stderr = '' } = e as { stdout?: string; stderr?: string };
      throw new Error(`flyway migrate failed:\n${stdout}${stderr}`);
    }
  };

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
      UB_BACKEND_PORT: '0',
      UB_DB_HOST: container.getHost(),
      UB_DB_PORT: String(container.getPort()),
      UB_DB_NAME: container.getDatabase(),
      UB_DB_APP_USER: APP_USER,
      UB_DB_APP_PASSWORD: APP_PASSWORD,
      UB_DB_LOCATION: DEMO_DB,
      UB_APP_URL: 'http://localhost:10100',
    }),
    copyDb: () => {
      const dir = mkdtempSync(join(tmpdir(), 'unobase-db-'));
      temp.push(dir);
      cpSync(DEMO_DB, dir, { recursive: true });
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
