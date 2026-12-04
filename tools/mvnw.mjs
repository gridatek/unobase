// Runs the Maven wrapper on any OS (mvnw.cmd on Windows, ./mvnw elsewhere), from the workspace root.
// Used by Nx targets: node tools/mvnw.mjs <maven arguments>
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
// Full path on Windows: cmd.exe may be set not to look in the current folder (NoDefaultCurrentDirectoryInExePath).
const command = windows ? `"${join(root, 'mvnw.cmd')}"` : './mvnw';
const result = spawnSync(command, process.argv.slice(2), { cwd: root, stdio: 'inherit', shell: windows });
process.exit(result.status ?? 1);
