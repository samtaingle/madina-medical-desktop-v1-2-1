import type { ApiResult } from './types';

export class UiApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly fieldErrors: Record<string, string[]> = {},
  ) {
    super(message);
  }
}

export function unwrap<T>(result: ApiResult<T>): T {
  if (!result.ok) {
    const fieldErrors = result.error.fieldErrors ?? {};
    const firstFieldMessage = Object.values(fieldErrors).flat().find(Boolean);
    const message = firstFieldMessage
      ? `${result.error.message} ${firstFieldMessage}`
      : result.error.message;
    throw new UiApiError(result.error.code, message, fieldErrors);
  }
  return result.data;
}

export function rupeesFromPaise(paise: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(paise / 100);
}

export function paiseFromRupees(value: string): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
}

export function exclusiveTaxPaise(taxablePaise: number, gstBps: number, cessBps: number): number {
  return Math.round((taxablePaise * gstBps) / 10_000)
    + Math.round((taxablePaise * cessBps) / 10_000);
}

export function formatStock(quantityBase: number, unitsPerPack: number, packLabel: string, baseUnit: string): string {
  if (unitsPerPack <= 1) return `${quantityBase} ${baseUnit.toLowerCase()}`;
  const packs = Math.floor(quantityBase / unitsPerPack);
  const loose = quantityBase % unitsPerPack;
  return loose > 0
    ? `${packs} ${packLabel.toLowerCase()} + ${loose} ${baseUnit.toLowerCase()}`
    : `${packs} ${packLabel.toLowerCase()}`;
}

export function formatDate(value: string | null): string {
  if (!value) return '—';
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00`)
    : new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    .format(parsed);
}
