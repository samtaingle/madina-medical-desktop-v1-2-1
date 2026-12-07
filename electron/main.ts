import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, powerMonitor, safeStorage, session } from 'electron';
import { createDpapiKeyProvider } from './core/backup-crypto';
import type { AppDatabase } from './core/database';
import { configureAppLogger, logDiagnostic } from './core/logger';
import { openDatabaseWithPendingRestore } from './core/restore';
import { isTrustedRendererUrl, productionRendererUrl, validatedDevelopmentUrl } from './core/runtime-security';
import { registerIpcHandlers } from './ipc/register-handlers';
import { createServices, type Services } from './services';
import type { AuthStatus, LockReason } from './services/auth-service';

let mainWindow: BrowserWindow | null = null;
let database: AppDatabase | null = null;
let services: Services | null = null;
let unresponsiveDialogOpen = false;
let shutdownFlushed = false;
let shutdownFlushInFlight = false;
const developmentUrl = validatedDevelopmentUrl(process.env.VITE_DEV_SERVER_URL, app.isPackaged);

process.on('uncaughtException', (error) => {
  console.error('[Uncaught main-process exception]', error);
  logDiagnostic('ERROR', 'process', 'Uncaught main-process exception', error);
  closeDatabaseSafely();
  if (app.isReady()) {
    dialog.showErrorBox(
      'Madina Medical encountered an unexpected error',
      'Saved database transactions remain protected on disk. The application will close cleanly so you can restart.',
    );
  }
  app.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled main-process rejection]', reason);
  logDiagnostic('ERROR', 'process', 'Unhandled main-process rejection', reason);
});

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.exit(0);

function closeDatabaseSafely(): void {
  if (!database?.open) {
    database = null;
    return;
  }
  try {
    database.pragma('wal_checkpoint(TRUNCATE)');
  } catch (error) {
    console.warn('[Database checkpoint warning]', error);
  }
  try {
    database.close();
  } finally {
    database = null;
  }
}

