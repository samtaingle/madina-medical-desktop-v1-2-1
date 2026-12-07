import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const q = JSON.stringify;
const dialog = '[role="dialog"]';
const catalogFilter = '.toolbar-actions select';

export async function runExtendedChecks({
  client, test, navigate, clickText, clickRowButton, setByLabel, setInContainer,
  setFirstEnabledTableInput, bridge, assert, fixtures, state, sandbox,
}) {
  const waitText = (text, selector = '.content') => client.waitFor(
    'document.querySelector(' + q(selector) + ')?.textContent?.includes(' + q(text) + ')', text,
  );
  const noDialog = () => client.waitFor('!document.querySelector(' + q(dialog) + ')', 'dialog to close');
  const adminTab = (text) => clickText(text, '.admin-nav button');
  const reportRange = q({ dateFrom: fixtures.today, dateTo: fixtures.today });
  async function assertBusyDialog() {
    const selector = '[role="dialog"][aria-busy="true"]';
    await client.waitFor('document.querySelector(' + q(selector) + ')', 'busy operation dialog', 2500, 20);
    const guards = await client.evaluate('(() => {' +
      'const busy = document.querySelector(' + q(selector) + ');' +
      'if (!busy) return false;' +
      'const closeDisabled = busy.querySelector(\'[aria-label="Close dialog"]\').disabled;' +
      'document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));' +
      'const blockedUnload = !window.dispatchEvent(new Event("beforeunload", {cancelable:true}));' +
      'return closeDisabled && blockedUnload && busy.isConnected;' +
      '})()');
    assert(guards, 'An in-flight operation could be dismissed or unloaded.');
  }

  await test('GST and backup numbers can be cleared and hidden invalid settings reveal the correct tab', async () => {
    await navigate('Settings & backup');
    await client.waitFor('document.querySelector(".admin-shell")', 'admin form');
    await adminTab('GST centre');
    const row = '.gst-profile-row:not(.header):not(.new)';
    const gst = 'input[aria-label="GST %"]';
    const cess = 'input[aria-label="Cess %"]';
    await setInContainer(row, gst, 0, '');
    await setInContainer(row, cess, 0, '');
    assert(await client.evaluate(
      '[...document.querySelector(' + q(row) + ').querySelectorAll("input[type=number]")].every(input => input.value === "")',
    ), 'A cleared GST or cess field was reset to zero.');
    await clickText('Discard changes', 'button', { exact: true });
    await clickText('Discard admin changes', 'button', { exact: true, container: dialog });
    await noDialog();
    await adminTab('Operations');
    await setByLabel('Backup copies retained', '');
    assert(await client.evaluate('document.querySelector(".admin-section input[type=number]").value === ""'),
      'A cleared backup retention field was reset to zero.');
    await adminTab('Business');
    await clickText('Save admin settings', 'button', { exact: true });
    await waitText('whole number between 7 and 365', '.admin-content [role="alert"]');
    assert(await client.evaluate('document.querySelector(".admin-nav [aria-selected=true]").textContent.includes("Operations")'),
      'Invalid hidden retention field did not open Operations.');
    await setByLabel('Backup copies retained', '31');
    await clickText('Save admin settings', 'button', { exact: true });
    await client.waitFor('!document.querySelector(".admin-shell").hasAttribute("data-unsaved-work")', 'saved retention');
    const current = await bridge('return unwrap(await window.madina.getSettings())');
    assert(current.backupRetentionCount === 31, 'The corrected backup setting was not persisted.');
  });

  await test('PIN change gives a clear length error without exposing a regex', async () => {
    await navigate('Settings & backup');
    await adminTab('Security');
    await setByLabel('Current PIN', '123');
    await setByLabel('New PIN', '731731');
    await setByLabel('Confirm new PIN', '731731');
    await clickText('Change owner PIN', 'button', { exact: true });
    await waitText('must each contain 6 to 12 digits', '.admin-content [role="alert"]');
    await clickText('Lock', 'button', { exact: true });
    await client.waitFor('document.querySelector(".auth-card")', 'owner unlock form');
    await setByLabel('Owner PIN', '222111');
    await client.evaluate('(() => { const form = document.querySelector(".auth-form"); form.requestSubmit(); form.requestSubmit(); })()');
    await waitText('4 attempts remain', '.auth-form');
    await setByLabel('Owner PIN', fixtures.pin);
    await clickText('Unlock Madina Medical', 'button', { exact: true });
    await client.waitFor('document.querySelector("nav[aria-label=\\"Main workspace\\"]")', 'unlocked workspace');
  });

  await test('the patient form rejects spaces and removes a disabled reminder from saved data', async () => {
    await navigate('Patients');
    await clickText('Add patient', 'button', { exact: true });
    await setByLabel('Patient name', '   ');
    await clickText('Add patient', 'button', { exact: true, container: dialog });
    await waitText('Enter the patient’s full name', dialog);
    const name = fixtures.patientName + ' Reminder QA';
    await setByLabel('Patient name', name);
    const reminder = 'label.credit-reminder-toggle input';
    await client.evaluate('document.querySelector(' + q(reminder) + ').click()');
    await setByLabel('Reminder date', fixtures.tomorrow);
    await setByLabel('Reminder note', 'An existing note');
    await clickText('Add patient', 'button', { exact: true, container: dialog });
    await noDialog();
    await waitText(name);
    await clickRowButton(name, 'Edit');
    await client.evaluate('document.querySelector(' + q(reminder) + ').click()');
    await clickText('Save changes', 'button', { exact: true, container: dialog });
    await noDialog();
    const row = await bridge('return unwrap(await window.madina.listPatients(' + q(name) + '))[0]');
    assert(!row.outstandingReminderEnabled && !row.outstandingReminderDate && !row.outstandingReminderNote,
      'A disabled reminder still had a date or note in SQLite.');
    const dateText = await client.evaluate(
      '[...document.querySelectorAll("tr")].find(row => row.textContent.includes(' + q(name) + ')).cells[5].textContent',
    );
    assert(/[A-Za-z]{3}/.test(dateText), 'The added date does not use an abbreviated month.');
  });

  await test('workspace search limits pasted input before it reaches the backend', async () => {
    for (const page of ['Sales history', 'Suppliers', 'Purchases', 'Returns & stock', 'Expiry', 'Medicines & stock', 'Patients']) {
      await navigate(page);
      await client.waitFor('document.querySelector(".page-toolbar .search-box input")', page + ' search');
      await client.evaluate('document.querySelector(".page-toolbar .search-box input").focus()');
      await client.send('Input.insertText', { text: 'x'.repeat(125) });
      const length = await client.evaluate('document.querySelector(".page-toolbar .search-box input").value.length');
      assert(length === 100, page + ' accepted ' + length + ' search characters.');
      await setInContainer('.page-toolbar .search-box', 'input', 0, '');
    }
  });

  await test('stock and supplier forms reject whitespace-only required details', async () => {
    await navigate('Suppliers');
    await clickText('Add supplier', 'button', { exact: true });
    await setByLabel('Supplier name', '  ');
    await clickText('Add supplier', 'button', { exact: true, container: dialog });
    await waitText('Enter a supplier name', dialog);
    await client.evaluate('document.querySelector(' + q(dialog + ' [aria-label="Close dialog"]') + ').click()');
    await noDialog();
    await navigate('Medicines & stock');
    await waitText(fixtures.medicineName);
    await clickRowButton(fixtures.medicineName, 'Receive');
    await setByLabel('Batch number', '   ');
    await setByLabel('Expiry precision', 'DAY', 'select');
    await setByLabel('Expiry date', fixtures.expiryDate);
    await setByLabel('Number of strips', '1');
    await setByLabel('Purchase price / pack', '100');
    await setByLabel('Selling price / pack', '120');
    await setByLabel('MRP / pack', '125');
    await clickText('Receive stock', 'button', { exact: true, container: dialog });
    await waitText('Enter a batch number.', dialog);
    await client.evaluate('document.querySelector(' + q(dialog + ' [aria-label="Close dialog"]') + ').click()');
    await noDialog();
  });

  await test('purchase editor keeps selections and validates invoice, price and unclassified tax', async () => {
    await navigate('Purchases');
    await client.waitFor('!Array.from(document.querySelectorAll("button")).find(button => button.textContent.includes("Record purchase"))?.disabled', 'purchase action ready');
    await clickText('Record purchase', 'button', { exact: true });
    await waitText('Record purchase invoice', dialog);
    await setByLabel('Supplier', state.supplier.id, 'select');
    await setByLabel('Medicine', state.medicine.id, 'select');
    assert(await client.evaluate('Array.from(document.querySelectorAll(".purchase-form select")).slice(0,2).every(select => !select.disabled && select.value)'),
      'Selecting a supplier or medicine cleared or disabled it.');
    await setByLabel('Supplier invoice number', '    ');
    await setByLabel('Batch number', 'E2E-PAID-PRICE');
    await setByLabel('Expiry date', fixtures.expiryDate);
    await setByLabel('Purchased packs', '1');
    await setByLabel('Purchase price / pack', '0');
    await setByLabel('Selling price / pack', '120');
    await setByLabel('MRP / pack', '125');
    await clickText('Add batch line', 'button', { exact: true, container: dialog });
    await waitText('purchase price greater than zero', dialog);
    await setByLabel('Purchase price / pack', '100');
    await setByLabel('Purchase GST rate', '5');
    await clickText('Add batch line', 'button', { exact: true, container: dialog });
    await waitText('Add a valid supplier GSTIN', dialog);
    await setByLabel('Purchase GST rate', '');
    await clickText('Add batch line', 'button', { exact: true, container: dialog });
    await waitText('E2E-PAID-PRICE', dialog);
    await clickText('Post purchase and receive stock', 'button', { exact: true, container: dialog });
    await waitText('Enter the supplier invoice number', dialog);
    await clickText('Cancel', 'button', { exact: true, container: dialog });
    await clickText('Discard draft', 'button', { exact: true });
    await noDialog();
  });

  await test('Back resets the catalogue listing after an Overview filter link', async () => {
    await navigate('Overview');
    await clickText('low-stock medicines', 'button');
    await client.waitFor('document.querySelector(' + q(catalogFilter) + ')?.value === "LOW"', 'Overview low-stock link');
    await navigate('Sales history');
    await client.evaluate('window.history.back()');
    await client.waitFor('document.querySelector(".topbar h1")?.textContent === "Medicines & stock"', 'Back to catalogue');
    await client.waitFor('document.querySelector(' + q(catalogFilter) + ')?.value === "ALL"', 'reset medicine filter');
  });

  await test('return editing preserves the selected refund method and hides fully returned bills', async () => {
    const returnedId = state.invoice.id;
    const remaining = await bridge('return unwrap(await window.madina.listSales({ query: ' + q(state.invoice.invoiceNumber) + ', returnableOnly: true })).some(item => item.id === ' + returnedId + ')');
    assert(!remaining, 'The fully returned invoice is still in the returnable list.');
    const bill = await bridge(
      'const batch = unwrap(await window.madina.searchSaleableBatches(' + q(fixtures.batchNumber) + '))[0];' +
      'return unwrap(await window.madina.postSale({ requestId: crypto.randomUUID(), paymentMethod: "CASH", discountPaise: 0, lines: [{ medicineId: batch.medicineId, batchId: batch.batchId, quantityBase: 2 }] }));',
    );
    await navigate('Returns & stock');
    await clickText('Sales returns', '.segmented-control button');
    await waitText(bill.invoiceNumber);
    await clickRowButton(bill.invoiceNumber, 'Return items');
    await waitText('Process sales return', dialog);
    await client.waitFor('document.querySelector(' + q(dialog + ' input.table-input') + ')', 'return inputs');
    await setFirstEnabledTableInput('1');
    await setByLabel('Customer refund method', 'UPI', 'select');
    await setFirstEnabledTableInput('');
    await setFirstEnabledTableInput('1');
    await client.waitFor('Array.from(document.querySelectorAll("[role=dialog] select")).some(select => select.value === "UPI")',
      'chosen refund method after clearing quantity');
    await setFirstEnabledTableInput('3');
    await waitText('2 remaining', dialog);
    await setFirstEnabledTableInput('1');
    await setByLabel('Return reason', 'E2E return close guard');
    await clickText('Post return', 'button', { exact: true, container: dialog });
    await assertBusyDialog();
    await noDialog();
  });

  await test('expiry displays one remaining day with singular wording', async () => {
    await bridge('return unwrap(await window.madina.receiveStock({ requestId: crypto.randomUUID(), medicineId: ' +
      state.medicine.id + ', batchNumber: "E2E-EXPIRY-TOMORROW", expiryDate: ' + q(fixtures.tomorrow) +
      ', expiryPrecision: "DAY", packs: 1, looseUnits: 0, purchasePricePaisePerPack: 10000, sellingPricePaisePerPack: 12000, mrpPaisePerPack: 12500, reason: "Regression fixture" }));');
    await navigate('Expiry');
    await waitText('E2E-EXPIRY-TOMORROW');
    assert(await client.evaluate('[...document.querySelectorAll("tr")].some(row => row.textContent.includes("E2E-EXPIRY-TOMORROW") && row.cells[6]?.textContent.trim() === "1 day")'),
      'Tomorrow expiry had an incorrect status label.');
  });

  await test('supplier return and stock correction validate required references and reasons', async () => {
    await navigate('Returns & stock');
    await clickText('Supplier returns', '.segmented-control button');
    await waitText(fixtures.supplierInvoiceNumber);
    await clickRowButton(fixtures.supplierInvoiceNumber, 'Return stock');
    await client.waitFor('document.querySelector("[role=dialog] input.table-input")', 'supplier return inputs');
    await setFirstEnabledTableInput('1');
    await setByLabel('Supplier credit note', '   ');
    await setByLabel('Reason', '   ');
    await clickText('Post supplier return', 'button', { exact: true, container: dialog });
    await waitText('at least 3 characters', dialog);
    await setByLabel('Reason', 'E2E returns verification');
    await clickText('Post supplier return', 'button', { exact: true, container: dialog });
    await waitText('Enter the supplier credit note number', dialog);
    await client.evaluate('document.querySelector(' + q(dialog + ' [aria-label="Close dialog"]') + ').click()');
    await noDialog();
    await clickText('Stock corrections', '.segmented-control button');
    await waitText('E2E-EXPIRY-TOMORROW');
    await clickRowButton('E2E-EXPIRY-TOMORROW', 'Correct');
    await setByLabel('Reason', '   ');
    await clickText('Post correction', 'button', { exact: true, container: dialog });
    await waitText('Enter a correction reason', dialog);
    await setByLabel('Reason', 'E2E quarantine correction verified');
    await clickText('Post correction', 'button', { exact: true, container: dialog });
    await assertBusyDialog();
    await noDialog();
    await waitText('E2E quarantine correction verified');
  });

  await test('the production bridge preserves stock value, quarantine history and real purchase prices', async () => {
    const result = await bridge(
      'const supplierId = ' + state.supplier.id + ', medicineId = ' + state.medicine.id + ';' +
      'const date = ' + q(fixtures.today) + ', expiryDate = ' + q(fixtures.expiryDate) + ';' +
      'const post = async (number,batchNumber,purchasedPacks,freePacks,purchasePricePaisePerPack,gstBps = 0,cessBps = 0) =>' +
      'window.madina.postPurchase({ supplierId, requestId: crypto.randomUUID(), supplierInvoiceNumber: number, invoiceDate: date,' +
      'lines: [{medicineId,batchNumber,expiryDate,purchasedPacks,freePacks,purchasedLooseUnits:0,purchasePricePaisePerPack,' +
      'sellingPricePaisePerPack:12000,mrpPaisePerPack:12500,gstBps,cessBps}] });' +
      'const expensive = unwrap(await post("E2E-VALUATION-01","E2E-VALUATION",10,0,10000));' +
      'const line = expensive.lines[0];' +
      'unwrap(await post("E2E-VALUATION-02","E2E-VALUATION",10,0,2000));' +
      'unwrap(await window.madina.postSale({requestId:crypto.randomUUID(),paymentMethod:"CASH",discountPaise:0,lines:[{medicineId,batchId:line.batchId,quantityBase:140}]}));' +
      'const before = unwrap(await window.madina.getOperationalReport(' + reportRange + ')).stock.find(item=>item.medicineId===medicineId).stockValuePaise;' +
      'const returned = unwrap(await window.madina.postPurchaseReturn({requestId:crypto.randomUUID(),purchaseId:expensive.id,settlementMethod:"BANK",reason:"Regression return",lines:[{purchaseInvoiceLineId:line.id,paidQuantityBase:50,freeQuantityBase:0,stockSource:"SALEABLE"}]}));' +
      'const afterReturn = unwrap(await window.madina.getOperationalReport(' + reportRange + ')).stock.find(item=>item.medicineId===medicineId).stockValuePaise;' +
      'const purchase = unwrap(await post("E2E-QUARANTINE-01","E2E-QUARANTINE",10,0,10000));' +
      'const batchId = purchase.lines[0].batchId;' +
      'unwrap(await window.madina.postStockAdjustment({requestId:crypto.randomUUID(),batchId,adjustmentType:"QUARANTINE",quantityBase:2,reason:"Regression quarantine"}));' +
      'unwrap(await post("E2E-QUARANTINE-02","E2E-QUARANTINE",0,1,0));' +
      'const stock = unwrap(await window.madina.listBatches(medicineId)).find(batch=>batch.id===batchId);' +
      'const receipt = unwrap(await window.madina.getOperationalReport(' + reportRange + ')).movements.find(row=>row.reason.includes("E2E-QUARANTINE-02"));' +
      'const invalidTax = await post("E2E-TAX-UNCLASSIFIED","E2E-TAX-UNCLASSIFIED",1,0,10000,500);' +
      'const invalidCess = await post("E2E-CESS-UNCLASSIFIED","E2E-CESS-UNCLASSIFIED",1,0,10000,0,100);' +
      'const invalidPrice = await post("E2E-PRICE-ZERO","E2E-PRICE-ZERO",1,0,0);' +
      'return {before,afterReturn,returned,stock,receipt,invalidTax,invalidCess,invalidPrice};',
    );
    assert(result.before - result.afterReturn === 30_000 && result.returned.totalReturnPaise === 50_000,
      'Supplier credit and current inventory valuation did not reconcile.');
    assert(result.stock.purchasePricePaisePerPack === 10_000, 'A free receipt replaced the previous paid rate.');
    assert(result.receipt.quarantineBalanceBase === 2, 'Receipt movement did not retain the quarantine balance.');
    assert(!result.invalidTax.ok && !result.invalidCess.ok && !result.invalidPrice.ok,
      'Unclassifiable tax or a zero-priced paid purchase was accepted.');
  });

  await test('unavailable printers are rejected and invoice printing guards dismissal', async () => {
    const printerName = 'E2E disconnected receipt printer';
    const Database = require('better-sqlite3');
    const database = new Database(path.join(sandbox, 'user-data', 'madina-medical.sqlite3'), { fileMustExist: true });
    try {
      const put = database.prepare('UPDATE app_settings SET value = ? WHERE key = ?');
      database.transaction(() => {
        put.run('DIRECT', 'printer_mode');
        put.run(printerName, 'printer_name');
      })();
    } finally { database.close(); }
    await clickText('Lock', 'button', { exact: true });
    await client.waitFor('document.querySelector(".auth-card")', 'lock before reopening cached settings');
    await setByLabel('Owner PIN', fixtures.pin);
    await clickText('Unlock Madina Medical', 'button', { exact: true });
    await client.waitFor('document.querySelector("nav[aria-label=\\"Main workspace\\"]")', 'unlocked workspace');
    await navigate('Settings & backup');
    await client.waitFor('document.querySelector(".admin-shell")', 'admin form');
    await adminTab('Bill designer');
    await waitText(printerName + ' — unavailable', '.bill-designer-grid');
    await clickText('Save admin settings', 'button', { exact: true });
    await waitText('selected printer is no longer available', '.admin-content [role="alert"]');
    const print = await bridge('const settings = unwrap(await window.madina.getSettings()); return await window.madina.testPrinter(settings);');
    assert(!print.ok && print.error.code === 'PRINTER_UNAVAILABLE', 'Direct calibration sent a job to a missing printer.');
    await navigate('New bill');
    await setInContainer('.billing-search', 'input', 0, fixtures.batchNumber);
    await client.waitFor('document.querySelector(".sale-search-results button[role=option]")', 'stock in billing search');
    await clickText(fixtures.medicineName, 'button[role="option"]', { container: '.sale-search-results' });
    await client.waitFor('Array.from(document.querySelectorAll(".checkout-actions button")).some(button => button.textContent.includes("Save without printing") && !button.disabled)', 'ready sale');
    await clickText('Save without printing', 'button', { exact: true });
    await waitText('Sale completed', dialog);
    await clickText('Print invoice', 'button', { exact: true, container: dialog });
    await assertBusyDialog();
    await waitText('selected printer is no longer available', '.toast.error');
    await clickText('New bill', 'button', { exact: true, container: dialog });
    await noDialog();
    await navigate('Settings & backup');
    await adminTab('Bill designer');
    await clickText('Refresh printers', 'button', { exact: true });
    await setByLabel('Print mode', 'SYSTEM_DIALOG', 'select');
    await clickText('Save admin settings', 'button', { exact: true });
    await client.waitFor('!document.querySelector(".admin-shell").hasAttribute("data-unsaved-work")', 'system print mode save');
  });

  await test('billing UI supports instant barcode Enter, draft quantity edits, keyboard nav, credit toggle reset, negative validation, and Ctrl+Shift+Enter focus return', async () => {
    const testBarcode = '8909991112223';
    const medInfo = await bridge(
      'const created = unwrap(await window.madina.createMedicine({' +
      '  name: "E2E Barcode Med", genericName: "Test", manufacturer: "QA Lab", strength: "500 mg",' +
      '  dosageForm: "Tablet", scheduleCategory: "GENERAL", baseUnit: "Tablet", packLabel: "Strip",' +
      '  unitsPerPack: 10, barcode: ' + q(testBarcode) + ', hsnCode: "", reorderLevelBase: 5, rackLocation: ""' +
      '}));' +
      'unwrap(await window.madina.receiveStock({' +
      '  requestId: crypto.randomUUID(), medicineId: created.id, batchNumber: "E2E-BAR-1",' +
      '  expiryDate: ' + q(fixtures.expiryDate) + ', packs: 2, looseUnits: 0,' +
      '  purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 10000, mrpPaisePerPack: 12000, reason: ""' +
      '}));' +
      'return unwrap(await window.madina.searchSaleableBatches(' + q(testBarcode) + '))[0];',
    );
    assert(medInfo && medInfo.barcode === testBarcode, 'Saleable batch search did not expose the medicine barcode.');

    await navigate('New bill');
    await client.waitFor('document.querySelector(".billing-search input")', 'billing search input');

    // Immediate barcode Enter bypasses debounce and adds a pack to the cart without double-adding
    await setInContainer('.billing-search', 'input', 0, testBarcode);
    await client.evaluate(
      'document.querySelector(".billing-search input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))',
    );
    await client.waitFor('document.querySelectorAll(".cart-scroll tbody tr").length === 1', 'instant barcode add');

    // Clearing quantity input stays empty while typing and commits cleanly via stepper
    await setInContainer('.quantity-control', 'input', 0, '');
    assert(await client.evaluate('document.querySelector(".quantity-control input").value === ""'),
      'Clearing the billing quantity input snapped back to 1 instead of staying editable.');
    await setInContainer('.quantity-control', 'input', 0, '2');
    await client.evaluate('document.querySelector(".quantity-control input").blur()');
    await client.waitFor('document.querySelector(".quantity-control input").value === "2"', 'committed quantity 2');
    await client.evaluate('document.querySelectorAll(".qty-step")[1].click()');
    await client.waitFor('document.querySelector(".quantity-control input").value === "3"', 'stepped quantity to 3');

    // Negative discount is rejected cleanly without saving
    await setByLabel('Discount', '-5');
    await clickText('Save without printing', 'button', { exact: true });
    await waitText('Discount must be zero or a positive amount', '.checkout-panel .form-error');
    await setByLabel('Discount', '0');

    // Switching to CREDIT shows disabled '0' and toggling back to CASH clears stale amountReceived
    await setByLabel('Amount received now', '10');
    await setByLabel('Payment label', 'CREDIT', 'select');
    assert(await client.evaluate(
      '(() => { const input = Array.from(document.querySelectorAll(".checkout-fields label")).find(l => l.textContent.includes("Amount received now")).querySelector("input"); return input.disabled && input.value === "0"; })()',
    ), 'CREDIT did not lock Amount received to 0.');
    await setByLabel('Payment label', 'CASH', 'select');
    assert(await client.evaluate(
      'Array.from(document.querySelectorAll(".checkout-fields label")).find(l => l.textContent.includes("Amount received now")).querySelector("input").value === ""',
    ), 'Toggling from CREDIT back to CASH retained a stale Amount received value.');

    // Patient picker supports keyboard ArrowDown + Enter selection
    await client.evaluate('(() => {' +
      'const input = document.querySelector(".patient-picker-input input");' +
      'input.focus();' +
      'input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));' +
    '})()');
    await client.waitFor('document.querySelector(".patient-picker-menu")', 'patient picker menu');
    await client.evaluate(
      'document.querySelector(".patient-picker-input input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))',
    );
    await client.waitFor('!document.querySelector(".patient-picker-menu")', 'patient picked via Enter');

    // Ctrl+Shift+Enter saves without printing and closing modal returns focus to search input
    await client.evaluate(
      'window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))',
    );
    await waitText('Sale completed', dialog);
    await clickText('New bill', 'button', { exact: true, container: dialog });
    await noDialog();
    await client.waitFor('document.activeElement === document.querySelector(".billing-search input")', 'focus returned to billing search');
  });

  await test('security hardening blocks locked IPC, stores backups outside Documents, displays lockout countdown, and preserves drafts on auto-lock', async () => {
    const backupList = await bridge('return unwrap(await window.madina.listBackups());');
    const resolvedDocuments = path.resolve(path.join(sandbox, 'documents'));
    assert(!path.resolve(backupList.directory).startsWith(resolvedDocuments),
      'Default backup directory still pointed inside Documents/OneDrive instead of local userData.');
    assert(!backupList.cloudSyncedWarning, 'Local userData backup folder should not be flagged as cloud-synced.');

    const createdBackup = await bridge('return unwrap(await window.madina.createBackup());');
    if (backupList.dpapiProtected) {
      assert(createdBackup.encrypted && createdBackup.fileName.endsWith('.mbak'),
        'DPAPI-protected desktop backup did not produce an encrypted .mbak file.');
    }

    // Export modal passphrase validation & F-10 backup health UI
    assert(backupList.health && backupList.health.offDeviceExportAvailable === false,
      'Backup health summary should separate missing off-device export from local backups.');
    await navigate('Settings & backup');
    await adminTab('Operations');
    await waitText('Local backup availability', '.admin-content');
    await waitText('Off-device USB backup availability', '.admin-content');
    await waitText('Recovery checklist', '.admin-content');
    await clickText('Export to USB / folder', 'button', { exact: true });
    await waitText('Export portable backup', dialog);
    await setByLabel('Backup passphrase (min 8 characters)', 'short');
    await setByLabel('Confirm passphrase', 'short');
    await clickText('Choose destination & export', 'button', { exact: true, container: dialog });
    await waitText('at least 8 characters', dialog);
    await clickText('Cancel', 'button', { exact: true, container: dialog });
    await noDialog();

    // Idle timeout persistence under Security tab (F-11: 2m, 3m, 5m presets)
    await adminTab('Security');
    await setByLabel('Auto-lock after inactivity', '2', 'select');
    await clickText('Save admin settings', 'button', { exact: true });
    await client.waitFor('!document.querySelector(".admin-shell").hasAttribute("data-unsaved-work")', '2m idle timeout saved');
    let savedSettings = await bridge('return unwrap(await window.madina.getSettings());');
    assert(savedSettings.idleLockMinutes === 2, '2-minute idle lock preset did not persist.');

    await setByLabel('Auto-lock after inactivity', '3', 'select');
    await clickText('Save admin settings', 'button', { exact: true });
    await client.waitFor('!document.querySelector(".admin-shell").hasAttribute("data-unsaved-work")', '3m idle timeout saved');
    savedSettings = await bridge('return unwrap(await window.madina.getSettings());');
    assert(savedSettings.idleLockMinutes === 3, '3-minute idle lock preset did not persist.');

    await setByLabel('Auto-lock after inactivity', '5', 'select');
    await clickText('Save admin settings', 'button', { exact: true });
    await client.waitFor('!document.querySelector(".admin-shell").hasAttribute("data-unsaved-work")', 'idle timeout saved');
    savedSettings = await bridge('return unwrap(await window.madina.getSettings());');
    assert(savedSettings.idleLockMinutes === 5, 'Idle lock timeout setting did not persist.');

    // Manual Lock guards unsaved billing drafts without discarding them; clearing allows locking cleanly
    await navigate('New bill');
    await setInContainer('.billing-search', 'input', 0, fixtures.batchNumber);
    await client.waitFor('document.querySelector(".sale-search-results button[role=option]")', 'stock in billing search for lock test');
    await clickText(fixtures.medicineName, 'button[role="option"]', { container: '.sale-search-results' });
    await setByLabel('Bill note', 'STAGE2-DRAFT-CHECK', 'textarea');
    await clickText('Lock', 'button', { exact: true });
    await waitText('Finish the current bill or save admin changes before locking the app.', '.toast.error');
    await client.waitFor('Boolean(document.querySelector("button[aria-label=\\"Remove item\\"]"))', 'cart item kept when lock refused');
    await client.evaluate('document.querySelector("button[aria-label=\\"Remove item\\"]")?.click()');
    await setByLabel('Bill note', '', 'textarea');
    await clickText('Lock', 'button', { exact: true });
    await client.waitFor('document.querySelector(".auth-card")', 'lock screen');
    const lockedCall = await bridge('return await window.madina.getDashboardSummary();');
    assert(!lockedCall.ok && lockedCall.error.code === 'AUTH_REQUIRED',
      'Business IPC succeeded while application was locked.');

    const Database = require('better-sqlite3');
    const database = new Database(path.join(sandbox, 'user-data', 'madina-medical.sqlite3'), { fileMustExist: true });
    try {
      const soon = new Date(Date.now() + 2500).toISOString();
      database.prepare('UPDATE owner_credentials SET locked_until_utc = ? WHERE id = 1').run(soon);
    } finally {
      database.close();
    }
    await client.evaluate('window.location.reload()');
    await client.waitFor('document.querySelector(".auth-card")', 'auth card after reload');
    await waitText('Try again in', '.auth-form');
    assert(await client.evaluate('document.querySelector(".auth-submit").disabled === true'),
      'Unlock submit button stayed enabled during an active lockout.');
    await client.waitFor('document.querySelector(".auth-submit").disabled === false', 'lockout countdown expiry', 6000);
    await setByLabel('Owner PIN', fixtures.pin);
    await clickText('Unlock Madina Medical', 'button', { exact: true });
    await client.waitFor('document.querySelector("nav[aria-label=\\"Main workspace\\"]")', 'workspace unlocked after countdown');
  });
}
