import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { init } from '../src/init.ts';
import { findProject } from '../src/project.ts';
import {
  checkBlock,
  freeBlock,
  parseBlock,
  type PortsInUse,
  portsInUse,
  projectPorts,
  repositoryPorts,
} from '../src/ports.ts';

const FREE: PortsInUse = () => [];
/** 10200-10207 busy, as if another project ran there. */
const BUSY_10200: PortsInUse = (ports) => ports.filter((p) => p >= 10200 && p <= 10207);

test('a block: a multiple of 100, from 10100 to 65400', () => {
  assert.equal(parseBlock('10700'), 10700);
  for (const bad of ['10750', '10000', '65500', 'x', '10700.0', '']) {
    assert.throws(() => parseBlock(bad), /can't start a port block/, bad);
  }
});

test("the first free block: none of its ports another project's, none in use", () => {
  const taken = new Map([[10102, 'projects/demo']]);
  assert.equal(freeBlock(taken, FREE), 10200);
  assert.equal(freeBlock(taken, BUSY_10200), 10300, 'its ports in use: the next one');
  assert.equal(freeBlock(new Map(), FREE), 10100);
  assert.equal(freeBlock(taken, FREE, 10500), 10600, "after the repository's highest");
  assert.throws(
    () => checkBlock(10100, taken, FREE),
    /ports 10100-10199: projects\/demo has 10102\. Choose another block/,
  );
  assert.throws(() => checkBlock(10200, taken, BUSY_10200), /in use on this machine: 10200, 10201/);
  checkBlock(10900, taken, FREE);
});

test('ports in use: a port something listens on is found, on every address or only on this machine\'s', async () => {
  for (const address of [undefined, '127.0.0.1']) {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, address, done));
    const busy = (server.address() as { port: number }).port;
    try {
      assert.deepEqual(portsInUse([busy]), [busy], address);
    } finally {
      server.close();
    }
  }
});

test("a project's ports: its apps', the services'", () => {
  assert.deepEqual(
    projectPorts({
      'apps.web.url': 'http://localhost:10300',
      'apps.dashboard.url': 'http://localhost:10308',
      // Not run on this machine.
      'apps.kiosk.url': 'https://kiosk.shop.com',
      'apps.api.url': 'http://localhost:10300',
      'apps.api.port': '10301',
      'db.port': '10302',
      'storage.s3.endpoint': 'http://localhost:10303',
      'services.s3-console': '10304',
      'services.mailpit': '10305',
      'services.mailpit-smtp': '10306',
      'email.smtp.port': '587',
      'services.keycloak': '10307',
      'db.name': 'shop',
    }).sort(),
    [10300, 10301, 10302, 10303, 10304, 10305, 10306, 10307, 10308],
  );
});

/** A repository like Unobase's (framework/packages/core marks it), for init in its projects/<name>. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'ub-ports-'));
  mkdirSync(join(root, 'framework', 'packages', 'core'), { recursive: true });
  writeFileSync(join(root, 'framework', 'packages', 'core', 'package.json'), '{}\n');
  // Its Unobase folder made first, init run in it.
  const project = (name: string, options: Parameters<typeof init>[1]) => {
    mkdirSync(join(root, 'projects', name, 'unobase'), { recursive: true });
    init(join(root, 'projects', name, 'unobase'), options);
  };
  return { root, project };
}

test('init: every port written in local, from the first free block, or --base-port', () => {
  const { root, project } = repository();
  try {
    const port = (name: string) => findProject(join(root, 'projects', name, 'unobase')).env['apps.web.port'];
    project('one', { inUse: BUSY_10200 });
    // Nothing else in the repository, 10100 free.
    assert.equal(port('one'), '10100');
    const local = findProject(join(root, 'projects', 'one', 'unobase')).env;
    assert.deepEqual(
      [local['apps.web.url'], local['db.port'], local['email.smtp.port'], local['storage.s3.endpoint']],
      ['http://localhost:10100', '10102', '10106', 'http://localhost:10103'],
    );
    assert.deepEqual(
      [
        local['services.s3-console'],
        local['services.mailpit'],
        local['services.mailpit-smtp'],
        local['services.keycloak'],
      ],
      ['10104', '10105', '10106', '10107'],
    );
    project('two', { inUse: BUSY_10200 });
    assert.equal(port('two'), '10300', '10200 in use');
    project('three', { basePort: '10900', inUse: FREE });
    assert.equal(port('three'), '10900');
    assert.throws(() => project('four', { basePort: '10300', inUse: FREE }), /projects\/two has 10300/);
    assert.equal(repositoryPorts(join(root, 'projects')).get(10905), 'projects/three');
    // A project of its own: the first block free on this machine.
    mkdirSync(join(root, 'elsewhere', 'unobase'), { recursive: true });
    const own = init(join(root, 'elsewhere', 'unobase'), { name: 'mine', inUse: (ports) => ports.filter((p) => p < 10200) });
    assert.equal(own.project.number, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ports changed by hand in unobase-local.yaml: used at once; two projects of the repository never share one', () => {
  const { root, project } = repository();
  try {
    const projects = join(root, 'projects');
    project('one', { inUse: FREE });
    project('two', { inUse: FREE });
    const file = join(projects, 'two', 'unobase', 'unobase-local.yaml');
    const setDbPort = (from: number, to: number) =>
      writeFileSync(file, readFileSync(file, 'utf8').replace(`  port: ${from}\n`, `  port: ${to}\n`));
    setDbPort(10202, 10502);
    assert.equal(findProject(join(projects, 'two', 'unobase')).env['db.port'], '10502');
    setDbPort(10502, 10102);
    assert.throws(
      () => findProject(join(projects, 'two', 'unobase')),
      /ports 10102: projects\/one has them too, so they clash\. Change them in .*unobase-local\.yaml\./,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
