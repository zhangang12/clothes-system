import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import type { FxLedgerData } from '@i9/types';
import FxLedgerTable from '../components/FxLedgerTable.vue';

const sample: FxLedgerData = {
  topTitle: '1002 银行存款',
  subCode: '10020204',
  subName: '宁波银行美元户',
  currency: 'USD',
  currencyUnit: '美元',
  yearLabel: '2026年',
  companyName: '南京达泰服装有限公司',
  opening: { orig: null, rate: null, dir: '平', amount: 0 },
  rows: [
    {
      month: '12', day: '16', voucherNo: '记-008', voucherId: 8, summary: '出口收汇',
      debitOrig: 4950, debitRate: 7, debitAmount: 34650,
      creditOrig: null, creditRate: null, creditAmount: null,
      balanceOrig: 4950, balanceRate: 7, balanceDir: '借', balanceAmount: 34650,
    },
    {
      month: '12', day: '16', voucherNo: '记-009', voucherId: 9, summary: '结汇',
      debitOrig: null, debitRate: null, debitAmount: null,
      creditOrig: 4950, creditRate: 7, creditAmount: 34650,
      balanceOrig: null, balanceRate: null, balanceDir: '平', balanceAmount: null,
    },
  ],
  periodSummary: { debitOrig: 4950, debitRate: 7, debitAmount: 34650, creditOrig: 4950, creditRate: 7, creditAmount: 34650 },
  ytdSummary: { debitOrig: 4950, debitRate: 7, debitAmount: 34650, creditOrig: 4950, creditRate: 7, creditAmount: 34650 },
};

describe('FxLedgerTable', () => {
  it('renders exact 14-column multi-currency headers, 4-decimal rates, summaries and footer', () => {
    const wrapper = mount(FxLedgerTable, {
      props: { data: sample },
      global: { plugins: [ElementPlus] },
    });
    const text = wrapper.text();
    expect(text).toContain('1002 银行存款');
    expect(text).toContain('外币单位：美元,(10020204)宁波银行美元户_明细分类账');
    expect(text).toContain('外币金额');
    expect(text).toContain('7.0000');
    expect(text).toContain('34,650.00');
    expect(text).toContain('本期合计');
    expect(text).toContain('本年累计');
    expect(text).toContain('核算单位：南京达泰服装有限公司,第 1/1 页');
    expect(wrapper.findAll('tbody tr').length).toBe(5);
  });

  it('renders continuous multi-month groups with per-month and YTD summary rows', () => {
    const multi: FxLedgerData = {
      ...sample,
      openingLabel: '上年结转',
      rangeMode: 'YTD',
      monthGroups: [
        {
          period: '2026-01',
          rows: [
            {
              month: '01', day: '23', voucherNo: '记-008', voucherId: 8, summary: '外销收汇',
              debitOrig: 10047, debitRate: 6.9334, debitAmount: 69659.87,
              creditOrig: null, creditRate: null, creditAmount: null,
              balanceOrig: 10047, balanceRate: 6.9334, balanceDir: '借', balanceAmount: 69659.87,
            },
          ],
          periodSummary: { debitOrig: 10047, debitRate: 6.9334, debitAmount: 69659.87, creditOrig: 0, creditRate: null, creditAmount: 0 },
          ytdSummary: { debitOrig: 10047, debitRate: 6.9334, debitAmount: 69659.87, creditOrig: 0, creditRate: null, creditAmount: 0 },
        },
        {
          period: '2026-02',
          rows: [
            {
              month: '02', day: '13', voucherNo: '记-012', voucherId: 12, summary: '外销收汇',
              debitOrig: 17675.4, debitRate: 6.8629, debitAmount: 121304.5,
              creditOrig: null, creditRate: null, creditAmount: null,
              balanceOrig: 27722.4, balanceRate: 6.8884, balanceDir: '借', balanceAmount: 190964.37,
            },
          ],
          periodSummary: { debitOrig: 17675.4, debitRate: 6.8629, debitAmount: 121304.5, creditOrig: 0, creditRate: null, creditAmount: 0 },
          ytdSummary: { debitOrig: 27722.4, debitRate: 6.8884, debitAmount: 190964.37, creditOrig: 0, creditRate: null, creditAmount: 0 },
        },
      ],
    };
    const wrapper = mount(FxLedgerTable, {
      props: { data: multi },
      global: { plugins: [ElementPlus] },
    });
    const text = wrapper.text();
    expect(text.match(/本期合计/g)?.length).toBe(2);
    expect(text.match(/本年累计/g)?.length).toBe(2);
    expect(text).toContain('6.9334');
    expect(text).toContain('6.8629');
    expect(text).toContain('6.8884');
    // 1 opening + 2*(1 detail + 2 summaries) = 7 rows
    expect(wrapper.findAll('tbody tr').length).toBe(7);
  });
});
