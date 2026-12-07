import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CdpClient, delay, discoverElectronPage } from './cdp-client.mjs';
import { makeFixtures } from './fixtures.mjs';

const require = createRequire(import.meta.url);
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, '../..');
const fixtures = makeFixtures();
const skipBuild = process.argv.includes('--skip-build');
const keepSandbox = process.argv.includes('--keep');
const state = { supplier: null, medicine: null, purchase: null, invoice: null };
const results = [];
const rendererDiagnostics = [];
let electronProcess;
let client;
let sandbox;
let artifactDirectory;
let documentsDirectory;
let debugPort;
let restorePointerFile;
let dialogTraceFile;

function shellCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      env: process.env,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      ...options,
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} failed (${signal ?? `exit ${code}`}).`));
    });
  });
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function normalizeTextScript() {
  return `const normalize = (value) => String(value ?? '').replace(/\\s+/g, ' ').trim();
    const visible = (element) => element instanceof HTMLElement && element.getClientRects().length > 0;`;
}

async function clickText(text, selector = 'button', { exact = false, container = '' } = {}) {
  const expression = `(() => {
    ${normalizeTextScript()}
    const root = ${container ? `document.querySelector(${JSON.stringify(container)})` : 'document'};
    if (!root) throw new Error(${JSON.stringify(`Container not found: ${container}`)});
    const expected = normalize(${JSON.stringify(text)}).toLowerCase();
    const candidates = Array.from(root.querySelectorAll(${JSON.stringify(selector)})).filter(visible);
    const target = candidates.find((element) => {
      const actual = normalize(element.textContent).toLowerCase();
      return ${exact ? 'actual === expected' : 'actual.includes(expected)'};
    });
    if (!target) throw new Error('Could not find visible ${selector} containing "${text}".');
    target.click();
    return normalize(target.textContent);
  })()`;
  return client.evaluate(expression);
}

async function clickRowButton(rowNeedle, buttonText) {
  const expression = `(() => {
    ${normalizeTextScript()}
    const row = Array.from(document.querySelectorAll('tr')).find((element) => visible(element) && normalize(element.textContent).includes(${JSON.stringify(rowNeedle)}));
    if (!row) throw new Error(${JSON.stringify(`Could not find table row: ${rowNeedle}`)});
    const button = Array.from(row.querySelectorAll('button')).find((element) => visible(element) && normalize(element.textContent).includes(${JSON.stringify(buttonText)}));
    if (!button) throw new Error(${JSON.stringify(`Could not find ${buttonText} in row ${rowNeedle}`)});
    button.click();
  })()`;
  await client.evaluate(expression);
}

async function setByLabel(label, value, selector = 'input, textarea, select', occurrence = 0) {
  const expression = `(() => {
    ${normalizeTextScript()}
    const expected = normalize(${JSON.stringify(label)}).toLowerCase();
    const labels = Array.from(document.querySelectorAll('label')).filter((element) => visible(element) && normalize(element.textContent).toLowerCase().startsWith(expected));
    const labelElement = labels[${occurrence}];
    if (!labelElement) throw new Error(${JSON.stringify(`Could not find label: ${label}`)});
    const element = labelElement.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error(${JSON.stringify(`Could not find ${selector} under label: ${label}`)});
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (!setter) throw new Error('Native value setter is unavailable.');
    element.focus();
    setter.call(element, ${JSON.stringify(String(value))});
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return element.value;
  })()`;
  return client.evaluate(expression);
}

async function setInContainer(container, selector, index, value) {
  return client.evaluate(`(() => {
    ${normalizeTextScript()}
    const root = document.querySelector(${JSON.stringify(container)});
    if (!root || !visible(root)) throw new Error(${JSON.stringify(`Visible container not found: ${container}`)});
    const element = root.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!element) throw new Error(${JSON.stringify(`Element ${selector}[${index}] not found in ${container}`)});
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    element.focus(); setter.call(element, ${JSON.stringify(String(value))});
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return element.value;
  })()`);
}

async function setFirstEnabledTableInput(value, container = '[role="dialog"]') {
  return client.evaluate(`(() => {
    ${normalizeTextScript()}
    const root = document.querySelector(${JSON.stringify(container)});
    const element = Array.from(root?.querySelectorAll('input.table-input') ?? []).find((candidate) => visible(candidate) && !candidate.disabled);
    if (!element) throw new Error('No enabled return quantity input was found.');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    element.focus(); setter.call(element, ${JSON.stringify(String(value))});
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return element.value;
  })()`);
}

async function navigate(label) {
  await clickText(label, 'nav[aria-label="Main workspace"] button');
  await client.waitFor(`document.querySelector('.topbar h1')?.textContent?.includes(${JSON.stringify(label)})`, `${label} page heading`);
}

async function bridge(body) {
  return client.evaluate(`(async () => {
    const unwrap = (result) => { if (!result?.ok) throw new Error(result?.error?.message ?? 'IPC operation failed.'); return result.data; };
    ${body}
  })()`, { timeoutMs: 30_000 });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function test(name, callback) {
  const startedAt = Date.now();
  try {
    await callback();
    results.push({ name, status: 'PASS', durationMs: Date.now() - startedAt });
    console.log(`PASS ${name}`);
  } catch (error) {
    const failure = { name, status: 'FAIL', durationMs: Date.now() - startedAt, error: error.stack ?? error.message };
    results.push(failure);
    console.error(`FAIL ${name}: ${error.message}`);
    try {
      await client.screenshot(path.join(artifactDirectory, `${String(results.length).padStart(2, '0')}-failure.png`));
    } catch {}
    await recoverUiAfterFailure();
  }
}

async function recoverUiAfterFailure() {
  try {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const action = await client.evaluate(`(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter((element) => element.getClientRects().length > 0);
        const top = dialogs.at(-1);
        if (!top) return 'clear';
        const decisive = Array.from(top.querySelectorAll('button')).find((button) => /discard (draft|admin changes)/i.test(button.textContent ?? ''));
        if (decisive) { decisive.click(); return 'discard'; }
        const close = top.querySelector('[aria-label="Close dialog"]');
        if (close && !close.disabled) { close.click(); return 'close'; }
        const cancel = Array.from(top.querySelectorAll('button')).find((button) => /cancel|keep editing/i.test(button.textContent ?? ''));
        if (cancel && !cancel.disabled) { cancel.click(); return 'cancel'; }
        return 'blocked';
      })()`);
      if (action === 'clear' || action === 'blocked') break;
      await delay(150);
    }
    const locked = await client.evaluate(`Boolean(document.querySelector('.auth-card'))`);
    if (locked) {
      await setByLabel('Owner PIN', fixtures.pin);
      await clickText('Unlock Madina Medical', 'button');
      await client.waitFor(`document.querySelector('nav[aria-label="Main workspace"]')`, 'workspace recovery after failed scenario');
    }
  } catch (error) {
    rendererDiagnostics.push(`Harness recovery warning: ${error.message}`);
  }
}

async function launchElectron() {
  sandbox = await mkdtemp(path.join(os.tmpdir(), 'madina-electron-e2e-'));
  artifactDirectory = path.join(sandbox, 'artifacts');
  documentsDirectory = path.join(sandbox, 'documents');
  const userData = path.join(sandbox, 'user-data');
  await Promise.all([
    mkdir(artifactDirectory, { recursive: true }),
    mkdir(documentsDirectory, { recursive: true }),
  ]);
  debugPort = await freePort();
  restorePointerFile = path.join(sandbox, 'restore-selection.txt');
  dialogTraceFile = path.join(artifactDirectory, 'restore-dialog.json');
  const electronExecutable = require('electron');
  const childEnvironment = {
    ...process.env,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    MADINA_E2E_SANDBOX: sandbox,
    MADINA_E2E_DOCUMENTS_DIR: documentsDirectory,
    MADINA_E2E_RESTORE_POINTER: restorePointerFile,
    MADINA_E2E_DIALOG_TRACE: dialogTraceFile,
    MADINA_E2E_USER_DATA_DIR: userData,
    MADINA_E2E_DEBUG_PORT: String(debugPort),
    MADINA_E2E_HANDLER_DELAY_MS: '350',
  };
  delete childEnvironment.VITE_DEV_SERVER_URL;
  const electronLog = path.join(artifactDirectory, 'electron.log');
  const output = [];
  electronProcess = spawn(electronExecutable, [
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userData}`,
    path.join(scriptDirectory, 'electron-main.cjs'),
  ], { cwd: projectRoot, env: childEnvironment, stdio: ['ignore', 'pipe', 'pipe'] });
  electronProcess.stdout.on('data', (chunk) => output.push(chunk.toString()));
  electronProcess.stderr.on('data', (chunk) => output.push(chunk.toString()));
  const processState = { exit: null };
  electronProcess.once('exit', (code, signal) => { processState.exit = signal ?? code; });
  electronProcess.once('error', (error) => output.push(`${error.stack}\n`));
  const target = await discoverElectronPage(debugPort, processState);
  await attachClient(target.webSocketDebuggerUrl);
  electronProcess.once('exit', async () => {
    try { await writeFile(electronLog, output.join('')); } catch {}
  });
}

