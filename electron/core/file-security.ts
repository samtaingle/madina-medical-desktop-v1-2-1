import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type AclInspectionReport = {
  supported: boolean;
  path: string;
  exists: boolean;
  inheritanceDisabled: boolean;
  currentUserAccount: string;
  currentUserSid: string;
  currentUserHasFullControl: boolean;
  systemHasFullControl: boolean;
  administratorsHaveFullControl: boolean;
  unexpectedPrincipals: string[];
  rawIdentities: Array<{ identity: string; rights: string; inherited: boolean }>;
  error?: string;
};

export function restrictDirectoryPermissions(directoryPath: string): void {
  fs.mkdirSync(directoryPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(directoryPath, 0o700);
  } catch {
    // Ignore permission normalization failure if the underlying Windows ACL/filesystem rejects POSIX chmod.
  }
}

export function restrictFilePermissions(filePath: string): void {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore permission normalization failure if the underlying Windows ACL/filesystem rejects POSIX chmod.
  }
}

export function isCloudSyncedPath(targetPath: string): boolean {
  const normalized = path.resolve(targetPath);
  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  return segments.some((segment) => (
    /^onedrive(\b|\s*-)/i.test(segment)
    || /^(dropbox|google drive|googledrive|icloud ?drive|icloud)$/i.test(segment)
  ));
}

export function isPathInsideDirectory(candidatePath: string, directoryPath: string): boolean {
  const resolvedCandidate = path.resolve(candidatePath);
  const resolvedDirectory = path.resolve(directoryPath);
  const relative = path.relative(
    process.platform === 'win32' ? resolvedDirectory.toLowerCase() : resolvedDirectory,
    process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate,
  );
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function getWindowsCurrentUserIdentity(): { account: string; sid: string } {
  const script = `
    $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    [PSCustomObject]@{ account = $id.Name; sid = $id.User.Value } | ConvertTo-Json -Compress
  `;
  const stdout = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 5_000,
  }).trim();
  return JSON.parse(stdout) as { account: string; sid: string };
}

