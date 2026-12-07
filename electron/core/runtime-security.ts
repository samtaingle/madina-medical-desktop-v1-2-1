import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function validatedDevelopmentUrl(rawValue: string | undefined, isPackaged: boolean): string | null {
  if (isPackaged || !rawValue) return null;
  try {
    const parsed = new URL(rawValue);
    const localHost = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    if (parsed.protocol !== 'http:' || !localHost || parsed.username || parsed.password) return null;
    parsed.pathname = '/';
    parsed.search = '';
    parsed.hash = '';
    return parsed.href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

export function productionRendererUrl(appPath: string): string {
  return pathToFileURL(path.join(appPath, 'dist', 'index.html')).href;
}

export function isTrustedRendererUrl(
  candidate: string | undefined,
  appPath: string,
  developmentUrl: string | null,
): boolean {
  if (!candidate) return false;
  try {
    const parsed = new URL(candidate);
    if (developmentUrl) {
      const expected = new URL(developmentUrl);
      return parsed.origin === expected.origin && parsed.pathname === '/';
    }
    const expected = new URL(productionRendererUrl(appPath));
    return parsed.protocol === 'file:' && parsed.pathname === expected.pathname;
  } catch {
    return false;
  }
}

export function isAllowedPrintWindowUrl(candidate: string | undefined): boolean {
  if (!candidate) return false;
  return candidate.startsWith('data:text/html;charset=utf-8,');
}
