/**
 * #76 F 订单「已结清」：出口发票（未删）张张收齐 + 结算单（未删）全部确认，两样都至少一张；满足打上、不满足清掉。
 */
import { recomputeOrderSettled, ordersOfInvoice } from '../order-settled';
import { withCompany } from '../../../common/company-scope';

function fakeDb(inv: any[], st: any[], peers: {order_id: number; company_id: number}[] = []) {
  const updates: [string, any[]][] = [];
  const db = {
    query: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.startsWith('UPDATE order_main')) { updates.push([sql, params]); return { affectedRows: params.length }; }
      if (sql.includes('FROM company_profile')) return [
        { id: 1, name: '南京达泰服装有限公司' }, { id: 2, name: '江苏滔远体育户外用品有限公司' },
      ];
      if (sql.includes('FROM export_invoice_item src')) return peers;
      if (sql.includes('FROM domestic_invoice_order src') || sql.includes('FROM domestic_invoice_order l ')) return [];
      if (sql.includes('FROM export_invoice_item i') && sql.includes('JOIN export_invoice e')) return inv.filter((r) => params.includes(Number(r.order_id)));
      if (sql.includes('FROM settlement')) return st.filter((r) => params.includes(Number(r.order_id)));
      if (sql.includes('SELECT DISTINCT order_id FROM export_invoice_item')) return [{ order_id: '7' }, { order_id: '8' }];
      return [];
    }),
  };
  return { db, updates };
}

describe('#76 F 已结清口径', () => {
  it('发票张张收齐（±0.01）+ 结算单全部确认 → 打上；只补还没打过的（settled_at IS NULL）', async () => {
    const { db, updates } = fakeDb(
      [{ order_id: '7', invoice_id: 1, total_amount: '1000.0000', received: '999.9950' }, { order_id: '7', invoice_id: 2, total_amount: '500', received: '500' }],
      [{ order_id: '7', n: 2, confirmed: '2' }],
    );
    const res = await recomputeOrderSettled(db, [7, '7', null, 0, 'x']);
    expect(res).toEqual([{ orderId: 7, settled: true }]);
    expect(updates).toHaveLength(1);
    expect(updates[0][0]).toMatch(/SET settled_at = NOW\(\) WHERE settled_at IS NULL AND id IN \(\?\)/);
    expect(updates[0][1]).toEqual([7]);
  });

  it('有一张发票没收齐 / 有一张结算单还是草稿 / 没有结算单 / 没有发票 → 清掉（只清打过的）', async () => {
    const { db, updates } = fakeDb(
      [
        { order_id: 1, invoice_id: 1, total_amount: 1000, received: 600 },                  // 没收齐
        { order_id: 2, invoice_id: 2, total_amount: 1000, received: 1000 },                 // 收齐，但结算有草稿
        { order_id: 3, invoice_id: 3, total_amount: 1000, received: 1000 },                 // 收齐，没结算单
      ],
      [{ order_id: 1, n: 1, confirmed: 1 }, { order_id: 2, n: 2, confirmed: 1 }, { order_id: 4, n: 1, confirmed: 1 }], // 4：有结算没发票
    );
    const res = await recomputeOrderSettled(db, [1, 2, 3, 4]);
    expect(res.every((r) => !r.settled)).toBe(true);
    expect(updates).toHaveLength(1);
    expect(updates[0][0]).toMatch(/SET settled_at = NULL WHERE settled_at IS NOT NULL AND id IN \(\?,\?,\?,\?\)/);
    expect(updates[0][1]).toEqual([1, 2, 3, 4]);
  });

  it('一票多单：任一款未确认，整票暂不完结', async () => {
    const { db } = fakeDb(
      [{ order_id: 5, invoice_id: 9, pending_style:1, total_amount: 3000, received: 3000 }, { order_id: 6, invoice_id: 9, total_amount: 3000, received: 3000 }],
      [{ order_id: 5, n: 1, confirmed: 1 }, { order_id: 6, n: 1, confirmed: 0 }],
    );
    expect(await recomputeOrderSettled(db, [5, 6])).toEqual([{ orderId: 5, settled: false }, { orderId: 6, settled: false }]);
  });

  it('没有订单 id：不查库', async () => {
    const { db } = fakeDb([], []);
    expect(await recomputeOrderSettled(db, [null, undefined, 0])).toEqual([]);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('只回写达泰发票直接关联的滔远订单，其他编号仍限当前主体', async () => {
    const { db, updates } = fakeDb(
      [7, 8].map(order_id => ({ order_id, invoice_id: 1, total_amount: 200, received: 200 })),
      [7, 8].map(order_id => ({ order_id, n: 1, confirmed: 1 })),
      [7, 8].map(order_id => ({ order_id, company_id: 2 })),
    );
    await withCompany(1, () => recomputeOrderSettled(db, [7, 9]));
    expect(updates).toHaveLength(2);
    expect(updates[0][0]).toContain('company_id = 1');
    expect(updates[0][1]).toEqual([9]);
    expect(updates[1][0]).toContain('i.order_id=o.id');
    expect(updates[1][1]).toEqual([2, [7, 8], 1]);
  });

  it('发票涉及的订单：去空、转数字', async () => {
    const { db } = fakeDb([], []);
    expect(await ordersOfInvoice(db, 3)).toEqual([7, 8]);
    expect(db.query.mock.calls[0][1]).toEqual([3]);
  });
});
