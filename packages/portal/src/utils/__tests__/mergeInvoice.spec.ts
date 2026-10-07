import { describe, it, expect } from 'vitest';
import { pickedTotal, mergeInvoiceError, type InvoiceableContract } from '../mergeInvoice';

/** #135 门户合并开票：合计只算勾了、可选的；发票金额要等于合计（±0.01） */
const list: InvoiceableContract[] = [
  { contract_id: 1, contract_no: 'HT-1', amount: 3000, selectable: true },
  { contract_id: 2, contract_no: 'HT-2', amount: 2000.1, selectable: true },
  { contract_id: 3, contract_no: 'HT-3', amount: 100, selectable: false, reason: '有多张待开票对账单' },
];

describe('合并开票（#135）', () => {
  it('合计只算勾了且可选的，按分累加', () => {
    expect(pickedTotal(list, [1, 2])).toBe(5000.1);
    expect(pickedTotal(list, [1, 3])).toBe(3000);
    expect(pickedTotal(list, [])).toBe(0);
  });
  it('少于两张、没发票号、金额为空、金额与合计差超过一分钱 → 说清原因；对得上 → null', () => {
    expect(mergeInvoiceError({ picked: [1], invoiceNo: 'X', invoiceAmount: 1, total: 1 })).toBe('请至少勾选 2 张合同');
    expect(mergeInvoiceError({ picked: [1, 2], invoiceNo: ' ', invoiceAmount: 1, total: 1 })).toBe('请填写发票号');
    expect(mergeInvoiceError({ picked: [1, 2], invoiceNo: 'X', invoiceAmount: '', total: 1 })).toBe('请填写发票金额');
    expect(mergeInvoiceError({ picked: [1, 2], invoiceNo: 'X', invoiceAmount: '5000.12', total: 5000.1 })).toContain('不一致');
    expect(mergeInvoiceError({ picked: [1, 2], invoiceNo: 'X', invoiceAmount: '5000.11', total: 5000.1 })).toBeNull();
  });
});
