import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

describe('desktop release contracts', () => {
  it('keeps production Electron capabilities locked down at package time', () => {
    const builder = read('electron-builder.yml');
    expect(builder).toContain('runAsNode: false');
    expect(builder).toContain('enableNodeOptionsEnvironmentVariable: false');
    expect(builder).toContain('enableNodeCliInspectArguments: false');
    expect(builder).toContain('enableEmbeddedAsarIntegrityValidation: true');
    expect(builder).toContain('onlyLoadAppFromAsar: true');
    expect(builder).toContain('asar: true');
  });

  it('does not force a native C++ rebuild on every normal start', () => {
    const packageJson = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
      engines: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(packageJson.scripts.start).not.toMatch(/rebuild/i);
    expect(packageJson.scripts.dev).not.toMatch(/rebuild/i);
    expect(packageJson.engines.node).toBeTruthy();
    expect(packageJson.devDependencies.electron).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('binds Vite for both localhost address families during development', () => {
    expect(read('vite.config.mjs')).toMatch(/host:\s*true/);
  });
});
