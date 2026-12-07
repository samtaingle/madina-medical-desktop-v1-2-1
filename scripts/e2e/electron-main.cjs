const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, ipcMain } = require('electron');

const projectRoot = path.resolve(__dirname, '../..');
const sandboxRoot = path.resolve(process.env.MADINA_E2E_SANDBOX ?? '');
const documentsDirectory = path.resolve(process.env.MADINA_E2E_DOCUMENTS_DIR ?? '');

if (!process.env.MADINA_E2E_SANDBOX || !process.env.MADINA_E2E_DOCUMENTS_DIR) {
  throw new Error('The E2E Electron entry requires an explicit disposable sandbox and documents directory.');
}
if (documentsDirectory !== sandboxRoot && !documentsDirectory.startsWith(`${sandboxRoot}${path.sep}`)) {
  throw new Error(`Refusing to use an E2E documents path outside the disposable sandbox: ${documentsDirectory}`);
}

app.setPath('documents', documentsDirectory);
app.setAppPath(projectRoot);

const controlPaths = {
  restorePointerFile: process.env.MADINA_E2E_RESTORE_POINTER ? path.resolve(process.env.MADINA_E2E_RESTORE_POINTER) : '',
  dialogTraceFile: process.env.MADINA_E2E_DIALOG_TRACE ? path.resolve(process.env.MADINA_E2E_DIALOG_TRACE) : '',
};
const userDataDirectory = process.env.MADINA_E2E_USER_DATA_DIR
  ? path.resolve(process.env.MADINA_E2E_USER_DATA_DIR)
  : '';
const debugPort = Number(process.env.MADINA_E2E_DEBUG_PORT);
for (const controlledPath of Object.values(controlPaths).filter(Boolean)) {
  if (controlledPath !== sandboxRoot && !controlledPath.startsWith(`${sandboxRoot}${path.sep}`)) {
    throw new Error(`Refusing an E2E control path outside the disposable sandbox: ${controlledPath}`);
  }
}
if (!userDataDirectory || (userDataDirectory !== sandboxRoot && !userDataDirectory.startsWith(`${sandboxRoot}${path.sep}`))) {
  throw new Error(`Refusing an E2E user-data path outside the disposable sandbox: ${userDataDirectory}`);
}
if (!Number.isInteger(debugPort) || debugPort < 1 || debugPort > 65535) {
  throw new Error(`Invalid E2E remote-debugging port: ${process.env.MADINA_E2E_DEBUG_PORT}`);
}
const handlerDelayMs = Number(process.env.MADINA_E2E_HANDLER_DELAY_MS ?? 0);
if (!Number.isInteger(handlerDelayMs) || handlerDelayMs < 0 || handlerDelayMs > 5_000) {
  throw new Error(`Invalid E2E handler delay: ${process.env.MADINA_E2E_HANDLER_DELAY_MS}`);
}
const delayedChannels = new Set(['sales:print-invoice', 'returns:post', 'adjustments:post']);
const nativeIpcHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => nativeIpcHandle(channel, delayedChannels.has(channel) && handlerDelayMs > 0
  ? async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, handlerDelayMs));
    return listener(...args);
  }
  : listener);

const nativeRelaunch = app.relaunch.bind(app);
app.relaunch = () => nativeRelaunch({
  args: [
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDirectory}`,
    __filename,
  ],
});

const nativeShowOpenDialog = dialog.showOpenDialog.bind(dialog);
dialog.showOpenDialog = async (parent, options) => {
  if (!controlPaths.restorePointerFile || !fs.existsSync(controlPaths.restorePointerFile)) {
    return nativeShowOpenDialog(parent, options);
  }
  const selectedPath = path.resolve(fs.readFileSync(controlPaths.restorePointerFile, 'utf8').trim());
  if (selectedPath !== sandboxRoot && !selectedPath.startsWith(`${sandboxRoot}${path.sep}`)) {
    throw new Error(`Refusing to select a restore file outside the E2E sandbox: ${selectedPath}`);
  }
  const parentVerified = parent instanceof BrowserWindow && !parent.isDestroyed();
  const openFileOnly = Array.isArray(options?.properties)
    && options.properties.length === 1
    && options.properties[0] === 'openFile';
  if (!parentVerified || !openFileOnly) {
    throw new Error('Restore chooser was not opened as a parented, single-file dialog.');
  }
  if (controlPaths.dialogTraceFile) {
    fs.writeFileSync(controlPaths.dialogTraceFile, JSON.stringify({
      parentVerified,
      openFileOnly,
      title: options.title,
      defaultPath: options.defaultPath,
      selectedPath,
      pid: process.pid,
    }, null, 2), { encoding: 'utf8', mode: 0o600 });
  }
  return { canceled: false, filePaths: [selectedPath] };
};

require(path.join(projectRoot, 'dist-electron', 'main.js'));
