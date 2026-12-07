export const INDIAN_GST_STATES = [
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'],
  ['04', 'Chandigarh'], ['05', 'Uttarakhand'], ['06', 'Haryana'], ['07', 'Delhi'],
  ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'], ['11', 'Sikkim'],
  ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'],
  ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'],
  ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'],
  ['24', 'Gujarat'], ['26', 'Dadra and Nagar Haveli and Daman and Diu'],
  ['27', 'Maharashtra'], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'],
  ['32', 'Kerala'], ['33', 'Tamil Nadu'], ['34', 'Puducherry'],
  ['35', 'Andaman and Nicobar Islands'], ['36', 'Telangana'], ['37', 'Andhra Pradesh'],
  ['38', 'Ladakh'], ['97', 'Other Territory'], ['99', 'Centre Jurisdiction'],
] as const;

export type GstTaxCategory = 'UNSET' | 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
export type GstPriceBasis = 'INCLUSIVE' | 'EXCLUSIVE';
export type GstSupplyType = 'NONE' | 'INTRA_STATE' | 'INTER_STATE' | 'INTRA_UT';

const STATE_NAMES = new Map<string, string>(INDIAN_GST_STATES);
const GSTIN_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const UNION_TERRITORIES_WITHOUT_LEGISLATURE = new Set(['04', '26', '31', '35', '38']);

export function gstStateName(code: string): string {
  return STATE_NAMES.get(code) ?? '';
}

export function isKnownGstStateCode(code: string): boolean {
  return STATE_NAMES.has(code);
}

export function normalizeGstin(value = ''): string {
  return value.trim().toUpperCase();
}

export function gstinCheckDigit(firstFourteenCharacters: string): string {
  const source = normalizeGstin(firstFourteenCharacters);
  if (!/^[0-9A-Z]{14}$/.test(source)) return '';
  let sum = 0;
  for (let index = 0; index < source.length; index += 1) {
    const value = GSTIN_CHARSET.indexOf(source[index]);
    const product = value * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARSET[(36 - (sum % 36)) % 36];
}

export function validateGstin(value: string): {
  valid: boolean;
  normalized: string;
  stateCode: string;
  stateName: string;
  error: string;
} {
  const normalized = normalizeGstin(value);
  const stateCode = normalized.slice(0, 2);
  const stateName = gstStateName(stateCode);
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(normalized)) {
    return { valid: false, normalized, stateCode, stateName, error: 'Enter a valid 15-character GSTIN in the official format.' };
  }
  if (!stateName) {
    return { valid: false, normalized, stateCode, stateName, error: 'GSTIN contains an unknown state code.' };
  }
  if (gstinCheckDigit(normalized.slice(0, 14)) !== normalized[14]) {
    return { valid: false, normalized, stateCode, stateName, error: 'GSTIN checksum is invalid.' };
  }
  return { valid: true, normalized, stateCode, stateName, error: '' };
}

export function gstSupplyType(supplierStateCode: string, placeOfSupplyStateCode: string): GstSupplyType {
  if (!isKnownGstStateCode(supplierStateCode) || !isKnownGstStateCode(placeOfSupplyStateCode)) {
    return 'NONE';
  }
  if (supplierStateCode !== placeOfSupplyStateCode) return 'INTER_STATE';
  return UNION_TERRITORIES_WITHOUT_LEGISLATURE.has(supplierStateCode) ? 'INTRA_UT' : 'INTRA_STATE';
}

export type GstLineCalculation = {
  grossPaise: number;
  discountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  cessPaise: number;
  taxPaise: number;
  totalPaise: number;
};

export type OddSplitPreference = 'CGST' | 'SGST';

export function splitGstIntoComponents(
  gstPaise: number,
  supplyType: GstSupplyType,
  oddSplitPreference: OddSplitPreference = 'CGST',
): { cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number } {
  const safeGst = Math.max(0, Math.round(gstPaise));
  if (supplyType === 'INTER_STATE') {
    return { cgstPaise: 0, sgstPaise: 0, utgstPaise: 0, igstPaise: safeGst };
  }
  const half = oddSplitPreference === 'CGST' ? Math.ceil(safeGst / 2) : Math.floor(safeGst / 2);
  const remainder = safeGst - half;
  if (supplyType === 'INTRA_UT') {
    return { cgstPaise: half, sgstPaise: 0, utgstPaise: remainder, igstPaise: 0 };
  }
  if (supplyType === 'INTRA_STATE') {
    return { cgstPaise: half, sgstPaise: remainder, utgstPaise: 0, igstPaise: 0 };
  }
  return { cgstPaise: 0, sgstPaise: 0, utgstPaise: 0, igstPaise: 0 };
}

export function calculateGstLine(input: {
  grossPaise: number;
  discountPaise: number;
  category: GstTaxCategory;
  gstBps: number;
  cessBps: number;
  priceBasis: GstPriceBasis;
  supplyType: GstSupplyType;
  oddSplitPreference?: OddSplitPreference;
}): GstLineCalculation {
  const grossPaise = Math.max(0, Math.round(input.grossPaise));
  const discountPaise = Math.max(0, Math.min(Math.round(input.discountPaise), grossPaise));
  const amountAfterDiscount = grossPaise - discountPaise;
  const taxableCategory = input.category === 'TAXABLE';
  const gstBps = taxableCategory ? Math.max(0, Math.round(input.gstBps)) : 0;
  const cessBps = taxableCategory ? Math.max(0, Math.round(input.cessBps)) : 0;

  let taxablePaise = !taxableCategory
    ? 0
    : input.priceBasis === 'INCLUSIVE' && (gstBps + cessBps) > 0
      ? Math.round((amountAfterDiscount * 10_000) / (10_000 + gstBps + cessBps))
      : amountAfterDiscount;

  let gstPaise: number;
  let cessPaise: number;
  if (!taxableCategory || input.supplyType === 'NONE') {
    gstPaise = 0;
    cessPaise = 0;
  } else if (input.priceBasis === 'INCLUSIVE') {
    cessPaise = Math.max(
      0,
      Math.min(amountAfterDiscount - taxablePaise, Math.round((taxablePaise * cessBps) / 10_000)),
    );
    if (gstBps === 0) {
      gstPaise = 0;
      taxablePaise = amountAfterDiscount - cessPaise;
    } else {
      gstPaise = Math.max(0, amountAfterDiscount - taxablePaise - cessPaise);
      if (taxablePaise + gstPaise + cessPaise !== amountAfterDiscount) {
        taxablePaise = amountAfterDiscount - gstPaise - cessPaise;
      }
    }
  } else {
    gstPaise = Math.round((taxablePaise * gstBps) / 10_000);
    cessPaise = Math.round((taxablePaise * cessBps) / 10_000);
  }

  const { cgstPaise, sgstPaise, utgstPaise, igstPaise } = splitGstIntoComponents(
    gstPaise,
    input.supplyType,
    input.oddSplitPreference ?? 'CGST',
  );
  const taxPaise = cgstPaise + sgstPaise + utgstPaise + igstPaise + cessPaise;
  const totalPaise = input.priceBasis === 'INCLUSIVE' || !taxableCategory
    ? amountAfterDiscount
    : taxablePaise + taxPaise;

  return {
    grossPaise,
    discountPaise,
    taxablePaise,
    cgstPaise,
    sgstPaise,
    utgstPaise,
    igstPaise,
    cessPaise,
    taxPaise,
    totalPaise,
  };
}
