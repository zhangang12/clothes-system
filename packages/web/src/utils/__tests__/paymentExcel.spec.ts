import { describe, it, expect, vi } from 'vitest';
import { payableOf, exportPrepaymentExcel } from '../paymentExcel';

/**
 * B146：未付余额回退口径。后端建单时 actual_pay = amount − prepay_offset，
 * 老单 actual_pay 为空时前端退回 amount（不扣冲抵），于是列表/导出显示「未付 3000」、
 * 工厂账单显示 0——同一笔钱两个数。
 */
describe('payableOf 应付总额口径（B146）', () => {
  it('B146 actual_pay 有值时直接用它', () => {
    expect(payableOf({ actual_pay: '2500.00', amount: '3000', prepay_offset: '500' })).toBe(2500);
  });

  it('B146 老单 actual_pay 为空时按 amount − prepay_offset 回退，不能只退回 amount', () => {
    expect(payableOf({ actual_pay: null, amount: '3000', prepay_offset: '3000' })).toBe(0);
    expect(payableOf({ amount: '3000', prepay_offset: '500' })).toBe(2500);
  });

  it('B146 没有冲抵的老单退回申请金额', () => {
    expect(payableOf({ amount: '3000' })).toBe(3000);
  });

  it('B146 空行不炸，给 0', () => {
    expect(payableOf({})).toBe(0);
    expect(payableOf(null)).toBe(0);
  });

  it('B146 actual_pay 为 0 是合法值（全额冲抵），不能被 ?? 之外的假值判断吃掉', () => {
    expect(payableOf({ actual_pay: 0, amount: '3000', prepay_offset: '3000' })).toBe(0);
  });
});

// #170：预付款单据导出把发票也带上（发票号 + 份数），与水单/对账单同一处
describe('预付款导出 · 发票（#170）', () => {
  const html = (detail: any): string => {
    let captured = '';
    const OrigBlob = globalThis.Blob;
    // @ts-expect-error 测试替身：只截住写进 Blob 的内容
    globalThis.Blob = class { constructor(parts: any[]) { captured = parts.join(''); } };
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try { exportPrepaymentExcel(detail); } finally { globalThis.Blob = OrigBlob; click.mockRestore(); }
    return captured;
  };
  const base = { id: 41, factory_name: '于爱军', amount: 5000, used_amount: 0, balance: 5000, pay_date: '2026-10-19' };

  it('有发票：写发票号与「已上传 N 份」', () => {
    const out = html({ ...base, invoice_no: '26322000000123', invoice_url: '/u/i1.pdf,/u/i2.jpg' });
    expect(out).toContain('发票号');
    expect(out).toContain('26322000000123');
    expect(out).toMatch(/>发票<\/t[dh]>\s*<td[^>]*>已上传 2 份</);
  });

  it('没发票：发票一栏写「未上传」', () => {
    expect(html(base)).toMatch(/>发票<\/t[dh]>\s*<td[^>]*>未上传</);
  });
});
