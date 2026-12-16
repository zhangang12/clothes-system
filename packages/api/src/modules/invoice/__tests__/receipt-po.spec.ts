import { withCompany } from '../../../common/company-scope';
import { DomesticInvoiceController } from '../domestic-invoice.controller';
import { checkReceiptRoute } from '../domestic-offset';
import { receiptRoute } from '../receipt-po';
import { readLocal } from '../../settlement/domestic-settlement';

const original = (po: string) => ({ po_no: po, style_no: 'OLD', bds_order_no: 'B-' + po });
const current = (po: string) => ({ po_no: po + '-NEW', style_no: 'NEW', bds_order_no: 'B-' + po + '-NEW' });
const header = {
  order_style_no: 'NEW', order_po: 'A-NEW,B-NEW', order_bds: 'B-A-NEW,B-B-NEW',
  order_matrix: JSON.stringify({
    pos: [{ ...current('A'), payment_route: 'DIRECT' }, { ...current('B'), payment_route: 'FEIWU' }],
    po_corrections: ['A', 'B'].map(po => ({ from: original(po), to: current(po) })),
  }),
};
const bill = (po: string) => ({
  ...header, ...original(po), order_id: 9, order_no: 'ORD', invoice_no: po,
  export_invoice_id: po === 'A' ? 11 : 12, currency: 'USD', outstanding: 20,
});

describe('改号后按原订单的有效 PO 确定收款方式', () => {
  it('内销候选排除已更正的自营 PO，同一 PO 只显示一次，不返回内部更正记录', async () => {
    const local = { ...bill('B'), ...current('B'), currency: 'CNY', export_invoice_id: null, invoice_no: '' };
    const manager = { query: jest.fn().mockResolvedValueOnce([bill('A'), bill('B'), { ...bill('B'), ...current('B') }])
      .mockResolvedValueOnce([local]) };
    const db = { manager, query: jest.fn().mockResolvedValue([]) };
    const ctrl = new DomesticInvoiceController(db as any, null, null);
    const { sources } = await withCompany(3, () => ctrl.list());
    expect(sources).toHaveLength(2);
    expect(sources[0]).toMatchObject({ invoice_no: 'B', ...current('B') });
    expect(sources[1]).toMatchObject({ currency: 'CNY', ...current('B') });
    expect(sources[0]).not.toHaveProperty('order_matrix');
    expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('o.company_id=e.company_id'), [3]);
  });

  it('自营仍收美元，非梧仍登记人民币，不能用改号绕过收款限制', async () => {
    const query = jest.fn(async (_sql: string, [, id]: number[]) => [bill(id === 11 ? 'A' : 'B')]);
    const db: any = { query };
    await expect(checkReceiptRoute(db, 11, 3, false)).resolves.toBeUndefined();
    await expect(checkReceiptRoute(db, 11, 3, true)).rejects.toThrow('自营美元');
    await expect(checkReceiptRoute(db, 12, 3, false)).rejects.toThrow('人民币收款');
    await expect(checkReceiptRoute(db, 12, 3, true)).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledWith(expect.stringContaining('o.company_id=? AND o.deleted=0'), [3, 12]);
  });

  it('无匹配、混合收款未填 PO 时继续拦截，不按相似款号猜配', async () => {
    const db: any = { query: jest.fn().mockResolvedValueOnce([bill('C')])
      .mockResolvedValue([{ ...bill('A'), po_no: null }]) };
    await expect(checkReceiptRoute(db, 1, 3, false)).rejects.toThrow('PO 与订单收款方式不符');
    await expect(checkReceiptRoute(db, 1, 3, true)).rejects.toThrow('自营美元');
    await expect(checkReceiptRoute(db, 1, 3, false)).rejects.toThrow('人民币收款');
    expect(receiptRoute({ ...original('A'), order_matrix: null })).toMatchObject({
      direct: false, domestic: false, missing: false,
    });
  });

  it('同款内销和自营结算只计一次人民币，退税核验只允许自营出口合同', async () => {
    const db: any = { query: jest.fn()
      .mockResolvedValueOnce([header])
      .mockResolvedValueOnce([{ id: 15, invoice_no: 'CN', amount: 140, ids: [9] }])
      .mockResolvedValueOnce([{ ...bill('A'), bank: 1 }, { ...bill('B'), reduced: 1 }])
      .mockResolvedValueOnce([{ invoice_id: 15, amount: 140, offset_usd: 20, received_on: '2026-12-01', bank_ref: '01' }]) };
    const result = await withCompany(3, () => readLocal(db, { company_id: 3, order_id: 9 } as any));
    expect(result).toMatchObject({ amount_cny: 140, complete: true, mixed: true, direct_contracts: ['A'] });
    expect(result.issue).toBeUndefined();
  });
});
