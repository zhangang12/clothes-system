import { describe, it, expect } from 'vitest';
import { pickedTotal, mergeInvoiceError, invoiceCandidateKey, type InvoiceableContract } from '../mergeInvoice';

/** #135 + #232/#233 门户合并开票：合计只算勾了、可选的；支持同合同多张对账单；发票金额须等于合计（±0.01） */
const list: InvoiceableContract[] = [
  { contract_id: 1, contract_no: 'HT-1', amount: 3000, selectable: true },
  { contract_id: 2, contract_no: 'HT-2', amount: 2000.1, selectable: true },
  { contract_id: 3, contract_no: 'HT-3', amount: 100, selectable: false, reason: '暂不可选' },
];

describe('合并开票（#135 / #232 / #233）', () => {
  it('合计只算勾了且可选的，按分累加', () => {
    expect(pickedTotal(list, [1, 2])).toBe(5000.1);
    expect(pickedTotal(list, [1, 3])).toBe(3000);
    expect(pickedTotal(list, [])).toBe(0);
  });
  it('同一合同多张对账单按 reconcile_id 独立勾选并精确累加', () => {
    const sameContract: InvoiceableContract[] = [
      { contract_id: 293, contract_no: 'HT-20260924-005', reconcile_id: 128, reconcile_no: 'DZ-006', amount: 2700, selectable: true },
      { contract_id: 293, contract_no: 'HT-20260924-005', reconcile_id: 132, reconcile_no: 'DZ-007', amount: 717, selectable: true },
    ];
    expect(sameContract.map(invoiceCandidateKey)).toEqual([128, 132]);
    expect(pickedTotal(sameContract, [128, 132])).toBe(3417);
    expect(pickedTotal(sameContract, [128])).toBe(2700);
  });
  it('少于两张、没发票号、金额为空、金额与合计差超过一分钱 → 说清原因；对得上 → null', () => {
    expect(mergeInvoiceError({ picked: [1], invoiceNo: 'X', invoiceAmount: 1, total: 1 })).toBe('请至少勾选 2 张对账单');
    expect(mergeInvoiceError({ picked: [1, 2], invoiceNo: ' ', invoiceAmount: 1, total: 1 })).toBe('请填写发票号');
    expect(mergeInvoiceError({ picked: [1, 2], invoiceNo: 'X', invoiceAmount: '', total: 1 })).toBe('请填写发票金额');
    expect(mergeInvoiceError({ picked: [1, 2], invoiceNo: 'X', invoiceAmount: '5000.12', total: 5000.1 })).toContain('不一致');
    expect(mergeInvoiceError({ picked: [1, 2], invoiceNo: 'X', invoiceAmount: '5000.11', total: 5000.1 })).toBeNull();
  });
});
