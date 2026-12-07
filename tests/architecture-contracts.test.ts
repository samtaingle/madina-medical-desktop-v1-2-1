import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hashForPage, hashForReturnsMode, PAGE_IDS, pageFromHash, returnsModeFromHash } from '../src/routing';

const projectRoot = process.cwd();

function source(relativePath: string): string {
  return readFileSync(path.join(projectRoot, relativePath), 'utf8');
}

function matches(input: string, expression: RegExp): string[] {
  return [...input.matchAll(expression)].map((match) => match[1]);
}

describe('renderer routing and integration contracts', () => {
  it('normalizes valid, legacy and invalid hashes without leaving a blank route', () => {
    for (const page of PAGE_IDS) {
      expect(pageFromHash(hashForPage(page))).toBe(page);
      expect(pageFromHash(`#${page}`)).toBe(page);
    }
    expect(pageFromHash('')).toBe('dashboard');
    expect(pageFromHash('#/does-not-exist')).toBe('dashboard');
    expect(pageFromHash('#/%E0%A4%A')).toBe('dashboard');
    expect(pageFromHash(hashForReturnsMode('adjustments'))).toBe('returns');
    expect(returnsModeFromHash('#/returns/adjustments')).toBe('adjustments');
    expect(returnsModeFromHash('#/returns/purchase-returns')).toBe('purchaseReturns');
  });

  it('keeps every sidebar route connected to a rendered page', () => {
    const app = source('src/App.tsx');
    const sidebarIds = matches(app, /\{ id: '([^']+)' as const, label:/g).sort();
    const renderedIds = [
      ...matches(app, /page === '([^']+)' &&/g),
      ...matches(app, /if \(page === '([^']+)'\) pageContent/g),
      ...matches(app, /hidden=\{page !== '([^']+)'\}/g),
    ].sort();
    expect(sidebarIds).toEqual([...PAGE_IDS].sort());
    expect([...new Set(renderedIds)]).toEqual([...PAGE_IDS].sort());
  });

  it('keeps preload IPC channels and main-process handlers in exact parity', () => {
    const preloadChannels = matches(source('electron/preload.ts'), /invoke\(\s*['"]([^'"]+)['"]/g).sort();
    const registeredChannels = matches(source('electron/ipc/register-handlers.ts'), /register\s*\(\s*['"]([^'"]+)['"]/g).sort();
    expect(preloadChannels).toEqual(registeredChannels);
  });

  it('keeps the typed renderer bridge in parity with the exposed preload API', () => {
    const preload = source('electron/preload.ts');
    const preloadObject = preload.slice(preload.indexOf('const madinaApi = {'), preload.indexOf('contextBridge.exposeInMainWorld'));
    const exposedMethods = matches(preloadObject, /^\s{2}([A-Za-z][A-Za-z0-9]*):/gm).sort();

    const types = source('src/types.ts');
    const bridgeType = types.slice(types.indexOf('export type MadinaBridge = {'), types.indexOf('\ndeclare global'));
    const declaredMethods = matches(bridgeType, /^\s{2}([A-Za-z][A-Za-z0-9]*)\(/gm).sort();
    expect(exposedMethods).toEqual(declaredMethods);
  });

  it('has one active TypeScript renderer entry and no orphan JSX application', () => {
    expect(source('index.html')).toContain('/src/main.tsx');
    const srcFiles = readdirSync(path.join(projectRoot, 'src'), { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.jsx'));
    expect(srcFiles).toEqual([]);
    expect(existsSync(path.join(projectRoot, 'test-renderer-add.js'))).toBe(false);
    expect(existsSync(path.join(projectRoot, 'scripts/update_store_info.js'))).toBe(false);
    expect(source('electron/preload.ts')).not.toContain('window.api');
  });
});
