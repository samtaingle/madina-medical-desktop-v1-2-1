function localIsoDate(offsetDays = 0) {
  const value = new Date();
  value.setDate(value.getDate() + offsetDays);
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function makeFixtures() {
  const suffix = `${process.pid}-${Date.now().toString(36)}`;
  return {
    ownerName: 'Electron Regression Owner',
    pin: '246810',
    supplierName: `E2E Supplier ${suffix}`,
    supplierInvoiceNumber: `E2E-PI-${suffix}`,
    supplierCreditNoteNumber: `E2E-CN-${suffix}`,
    medicineName: `E2E Purchase Medicine ${suffix}`,
    renamedMedicineName: `E2E Renamed Medicine ${suffix}`,
    patientName: `E2E Patient ${suffix}`,
    batchNumber: `E2E-BATCH-${suffix}`,
    purchaseDate: localIsoDate(),
    expiryDate: localIsoDate(730),
    tomorrow: localIsoDate(1),
    today: localIsoDate(),
    salesReturnReason: `Sealed customer return ${suffix}`,
    supplierReturnReason: `Supplier quality return ${suffix}`,
  };
}
