import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { openDatabase } from '../electron/core/database';
import { productionRendererUrl } from '../electron/core/runtime-security';
import { createServices } from '../electron/services';

type InvokeHandler = (event: {
  senderFrame: { url: string } | null;
  sender: { mainFrame: { url: string } | null; getPrintersAsync?: () => Promise<unknown[]> };
}, input?: unknown) => Promise<{ ok: boolean; data?: unknown; error?: { code: string; message: string } }>;

const registeredHandlers = new Map<string, InvokeHandler>();

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getAppPath: () => path.resolve('/opt/madina-medical/resources/app.asar'),
    getName: () => 'Madina Medical',
    getVersion: () => '1.2.1',
  },
  BrowserWindow: {
    fromWebContents: () => null,
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
  },
  ipcMain: {
    handle: (channel: string, listener: InvokeHandler) => {
      registeredHandlers.set(channel, listener);
    },
  },
  shell: {
    openPath: vi.fn(async () => ''),
  },
}));

describe('IPC authorization and sender verification', () => {
  const directories: string[] = [];
  const databases: Database.Database[] = [];
  const trustedUrl = productionRendererUrl(path.resolve('/opt/madina-medical/resources/app.asar'));

  beforeEach(() => {
    registeredHandlers.clear();
  });

  afterEach(() => {
    while (databases.length) {
      const db = databases.pop();
      if (db?.open) db.close();
    }
    while (directories.length) {
      const dir = directories.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupIpc() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-ipc-sec-'));
    directories.push(directory);
    const db = openDatabase(path.join(directory, 'test.sqlite3'));
    databases.push(db);
    const services = createServices(db, directory, {
      backupDirectory: path.join(directory, 'backups'),
    });
    const sessionLockEvents: Array<{ reason: string }> = [];
    return { directory, db, services, sessionLockEvents };
  }

  it('rejects untrusted URLs and subframes even on public auth channels', async () => {
    const { registerIpcHandlers } = await import('../electron/ipc/register-handlers');
    const { services } = setupIpc();
    registerIpcHandlers(services, () => {});

    const authStatus = registeredHandlers.get('auth:status')!;
    const evilEvent = {
      senderFrame: { url: 'https://attacker.example/' },
      sender: { mainFrame: { url: 'https://attacker.example/' } },
    };
    evilEvent.sender.mainFrame = evilEvent.senderFrame;
    expect(await authStatus(evilEvent, {})).toMatchObject({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER' },
    });

    const subframeMain = { url: trustedUrl };
    const subframeEvent = {
      senderFrame: { url: trustedUrl },
      sender: { mainFrame: subframeMain },
    };
    expect(await authStatus(subframeEvent, {})).toMatchObject({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER' },
    });
  });

  it('blocks protected business IPC while locked, enforces activity & unlock gating, and locks back cleanly', async () => {
    const { registerIpcHandlers } = await import('../electron/ipc/register-handlers');
    const { services, sessionLockEvents } = setupIpc();
    registerIpcHandlers(
      services,
      () => {},
      (_status, reason) => sessionLockEvents.push({ reason }),
    );

    const mainFrame = { url: trustedUrl };
    const trustedEvent = { senderFrame: mainFrame, sender: { mainFrame } };

    // Locked initially before setup/unlock: business channels must fail with AUTH_REQUIRED
    for (const channel of ['dashboard:get-summary', 'patients:list', 'backup:list', 'settings:save', 'auth:change-pin']) {
      const handler = registeredHandlers.get(channel)!;
      expect(await handler(trustedEvent, {})).toMatchObject({
        ok: false,
        error: { code: 'AUTH_REQUIRED' },
      });
    }

    const setup = registeredHandlers.get('auth:setup')!;
    expect(await setup(trustedEvent, { ownerName: 'Owner', pin: '246810' })).toMatchObject({
      ok: true,
      data: { unlocked: true, setupRequired: false },
    });

    expect(await registeredHandlers.get('dashboard:get-summary')!(trustedEvent, {})).toMatchObject({ ok: true });

    // Lock and confirm re-blocked immediately
    await registeredHandlers.get('auth:lock')!(trustedEvent, {});
    expect(await registeredHandlers.get('dashboard:get-summary')!(trustedEvent, {})).toMatchObject({
      ok: false,
      error: { code: 'AUTH_REQUIRED' },
    });

    // Unlock, then hit PIN change failure lockout to trigger onSessionLocked callback
    await registeredHandlers.get('auth:unlock')!(trustedEvent, { pin: '246810' });
    const changePin = registeredHandlers.get('auth:change-pin')!;
    for (let i = 1; i <= 5; i += 1) {
      await changePin(trustedEvent, { currentPin: '999999', newPin: '135790' });
    }
    expect(sessionLockEvents).toEqual([{ reason: 'PIN_CHANGE_LOCKOUT' }]);
    expect(await registeredHandlers.get('patients:list')!(trustedEvent, {})).toMatchObject({
      ok: false,
      error: { code: 'AUTH_REQUIRED' },
    });
  });
});
