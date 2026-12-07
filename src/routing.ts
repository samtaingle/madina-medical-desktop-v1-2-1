export const PAGE_IDS = [
  'dashboard',
  'billing',
  'medicines',
  'purchases',
  'suppliers',
  'patients',
  'sales',
  'returns',
  'expiry',
  'reports',
  'settings',
] as const;

export type PageId = (typeof PAGE_IDS)[number];

const pageIds = new Set<string>(PAGE_IDS);

export function pageFromHash(hash: string): PageId {
  try {
    const candidate = decodeURIComponent(hash.replace(/^#\/?/, '').trim())
      .toLowerCase()
      .split('/')[0];
    return pageIds.has(candidate) ? candidate as PageId : 'dashboard';
  } catch {
    return 'dashboard';
  }
}

export function hashForPage(page: PageId): string {
  return `#/${page}`;
}

export type ReturnsMode = 'returns' | 'purchaseReturns' | 'adjustments';

export function returnsModeFromHash(hash: string): ReturnsMode {
  try {
    const [, subpage = ''] = decodeURIComponent(hash.replace(/^#\/?/, '').trim())
      .toLowerCase()
      .split('/');
    if (subpage === 'purchase-returns') return 'purchaseReturns';
    if (subpage === 'adjustments') return 'adjustments';
    return 'returns';
  } catch {
    return 'returns';
  }
}

export function hashForReturnsMode(mode: ReturnsMode): string {
  if (mode === 'purchaseReturns') return '#/returns/purchase-returns';
  if (mode === 'adjustments') return '#/returns/adjustments';
  return '#/returns';
}
