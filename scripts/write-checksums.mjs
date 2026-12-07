import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const releaseDirectory = path.join(projectRoot, 'release');
const manifestPath = path.join(releaseDirectory, `SHA256SUMS-${packageJson.version}.txt`);

const files = [
  `Madina-Medical-Setup-${packageJson.version}.exe`,
  `Madina-Medical-Setup-${packageJson.version}.exe.blockmap`,
  `Madina-Medical-Source-Review-${packageJson.version}.zip`,
];
for (const name of files) {
  if (!fs.existsSync(path.join(releaseDirectory, name))) {
    throw new Error(`Required release artifact is missing: ${name}`);
  }
}

const lines = files.map((name) => {
  const hash = createHash('sha256').update(fs.readFileSync(path.join(releaseDirectory, name))).digest('hex');
  return `${hash}  ${name}`;
});
fs.writeFileSync(manifestPath, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
process.stdout.write(`Created ${manifestPath}\n`);
