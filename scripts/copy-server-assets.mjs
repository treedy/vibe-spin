import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const serverDir = join(rootDir, 'server');
const outDir = join(rootDir, 'dist', 'server');
const migrationsSrc = join(serverDir, 'db', 'migrations');
const migrationsDst = join(outDir, 'db', 'migrations');

async function copyServerAssets() {
  await mkdir(migrationsDst, { recursive: true });
  await copyFile(join(serverDir, 'package.json'), join(outDir, 'package.json'));

  const entries = await readdir(migrationsSrc, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.sql')) {
      await copyFile(
        join(migrationsSrc, entry.name),
        join(migrationsDst, entry.name)
      );
    }
  }
}

copyServerAssets().catch((err) => {
  console.error('[build:server] Failed to copy server assets:', err);
  process.exit(1);
});