async function attachClient(webSocketDebuggerUrl) {
  client = new CdpClient(webSocketDebuggerUrl);
  await client.connect();
  client.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    rendererDiagnostics.push(`Uncaught: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  });
  client.on('Log.entryAdded', ({ entry }) => {
    if (entry.level === 'error' || entry.level === 'warning') rendererDiagnostics.push(`${entry.level}: ${entry.text}`);
  });
}

async function authenticate() {
  await client.waitFor(`typeof window.madina === 'object'`, 'preload bridge', 15_000);
  await client.waitFor(`document.querySelector('.auth-card h1')`, 'authentication screen', 15_000);
  const setupRequired = await client.evaluate(`document.querySelector('.auth-card h1')?.textContent?.includes('Protect pharmacy records')`);
  if (setupRequired) {
    await setByLabel('Owner name', fixtures.ownerName);
    await setByLabel('Create PIN', fixtures.pin);
    await setByLabel('Confirm PIN', fixtures.pin);
    await clickText('Create owner access', 'button');
  } else {
    await setByLabel('Owner PIN', fixtures.pin);
    await clickText('Unlock Madina Medical', 'button');
  }
  await client.waitFor(`document.querySelector('nav[aria-label="Main workspace"]')`, 'unlocked workspace', 15_000);
}

async function verifyIsolation() {
  const backup = await bridge(`return unwrap(await window.madina.listBackups());`);
  const expectedUserDataRoot = path.resolve(sandbox, 'user-data');
  const docsRoot = path.resolve(documentsDirectory);
  const actual = path.resolve(backup.directory);
  assert(actual === expectedUserDataRoot || actual.startsWith(`${expectedUserDataRoot}${path.sep}`), `Backup directory escaped the disposable sandbox: ${actual}`);
  assert(actual !== docsRoot && !actual.startsWith(`${docsRoot}${path.sep}`), `Automatic backup directory should remain outside Documents/OneDrive: ${actual}`);
}

async function seedCoreRecords() {
  const seeded = await bridge(`
    const supplier = unwrap(await window.madina.createSupplier({
      name: ${JSON.stringify(fixtures.supplierName)}, drugLicenceNumber: '', gstin: '', phone: '9000000000', email: '', address: 'E2E sandbox'
    }));
    const medicine = unwrap(await window.madina.createMedicine({
      name: ${JSON.stringify(fixtures.medicineName)}, genericName: '', manufacturer: 'E2E', strength: '100 mg', dosageForm: 'Tablet',
      scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip', unitsPerPack: 10, barcode: '', hsnCode: '',
      defaultGstBps: 0, gstTaxCategory: 'UNSET', gstCessBps: 0, gstTaxProfileId: null, reorderLevelBase: 5, rackLocation: 'E2E'
    }));
    return { supplier, medicine };
  `);
  state.supplier = seeded.supplier;
  state.medicine = seeded.medicine;
}

async function runScenarios() {
  await test('GST profile edits save and no longer block workspace locking', async () => {
    await navigate('Settings & backup');
    await client.waitFor(`document.querySelector('.admin-shell')`, 'settings form');
    await clickText('GST centre', '.admin-nav button');
    const profileRow = '.gst-profile-row:not(.header):not(.new)';
    await client.waitFor(`document.querySelector(${JSON.stringify(profileRow)})`, 'an existing GST profile');
    const originalName = await client.evaluate(`document.querySelector(${JSON.stringify(profileRow)})?.querySelector('input[aria-label="Profile name"]')?.value`);
    await setInContainer(profileRow, 'input[aria-label="Profile name"]', 0, `${originalName} E2E`);
    await clickText('Save', 'button', { exact: true, container: profileRow });
    await client.waitFor(`!document.querySelector(${JSON.stringify(profileRow)})?.querySelector('button')?.textContent?.includes('Saving')`, 'GST profile save completion');
    await client.waitFor(`!document.querySelector('.admin-shell')?.hasAttribute('data-unsaved-work')`, 'saved GST form to become clean');
    const errorToast = await client.evaluate(`document.querySelector('.toast.error')?.textContent ?? ''`);
    assert(!errorToast, `GST save raised an error: ${errorToast}`);
    await clickText('Lock', 'button', { exact: true });
    await client.waitFor(`document.querySelector('.auth-card h1')`, 'locked owner screen');
    await setByLabel('Owner PIN', fixtures.pin);
    await clickText('Unlock Madina Medical', 'button');
    await client.waitFor(`document.querySelector('nav[aria-label="Main workspace"]')`, 'workspace after unlock');
  });

  await test('renaming an imported medicine updates the catalogue display', async () => {
    const imported = await bridge(`
      const medicines = unwrap(await window.madina.listMedicines({ query: '', filter: 'INCOMPLETE' }));
      if (!medicines.length) throw new Error('No imported incomplete medicine is available.');
      return medicines[0];
    `);
    await navigate('Medicines & stock');
    await client.waitFor(`Array.from(document.querySelectorAll('tr')).some((row) => row.textContent?.includes(${JSON.stringify(imported.medicineCode)}))`, 'imported medicine row');
    await clickRowButton(imported.medicineCode, 'Complete');
    await client.waitFor(`document.querySelector('[role="dialog"] h2')?.textContent?.includes('Complete medicine details')`, 'complete medicine dialog');
    await setByLabel('Medicine name', fixtures.renamedMedicineName);
    await setByLabel('Drug schedule', 'GENERAL', 'select');
    await setByLabel('Pack label', 'Strip');
    await setByLabel('Base unit', 'Tablet');
    await setByLabel('Units per pack', '10');
    await setByLabel('Reorder level', '5');
    await clickText('Complete details', 'button', { exact: true, container: '[role="dialog"]' });
    await client.waitFor(`!document.querySelector('[role="dialog"]')`, 'medicine completion dialog to close');
    await client.waitFor(`Array.from(document.querySelectorAll('tr')).some((row) => row.textContent?.includes(${JSON.stringify(imported.medicineCode)}) && row.textContent?.includes(${JSON.stringify(fixtures.renamedMedicineName)}))`, 'renamed medicine in catalogue');
    const primaryName = await client.evaluate(`(() => { const row = Array.from(document.querySelectorAll('tr')).find((item) => item.textContent?.includes(${JSON.stringify(imported.medicineCode)})); return row?.querySelector('.medicine-cell strong')?.textContent ?? ''; })()`);
    assert(primaryName.includes(fixtures.renamedMedicineName), `Catalogue still shows the imported source name: ${primaryName}`);
  });

  await test('invalid report date edits preserve the last valid report', async () => {
    await navigate('Reports');
    await client.waitFor(`document.querySelector('.report-summary-grid')`, 'initial operational report', 15_000);
    const originalFrom = await client.evaluate(`document.querySelector('.report-date-range input')?.value`);
    await setInContainer('.report-date-range', 'input', 0, '');
    await delay(400);
    assert(await client.evaluate(`Boolean(document.querySelector('.report-summary-grid'))`), 'Clearing From removed the last valid report.');
    assert(!await client.evaluate(`document.body.textContent?.includes('Could not build report')`), 'Clearing From replaced the report with an IPC error.');
    await setInContainer('.report-date-range', 'input', 0, originalFrom);
    await delay(250);
    await setInContainer('.report-date-range', 'input', 0, fixtures.tomorrow);
    await delay(400);
    assert(await client.evaluate(`Boolean(document.querySelector('.report-summary-grid'))`), 'An inverted/future range removed the last valid report.');
    assert(!await client.evaluate(`document.body.textContent?.includes('Could not build report')`), 'An invalid range replaced the report with an IPC error.');
    await setInContainer('.report-date-range', 'input', 0, originalFrom);
  });

  await test('purchase modal protects navigation and posts stock through real IPC', async () => {
    await navigate('Purchases');
    await client.waitFor(`!document.querySelector('.loading-panel')`, 'purchase list');
    await clickText('Record purchase', 'button');
    await client.waitFor(`document.querySelector('[role="dialog"] h2')?.textContent?.includes('Record purchase invoice')`, 'purchase dialog');
    await clickText('Overview', 'nav[aria-label="Main workspace"] button');
    assert(await client.evaluate(`document.querySelector('.topbar h1')?.textContent?.includes('Purchases')`), 'Navigation escaped an open purchase dialog.');
    assert(await client.evaluate(`Boolean(document.querySelector('[role="dialog"]'))`), 'Navigation dismissed the open purchase dialog.');
    await client.waitFor(`Array.from(document.querySelectorAll('label')).some((label) => label.textContent?.startsWith('Supplier') && Array.from(label.querySelectorAll('select option')).some((option) => option.value === ${JSON.stringify(String(state.supplier.id))}))`, 'seeded supplier option');
    await setByLabel('Supplier', state.supplier.id, 'select');
    await setByLabel('Supplier invoice number', fixtures.supplierInvoiceNumber);
    await setByLabel('Invoice date', fixtures.purchaseDate);
    await client.waitFor(`Array.from(document.querySelectorAll('select option')).some((option) => option.value === ${JSON.stringify(String(state.medicine.id))})`, 'seeded medicine option');
    await setByLabel('Medicine', state.medicine.id, 'select');
    await setByLabel('Batch number', fixtures.batchNumber);
    await setByLabel('Expiry date', fixtures.expiryDate);
    await setByLabel('Purchased packs', '2');
    await setByLabel('Purchase price / pack', '100');
    await setByLabel('Selling price / pack', '120');
    await setByLabel('MRP / pack', '125');
    await clickText('Add batch line', 'button', { exact: true, container: '[role="dialog"]' });
    await client.waitFor(`document.querySelector('[role="dialog"]')?.textContent?.includes(${JSON.stringify(fixtures.batchNumber)})`, 'draft purchase line');
    await clickText('Post purchase and receive stock', 'button', { exact: true, container: '[role="dialog"]' });
    await client.waitFor(`!document.querySelector('[role="dialog"]')`, 'purchase post completion', 15_000);
    await client.waitFor(`document.body.textContent?.includes(${JSON.stringify(fixtures.supplierInvoiceNumber)})`, 'posted purchase row');
    const purchases = await bridge(`return unwrap(await window.madina.listPurchases({ query: ${JSON.stringify(fixtures.supplierInvoiceNumber)}, limit: 10 }));`);
    assert(purchases.length === 1, `Expected one posted purchase, found ${purchases.length}.`);
    state.purchase = purchases[0];
  });

  await test('sales return posts from the UI and updates the return register', async () => {
    assert(state.purchase, 'Purchase scenario did not create stock.');
    const seededSale = await bridge(`
      const patient = unwrap(await window.madina.createPatient({ fullName: ${JSON.stringify(fixtures.patientName)}, phone: '9888888888', ageYears: 30, sex: 'NOT_STATED', address: '', notes: '', outstandingReminderEnabled: false, outstandingReminderDate: '', outstandingReminderNote: '' }));
      const batches = unwrap(await window.madina.searchSaleableBatches(${JSON.stringify(fixtures.medicineName)}));
      const batch = batches.find((item) => item.batchNumber.toLowerCase() === ${JSON.stringify(fixtures.batchNumber.toLowerCase())});
      if (!batch) throw new Error('Posted purchase batch is not saleable.');
      const invoice = unwrap(await window.madina.postSale({
        requestId: crypto.randomUUID(), patientId: patient.id, prescriberName: '', prescriberAddress: '', recipientName: '', recipientGstin: '', recipientAddress: '', placeOfSupplyStateCode: '',
        paymentMethod: 'CASH', amountPaidPaise: null, expectedTotalPaise: null, discountPaise: 0, notes: '', lines: [{ medicineId: batch.medicineId, batchId: batch.batchId, quantityBase: 1 }]
      }));
      return invoice;
    `);
    state.invoice = seededSale;
    await navigate('Returns & stock');
    await clickText('Sales returns', '.segmented-control button');
    await client.waitFor(`document.body.textContent?.includes(${JSON.stringify(seededSale.invoiceNumber)})`, 'sale in returns picker');
    await clickRowButton(seededSale.invoiceNumber, 'Return items');
    await client.waitFor(`document.querySelector('[role="dialog"] h2')?.textContent?.includes('Process sales return')`, 'sales return dialog');
    await setFirstEnabledTableInput('1');
    await setByLabel('Return reason', fixtures.salesReturnReason);
    assert(!await client.evaluate(`document.querySelector('[role="dialog"]')?.textContent?.includes('₹NaN')`), 'Sales return preview displayed NaN.');
    await clickText('Post return', 'button', { exact: true, container: '[role="dialog"]' });
    await client.waitFor(`!document.querySelector('[role="dialog"]')`, 'sales return post completion', 15_000);
    await client.waitFor(`document.body.textContent?.includes(${JSON.stringify(fixtures.salesReturnReason)})`, 'sales return register entry');
    const returns = await bridge(`return unwrap(await window.madina.listSalesReturns({ query: ${JSON.stringify(seededSale.invoiceNumber)}, limit: 10 }));`);
    assert(returns.length === 1, `Expected one sales return, found ${returns.length}.`);
  });

  await test('supplier return posts from the UI with a finite preview', async () => {
    assert(state.purchase, 'Purchase scenario did not create a supplier invoice.');
    await navigate('Returns & stock');
    await clickText('Supplier returns', '.segmented-control button');
    await client.waitFor(`document.body.textContent?.includes(${JSON.stringify(fixtures.supplierInvoiceNumber)})`, 'purchase in supplier returns picker');
    await clickRowButton(fixtures.supplierInvoiceNumber, 'Return stock');
    await client.waitFor(`document.querySelector('[role="dialog"] h2')?.textContent?.includes('Return stock to supplier')`, 'supplier return dialog');
    await setFirstEnabledTableInput('1');
    await setByLabel('Supplier credit note', fixtures.supplierCreditNoteNumber);
    await setByLabel('Reason', fixtures.supplierReturnReason);
    assert(!await client.evaluate(`document.querySelector('[role="dialog"]')?.textContent?.includes('₹NaN')`), 'Supplier return preview displayed NaN.');
    await clickText('Post supplier return', 'button', { exact: true, container: '[role="dialog"]' });
    await client.waitFor(`!document.querySelector('[role="dialog"]')`, 'supplier return post completion', 15_000);
    await client.waitFor(`document.body.textContent?.includes(${JSON.stringify(fixtures.supplierCreditNoteNumber)})`, 'supplier return register entry');
    const returns = await bridge(`return unwrap(await window.madina.listPurchaseReturns({ query: ${JSON.stringify(fixtures.supplierInvoiceNumber)}, limit: 10 }));`);
    assert(returns.length === 1, `Expected one supplier return, found ${returns.length}.`);
  });
}

async function runOptionalExtendedChecks() {
  const extensionPath = path.join(scriptDirectory, 'extended-checks.mjs');
  try {
    await access(extensionPath);
  } catch {
    return;
  }
  const extension = await import(`${pathToFileURL(extensionPath).href}?run=${Date.now()}`);
  if (typeof extension.runExtendedChecks !== 'function') {
    throw new Error('scripts/e2e/extended-checks.mjs must export runExtendedChecks(context).');
  }
  await extension.runExtendedChecks({
    client,
    test,
    navigate,
    clickText,
    clickRowButton,
    setByLabel,
    setInContainer,
    setFirstEnabledTableInput,
    bridge,
    assert,
    fixtures,
    state,
    sandbox,
  });
}

async function reconnectAfterRestore() {
  client?.close();
  await delay(250);
  const target = await discoverElectronPage(debugPort, { exit: null }, 30_000);
  await attachClient(target.webSocketDebuggerUrl);
  await authenticate();
}

async function runRestoreCheck() {
  await test('backup restore stages through the UI, relaunches, and restores the selected snapshot', async () => {
    const beforeName = `${fixtures.patientName} Restore baseline`;
    const afterName = `${fixtures.patientName} Restore should disappear`;
    const backup = await bridge(`
      unwrap(await window.madina.createPatient({ fullName: ${JSON.stringify(beforeName)}, phone: '', ageYears: null, sex: 'NOT_STATED', address: '', notes: '', outstandingReminderEnabled: false, outstandingReminderDate: '', outstandingReminderNote: '' }));
      return unwrap(await window.madina.createBackup());
    `);
    await bridge(`return unwrap(await window.madina.createPatient({ fullName: ${JSON.stringify(afterName)}, phone: '', ageYears: null, sex: 'NOT_STATED', address: '', notes: '', outstandingReminderEnabled: false, outstandingReminderDate: '', outstandingReminderNote: '' }));`);
    assert(path.resolve(backup.filePath).startsWith(`${path.resolve(sandbox)}${path.sep}`), 'Restore fixture escaped the E2E sandbox.');
    await writeFile(restorePointerFile, backup.filePath, { encoding: 'utf8', mode: 0o600 });

    await navigate('Settings & backup');
    await client.waitFor(`document.querySelector('.admin-shell')`, 'settings before restore');
    await clickText('Operations', '.admin-nav button');
    await clickText('Restore backup', 'button', { exact: true });
    await client.waitFor(`document.querySelector('[role="dialog"] h2')?.textContent?.includes('Restore a pharmacy backup')`, 'restore confirmation');
    const processBeforeRestore = electronProcess;
    if (!processBeforeRestore) throw new Error('The initial Electron process is unavailable for restore relaunch tracking.');
    const exitPromise = processBeforeRestore.exitCode !== null
      ? Promise.resolve()
      : new Promise((resolve) => processBeforeRestore.once('exit', resolve));
    await clickText('Choose backup and restore', 'button', { exact: true, container: '[role="dialog"]' });
    const exited = await Promise.race([exitPromise.then(() => true), delay(15_000).then(() => false)]);
    assert(exited, 'Electron did not relaunch after staging the selected restore.');
    electronProcess = undefined;
    await reconnectAfterRestore();
    await verifyIsolation();

    const patients = await bridge(`return unwrap(await window.madina.listPatients(${JSON.stringify(fixtures.patientName)}));`);
    assert(patients.some((patient) => patient.fullName === beforeName), 'The pre-backup patient was missing after restore.');
    assert(!patients.some((patient) => patient.fullName === afterName), 'Data created after the backup survived the restore.');
    const dialogTrace = JSON.parse(await readFile(dialogTraceFile, 'utf8'));
    assert(dialogTrace.parentVerified && dialogTrace.openFileOnly, 'The restore file chooser was not correctly parented and constrained.');
    assert(path.resolve(dialogTrace.selectedPath) === path.resolve(backup.filePath), 'The restore flow staged a different backup than the selected fixture.');
  });
}

async function findSandboxElectronPids(sandboxDirectory) {
  if (!sandboxDirectory || process.platform !== 'win32') return [];
  return new Promise((resolve) => {
    const script = `
      $needle = ${JSON.stringify(path.basename(sandboxDirectory))}
      Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($needle) } |
        Select-Object -ExpandProperty ProcessId
    `;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 5_000 }, (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }
      const pids = stdout
        .split(/\r?\n/)
        .map((line) => Number(line.trim()))
        .filter((pid) => Number.isInteger(pid) && pid > 0);
      resolve(pids);
    });
  });
}

async function waitForSandboxProcessesToExit(sandboxDirectory, timeoutMs = 8_000) {
  if (!sandboxDirectory || process.platform !== 'win32') return;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = await findSandboxElectronPids(sandboxDirectory);
    if (pids.length === 0) return;
    await delay(150);
  }
  const remaining = await findSandboxElectronPids(sandboxDirectory);
  for (const pid of remaining) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
  await delay(300);
}

async function cleanup() {
  if (client) {
    try { await client.send('Browser.close', {}, 2_000); } catch {}
    client.close();
    client = undefined;
  }
  if (electronProcess && electronProcess.exitCode === null && !electronProcess.killed) {
    electronProcess.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => electronProcess.once('exit', resolve)),
      delay(3_000),
    ]);
    if (electronProcess.exitCode === null && !electronProcess.killed) electronProcess.kill('SIGKILL');
  }
  await waitForSandboxProcessesToExit(sandbox);
}

async function removeSandboxSafely(sandboxDirectory) {
  if (!sandboxDirectory) return;
  await rm(sandboxDirectory, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
}

let exitCode = 1;
try {
  await access(path.join(projectRoot, 'package.json'));
  if (!skipBuild) await shellCommand(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build:app']);
  await launchElectron();
  await authenticate();
  await verifyIsolation();
  await seedCoreRecords();
  await runScenarios();
  await runOptionalExtendedChecks();
  await runRestoreCheck();
  const failures = results.filter((result) => result.status === 'FAIL');
  exitCode = failures.length === 0 ? 0 : 1;
} catch (error) {
  results.push({ name: 'Harness startup', status: 'FAIL', durationMs: 0, error: error.stack ?? error.message });
  console.error(`FATAL ${error.stack ?? error.message}`);
} finally {
  if (artifactDirectory) {
    await writeFile(path.join(artifactDirectory, 'results.json'), JSON.stringify({ results, rendererDiagnostics }, null, 2));
    if (rendererDiagnostics.length) await writeFile(path.join(artifactDirectory, 'renderer-diagnostics.log'), `${rendererDiagnostics.join('\n')}\n`);
  }
  await cleanup();
  const passed = results.filter((result) => result.status === 'PASS').length;
  const failed = results.filter((result) => result.status === 'FAIL').length;
  console.log(`\nElectron regression: ${passed} passed, ${failed} failed.`);
  if (sandbox) console.log(`Artifacts: ${artifactDirectory}`);
  if (exitCode === 0 && !keepSandbox && sandbox) {
    try {
      await removeSandboxSafely(sandbox);
      console.log('Disposable Electron data removed. Use --keep to retain a successful run.');
    } catch (cleanupError) {
      console.error(`CLEANUP_FAILED ${cleanupError.stack ?? cleanupError.message}`);
      exitCode = 1;
    }
  }
}

process.exitCode = exitCode;
