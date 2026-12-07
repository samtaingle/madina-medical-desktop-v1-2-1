import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZipArchive } from 'archiver';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const releaseDirectory = path.join(projectRoot, 'release');
const folderName = `Madina-Medical-Source-Review-${packageJson.version}`;
const outputPath = path.join(releaseDirectory, `${folderName}.zip`);
const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-source-package-'));
const stagingProject = path.join(stagingRoot, folderName);

const includedPaths = [
  'assets',
  'docs',
  'electron',
  'scripts',
  'src',
  'tests',
  '.gitignore',
  'README.md',
  'THIRD_PARTY_NOTICES.md',
  'electron-builder.yml',
  'index.html',
  'package-lock.json',
  'package.json',
  'tsconfig.electron.json',
  'tsconfig.json',
  'vite.config.mjs',
  'vitest.config.mts',
];

function safeSourceFilter(source) {
  const name = path.basename(source);
  return name !== '.DS_Store'
    && !name.endsWith('.log')
    && !name.endsWith('.sqlite3')
    && !name.endsWith('.db')
    && !name.startsWith('.env');
}

function removeEmptyDirectories(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) removeEmptyDirectories(path.join(directory, entry.name));
  }
  if (directory !== stagingProject && fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
}

try {
  fs.mkdirSync(stagingProject, { recursive: true });
  for (const relativePath of includedPaths) {
    const source = path.join(projectRoot, relativePath);
    if (!fs.existsSync(source)) continue;
    fs.cpSync(source, path.join(stagingProject, relativePath), {
      recursive: true,
      filter: safeSourceFilter,
    });
  }
  removeEmptyDirectories(stagingProject);
  fs.mkdirSync(releaseDirectory, { recursive: true });
  if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath, { mode: 0o600 });
    const archive = new ZipArchive({ zlib: { level: 9 } });
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('warning', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(stagingProject, folderName);
    void archive.finalize();
  });
  const sizeMiB = (fs.statSync(outputPath).size / 1024 / 1024).toFixed(2);
  process.stdout.write(`Created ${outputPath} (${sizeMiB} MiB)\n`);
} finally {
  fs.rmSync(stagingRoot, { recursive: true, force: true });
}
