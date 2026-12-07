import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZipArchive } from 'archiver';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const version = packageJson.version;
const releaseDirectory = path.join(projectRoot, 'release');
const folderName = `Madina-Medical-Final-Handoff-${version}`;
const outputPath = path.join(releaseDirectory, `${folderName}.zip`);
const checksumPath = `${outputPath}.sha256`;
const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-handoff-'));
const stagingDirectory = path.join(stagingRoot, folderName);

const releaseFiles = [
  `Madina-Medical-Setup-${version}.exe`,
  `Madina-Medical-Setup-${version}.exe.blockmap`,
  `Madina-Medical-Source-Review-${version}.zip`,
  `SHA256SUMS-${version}.txt`,
];
const documents = [
  ['docs/INSTALL-AND-TEST.md', 'START-HERE.md'],
  ['docs/CUSTOMER-REVIEW-REMEDIATION.md', 'docs/CUSTOMER-REVIEW-REMEDIATION.md'],
  ['docs/GST-AND-ADMIN-CONTROLS.md', 'docs/GST-AND-ADMIN-CONTROLS.md'],
  ['docs/ORIGINAL-PLAN-COVERAGE.md', 'docs/ORIGINAL-PLAN-COVERAGE.md'],
];

function sha256(filePath) {
  const hash = createHash('sha256');
  const descriptor = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead;
    do {
      bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (bytesRead > 0) hash.update(buffer.subarray(0, bytesRead));
    } while (bytesRead > 0);
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

function verifyReleaseChecksums() {
  const manifestPath = path.join(releaseDirectory, `SHA256SUMS-${version}.txt`);
  if (!fs.existsSync(manifestPath)) throw new Error(`Missing checksum manifest: ${manifestPath}`);
  const manifest = new Map(fs.readFileSync(manifestPath, 'utf8').trim().split('\n').map((line) => {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match) throw new Error(`Invalid checksum manifest line: ${line}`);
    return [match[2], match[1]];
  }));
  for (const name of releaseFiles.slice(0, 3)) {
    const filePath = path.join(releaseDirectory, name);
    if (!fs.existsSync(filePath)) throw new Error(`Missing release file: ${name}`);
    if (manifest.get(name) !== sha256(filePath)) throw new Error(`Checksum verification failed: ${name}`);
  }
}

try {
  verifyReleaseChecksums();
  fs.mkdirSync(stagingDirectory, { recursive: true });
  for (const name of releaseFiles) {
    fs.copyFileSync(path.join(releaseDirectory, name), path.join(stagingDirectory, name));
  }
  for (const [sourceName, targetName] of documents) {
    const targetPath = path.join(stagingDirectory, targetName);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.copyFileSync(path.join(projectRoot, sourceName), targetPath);
  }
  if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath, { mode: 0o600 });
    const archive = new ZipArchive({ zlib: { level: 6 } });
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('warning', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(stagingDirectory, folderName);
    void archive.finalize();
  });
  const archiveHash = sha256(outputPath);
  fs.writeFileSync(checksumPath, `${archiveHash}  ${path.basename(outputPath)}\n`, { encoding: 'utf8', mode: 0o600 });
  const sizeMiB = (fs.statSync(outputPath).size / 1024 / 1024).toFixed(2);
  process.stdout.write(`Created ${outputPath} (${sizeMiB} MiB)\nCreated ${checksumPath}\n`);
} finally {
  fs.rmSync(stagingRoot, { recursive: true, force: true });
}
