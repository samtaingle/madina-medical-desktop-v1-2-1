import { describe, expect, it } from 'vitest';
import { exclusiveTaxPaise, formatDate, formatStock, paiseFromRupees, UiApiError, unwrap } from '../src/lib';

describe('renderer formatting helpers', () => {
  it('rounds exclusive GST and cess separately like the transaction engine', () => {
    expect(exclusiveTaxPaise(8, 1800, 100)).toBe(1);
    expect(exclusiveTaxPaise(10_000, 1800, 100)).toBe(1900);
  });

  it('formats both date-only values and saved UTC timestamps without throwing', () => {
    expect(formatDate('2030-06-30')).toMatch(/2030/);
    expect(formatDate('2026-12-03T08:15:30.000Z')).toMatch(/2026/);
  });

  it('fails closed for a malformed date instead of crashing the renderer', () => {
    expect(formatDate('not-a-date')).toBe('—');
    expect(formatDate(null)).toBe('—');
  });

  it('keeps counter quantity and currency conversions deterministic', () => {
    expect(formatStock(23, 10, 'Strip', 'Tablet')).toBe('2 strip + 3 tablet');
    expect(paiseFromRupees('19.995')).toBe(2000);
  });

  it('retains backend field errors and includes the first useful detail', () => {
    expect(() => unwrap({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Please check the information.',
        fieldErrors: { printerName: ['Select an installed printer.'] },
      },
    })).toThrow('Please check the information. Select an installed printer.');
    try {
      unwrap({ ok: false, error: { code: 'INVALID', message: 'Invalid', fieldErrors: { name: ['Required'] } } });
    } catch (error) {
      expect(error).toBeInstanceOf(UiApiError);
      expect((error as UiApiError).fieldErrors).toEqual({ name: ['Required'] });
    }
  });
});
