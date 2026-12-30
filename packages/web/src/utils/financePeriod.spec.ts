import { describe, it, expect } from 'vitest';
import { currentFinanceMonth, resolveFinancePeriod, withFinancePeriod } from './financePeriod';

describe('financePeriod helpers', () => {
  it('returns current month in YYYY-MM format', () => {
    expect(currentFinanceMonth()).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
  });

  it('resolves valid YYYY-MM period and falls back for invalid inputs', () => {
    const cur = currentFinanceMonth();
    expect(resolveFinancePeriod('2026-08')).toBe('2026-08');
    expect(resolveFinancePeriod('2026-13')).toBe(cur);
    expect(resolveFinancePeriod('invalid')).toBe(cur);
    expect(resolveFinancePeriod(undefined)).toBe(cur);
  });

  it('preserves existing query params while attaching period', () => {
    expect(withFinancePeriod('/finance/invoice?tab=refund', '2026-11')).toEqual({
      path: '/finance/invoice',
      query: { tab: 'refund', period: '2026-11' },
    });
    expect(withFinancePeriod('/finance/voucher', '2026-12')).toEqual({
      path: '/finance/voucher',
      query: { period: '2026-12' },
    });
    expect(withFinancePeriod('/finance/bank', 'bad')).toEqual({
      path: '/finance/bank',
      query: {},
    });
  });
});