export function inspectDirectoryAcl(directoryPath: string): AclInspectionReport {
  const resolved = path.resolve(directoryPath);
  const exists = fs.existsSync(resolved);
  if (process.platform !== 'win32') {
    return {
      supported: false,
      path: resolved,
      exists,
      inheritanceDisabled: false,
      currentUserAccount: '',
      currentUserSid: '',
      currentUserHasFullControl: true,
      systemHasFullControl: true,
      administratorsHaveFullControl: true,
      unexpectedPrincipals: [],
      rawIdentities: [],
    };
  }

  let currentUser = { account: '', sid: '' };
  try {
    currentUser = getWindowsCurrentUserIdentity();
  } catch (error) {
    return {
      supported: true,
      path: resolved,
      exists,
      inheritanceDisabled: false,
      currentUserAccount: '',
      currentUserSid: '',
      currentUserHasFullControl: false,
      systemHasFullControl: false,
      administratorsHaveFullControl: false,
      unexpectedPrincipals: [],
      rawIdentities: [],
      error: error instanceof Error ? error.message : 'Unable to determine current Windows user.',
    };
  }

  if (!exists) {
    return {
      supported: true,
      path: resolved,
      exists: false,
      inheritanceDisabled: false,
      currentUserAccount: currentUser.account,
      currentUserSid: currentUser.sid,
      currentUserHasFullControl: false,
      systemHasFullControl: false,
      administratorsHaveFullControl: false,
      unexpectedPrincipals: [],
      rawIdentities: [],
    };
  }

  try {
    const script = `
      $acl = Get-Acl -LiteralPath ${JSON.stringify(resolved)}
      $rules = @($acl.Access | ForEach-Object {
        $sid = ''
        try { $sid = $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch {}
        [PSCustomObject]@{
          identity = $_.IdentityReference.Value
          sid = $sid
          rights = $_.FileSystemRights.ToString()
          type = $_.AccessControlType.ToString()
          inherited = [bool]$_.IsInherited
        }
      })
      [PSCustomObject]@{
        inheritanceDisabled = [bool]$acl.AreAccessRulesProtected
        rules = $rules
      } | ConvertTo-Json -Depth 4 -Compress
    `;
    const stdout = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 5_000,
    }).trim();
    const parsed = JSON.parse(stdout) as {
      inheritanceDisabled: boolean;
      rules: Array<{ identity: string; sid: string; rights: string; type: string; inherited: boolean }>;
    };
    const allowRules = parsed.rules.filter((rule) => rule.type === 'Allow');
    const hasFull = (sidTarget: string, fallbackIdentity?: string) => allowRules.some((rule) => (
      (rule.sid === sidTarget || (fallbackIdentity && rule.identity.toLowerCase() === fallbackIdentity.toLowerCase()))
      && /\bFullControl\b/i.test(rule.rights)
    ));
    const allowedSids = new Set([currentUser.sid, 'S-1-5-18', 'S-1-5-32-544']);
    const unexpectedPrincipals = [...new Set(
      allowRules
        .filter((rule) => !allowedSids.has(rule.sid))
        .map((rule) => rule.identity),
    )];

    return {
      supported: true,
      path: resolved,
      exists: true,
      inheritanceDisabled: parsed.inheritanceDisabled,
      currentUserAccount: currentUser.account,
      currentUserSid: currentUser.sid,
      currentUserHasFullControl: hasFull(currentUser.sid, currentUser.account),
      systemHasFullControl: hasFull('S-1-5-18', 'NT AUTHORITY\\SYSTEM'),
      administratorsHaveFullControl: hasFull('S-1-5-32-544', 'BUILTIN\\Administrators'),
      unexpectedPrincipals,
      rawIdentities: parsed.rules.map((rule) => ({
        identity: rule.identity,
        rights: rule.rights,
        inherited: rule.inherited,
      })),
    };
  } catch (error) {
    return {
      supported: true,
      path: resolved,
      exists: true,
      inheritanceDisabled: false,
      currentUserAccount: currentUser.account,
      currentUserSid: currentUser.sid,
      currentUserHasFullControl: false,
      systemHasFullControl: false,
      administratorsHaveFullControl: false,
      unexpectedPrincipals: [],
      rawIdentities: [],
      error: error instanceof Error ? error.message : 'Unable to inspect Windows directory ACL.',
    };
  }
}

export function hardenWindowsDirectoryAcl(directoryPath: string): AclInspectionReport {
  const resolved = path.resolve(directoryPath);
  if (process.platform !== 'win32') {
    restrictDirectoryPermissions(resolved);
    return inspectDirectoryAcl(resolved);
  }

  restrictDirectoryPermissions(resolved);
  const { sid: currentUserSid } = getWindowsCurrentUserIdentity();
  if (!/^S-1-[0-9-]+$/.test(currentUserSid)) {
    throw new Error('Could not resolve a valid Windows SID for the current user.');
  }

  try {
    // Strip inherited ACEs only after explicitly granting current user, SYSTEM, and Administrators FullControl.
    execFileSync('icacls.exe', [
      resolved,
      '/inheritance:r',
      '/grant:r', `*${currentUserSid}:(OI)(CI)F`,
      '/grant:r', '*S-1-5-18:(OI)(CI)F',
      '/grant:r', '*S-1-5-32-544:(OI)(CI)F',
      '/T',
      '/C',
    ], {
      encoding: 'utf8',
      timeout: 10_000,
    });

    // Immediate self-verification probe to ensure neither the app nor recovery is locked out.
    const probePath = path.join(resolved, `.acl-probe-${process.pid}.tmp`);
    fs.writeFileSync(probePath, 'ok', { encoding: 'utf8', mode: 0o600 });
    fs.unlinkSync(probePath);
  } catch (error) {
    // Safety recovery: re-grant current user FullControl cleanly if icacls partially applied.
    try {
      execFileSync('icacls.exe', [resolved, '/grant', `*${currentUserSid}:(OI)(CI)F`, '/T', '/C'], {
        encoding: 'utf8',
        timeout: 10_000,
      });
    } catch {
      // Preserve primary failure below.
    }
    throw error;
  }

  return inspectDirectoryAcl(resolved);
}