function configureContentSecurityPolicy(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const scriptDevelopmentPolicy = developmentUrl ? " 'unsafe-inline'" : '';
    const devConnections = developmentUrl
      ? ` ${developmentUrl} ${developmentUrl.replace(/^http:/, 'ws:')}`
      : '';
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          `default-src 'self'; script-src 'self'${scriptDevelopmentPolicy}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'${devConnections}; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
        ],
      },
    });
  });
}

function createWindow(): void {
  const preloadPath = path.join(__dirname, 'preload.js');
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    title: 'Madina Medical',
    backgroundColor: '#f3f7f5',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      disableBlinkFeatures: 'Auxclick',
      devTools: !app.isPackaged,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error(`[Renderer load failed ${code}] ${description}: ${url}`);
    logDiagnostic('ERROR', 'renderer', 'Renderer load failed', { code, description });
    if (app.isPackaged && code !== -3) {
      mainWindow?.show();
      dialog.showErrorBox(
        'Madina Medical could not open',
        'The application screen failed to load. Restart the app. If the problem continues, contact support before restoring any backup.',
      );
    }
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[Renderer process ended] ${details.reason}; exit code ${details.exitCode}`);
    logDiagnostic('ERROR', 'renderer', 'Renderer process terminated', { reason: details.reason, exitCode: details.exitCode });
    if (app.isPackaged && details.reason !== 'clean-exit') {
      dialog.showErrorBox(
        'Madina Medical stopped responding',
        'The application screen closed unexpectedly. Saved database transactions remain on disk; restart the app to continue.',
      );
    }
  });
  mainWindow.on('unresponsive', () => {
    if (!app.isPackaged || unresponsiveDialogOpen || !mainWindow) return;
    unresponsiveDialogOpen = true;
    void dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Madina Medical is taking longer than expected',
      message: 'Wait a moment if a large report or backup is running.',
      detail: 'Saved transactions remain in the local database. Reloading the screen can discard only unsaved form or bill entries.',
      buttons: ['Keep waiting', 'Reload screen'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }).then(({ response }) => {
      if (response === 1 && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
    }).finally(() => { unresponsiveDialogOpen = false; });
  });
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedRendererUrl(targetUrl, app.getAppPath(), developmentUrl)) event.preventDefault();
  });
  mainWindow.webContents.on('will-redirect', (event, targetUrl) => {
    if (!isTrustedRendererUrl(targetUrl, app.getAppPath(), developmentUrl)) event.preventDefault();
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow?.maximize();
    mainWindow?.show();
    const screenshotPath = process.env.MADINA_SCREENSHOT_PATH;
    const screenshotDirectory = process.env.MADINA_SCREENSHOT_DIRECTORY;
    if (!app.isPackaged && (screenshotPath || screenshotDirectory) && mainWindow) {
      setTimeout(() => {
        void (async () => {
          if (!mainWindow) return;
          const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
          const screenshotPin = process.env.MADINA_SCREENSHOT_AUTH_PIN;
          if (screenshotPin) {
            await mainWindow.webContents.executeJavaScript(`(async () => {
              const status = await window.madina.getAuthStatus();
              if (!status.ok) throw new Error(status.error.message);
              if (status.data.setupRequired) await window.madina.setupOwner({ ownerName: 'Visual QA', pin: ${JSON.stringify(screenshotPin)} });
              else if (!status.data.unlocked) await window.madina.unlockApp(${JSON.stringify(screenshotPin)});
            })()`);
            await new Promise<void>((resolve) => {
              mainWindow?.webContents.once('did-finish-load', () => resolve());
              mainWindow?.webContents.reload();
            });
            await wait(700);
          }
          const pageLabels: Record<string, string> = {
            billing: 'New bill', medicines: 'Medicines & stock', purchases: 'Purchases', suppliers: 'Suppliers', patients: 'Patients', sales: 'Sales history', returns: 'Returns & stock', expiry: 'Expiry', reports: 'Reports', settings: 'Settings & backup',
          };
          const openScreen = async (pageLabel?: string, subpageLabel?: string) => {
            if (!mainWindow) return;
            if (pageLabel) {
              await mainWindow.webContents.executeJavaScript(`Array.from(document.querySelectorAll('nav button')).find((button) => button.textContent?.includes(${JSON.stringify(pageLabel)}))?.click()`);
              await wait(450);
            }
            if (subpageLabel) {
              await mainWindow.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.segmented-control button, .admin-nav button, .report-tabs button')).find((button) => button.textContent?.includes(${JSON.stringify(subpageLabel)}))?.click()`);
              await wait(450);
            }
            await wait(650);
          };
          if (screenshotDirectory) {
            const screens = [
              { file: '01-overview', page: 'Overview' },
              ...Object.entries(pageLabels).map(([file, page]) => ({ file, page })),
              { file: '12-returns-supplier', page: 'Returns & stock', subpage: 'Supplier returns' },
              { file: '13-returns-adjustments', page: 'Returns & stock', subpage: 'Stock corrections' },
              { file: '14-reports-gst', page: 'Reports', subpage: 'GST & HSN' },
              { file: '15-settings-billing', page: 'Settings & backup', subpage: 'Bill designer' },
              { file: '16-settings-gst', page: 'Settings & backup', subpage: 'GST centre' },
              { file: '17-settings-operations', page: 'Settings & backup', subpage: 'Operations' },
              { file: '18-settings-security', page: 'Settings & backup', subpage: 'Security' },
            ];
            const results: Array<{ screen: string; title: string; recoveryError: string }> = [];
            fs.mkdirSync(screenshotDirectory, { recursive: true });
            for (const screen of screens) {
              await openScreen(screen.page, screen.subpage);
              if (!mainWindow) break;
              const image = await mainWindow.webContents.capturePage();
              fs.writeFileSync(path.join(screenshotDirectory, `${screen.file}.png`), image.toPNG());
              const state = await mainWindow.webContents.executeJavaScript(`(() => {
                const recovery = document.querySelector('.page-recovery, .runtime-message');
                const failedEmptyState = Array.from(document.querySelectorAll('.empty-state h3')).find((node) => /could not|unavailable/i.test(node.textContent || ''));
                return { title: document.querySelector('.topbar h1')?.textContent || document.querySelector('h1')?.textContent || '', recoveryError: recovery?.textContent || failedEmptyState?.textContent || '' };
              })()`);
              results.push({ screen: screen.file, title: String(state.title), recoveryError: String(state.recoveryError) });
            }
            fs.writeFileSync(path.join(screenshotDirectory, 'qa-results.json'), JSON.stringify(results, null, 2));
          } else if (screenshotPath) {
            await openScreen(pageLabels[process.env.MADINA_SCREENSHOT_PAGE ?? ''], process.env.MADINA_SCREENSHOT_SUBPAGE);
            if (!mainWindow) return;
            const image = await mainWindow.webContents.capturePage();
            fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
            fs.writeFileSync(screenshotPath, image.toPNG());
          }
          if (process.env.MADINA_SCREENSHOT_EXIT === '1') app.quit();
        })().catch((error) => console.error('[Screenshot check failed]', error));
      }, 1200);
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (developmentUrl) {
    void mainWindow.loadURL(developmentUrl);
  } else {
    void mainWindow.loadURL(productionRendererUrl(app.getAppPath()));
  }
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

if (hasSingleInstanceLock) {
  void app.whenReady().then(async () => {
    app.setName('Madina Medical');
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.madinamedical.pharmacybilling');
    }
    configureContentSecurityPolicy();
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setDevicePermissionHandler(() => false);
    const userDataDirectory = app.getPath('userData');
    configureAppLogger({ logDirectory: path.join(userDataDirectory, 'logs') });
    logDiagnostic('INFO', 'startup', 'Madina Medical main process starting');
    const databasePath = path.join(userDataDirectory, 'madina-medical.sqlite3');
    const backupDirectory = path.join(userDataDirectory, 'backups');
    const legacyBackupDirectory = path.join(app.getPath('documents'), 'Madina Medical Backups');
    const keyProvider = createDpapiKeyProvider(
      path.join(userDataDirectory, 'backup-master.key.dpapi'),
      safeStorage,
    );
    const opened = openDatabaseWithPendingRestore(databasePath, { keyProvider });
    database = opened.database;
    if (opened.restoreOutcome?.status === 'APPLIED') {
      console.info(`[Restore applied] ${opened.restoreOutcome.sourceFileName}`);
    } else if (opened.restoreOutcome?.status === 'FAILED') {
      console.error(`[Restore failed; original data reopened] ${opened.restoreOutcome.details}`);
    }
    services = createServices(database, app.getPath('documents'), {
      backupDirectory,
      legacyBackupDirectories: [legacyBackupDirectory],
      keyProvider,
    });
    const notifySessionLocked = (status: AuthStatus, reason: LockReason) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('auth:session-locked', { status, reason });
      }
    };
    registerIpcHandlers(services, () => {
      void (async () => {
        try {
          await services?.backup.flushPendingOperations();
        } catch (error) {
          console.warn('[Backup flush before restart warning]', error);
        }
        closeDatabaseSafely();
        app.releaseSingleInstanceLock();
        app.relaunch();
        app.exit(0);
      })();
    }, notifySessionLocked);

    try {
      await services.backup.ensureDailyBackup();
    } catch (error) {
      console.error('[Daily backup warning]', error);
    }
    createWindow();

    const lockSessionFromSystem = (reason: LockReason) => {
      if (!services?.auth.isUnlocked()) return;
      const lockedStatus = services.auth.lock(reason);
      logDiagnostic('INFO', 'auth', 'Session locked by system event', { reason });
      notifySessionLocked(lockedStatus, reason);
    };
    const checkIdleLock = () => {
      if (!services?.auth.isUnlocked()) return;
      const idleMinutes = services.settings.getSettings().idleLockMinutes;
      if (services.auth.lockIfIdle(idleMinutes * 60_000)) {
        logDiagnostic('INFO', 'auth', 'Session locked after idle timeout', { idleMinutes });
        notifySessionLocked(services.auth.getStatus(), 'IDLE_TIMEOUT');
      }
    };
    powerMonitor.on('suspend', () => lockSessionFromSystem('SYSTEM_SUSPEND'));
    powerMonitor.on('lock-screen', () => lockSessionFromSystem('SCREEN_LOCKED'));
    powerMonitor.on('resume', checkIdleLock);

    const idleCheckTimer = setInterval(checkIdleLock, 15_000);
    idleCheckTimer.unref();

    const backupCheckTimer = setInterval(() => {
      void services?.backup.ensureDailyBackup().catch((error) => console.error('[Daily backup warning]', error));
    }, 60 * 60 * 1000);
    backupCheckTimer.unref();
  }).catch((error) => {
    console.error('[Fatal startup error]', error);
    dialog.showErrorBox(
      'Madina Medical could not start',
      'The local database or application files could not be opened. No data was intentionally changed. Restart the app or contact support before attempting a restore.',
    );
    closeDatabaseSafely();
    app.quit();
  });
}

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && services) createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', (event) => {
  if (shutdownFlushed || !services) return;
  event.preventDefault();
  if (shutdownFlushInFlight) return;
  shutdownFlushInFlight = true;
  void services.backup.flushPendingOperations()
    .catch((error) => console.warn('[Backup flush on quit warning]', error))
    .finally(() => {
      shutdownFlushed = true;
      app.quit();
    });
});

app.on('will-quit', () => {
  closeDatabaseSafely();
});
