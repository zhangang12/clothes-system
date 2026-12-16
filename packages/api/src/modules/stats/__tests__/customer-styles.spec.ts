/**
 * #76 qiao「筛选客户名称，可统计出每个款的下单件数，单价和总价」。
 * 订单头一个款号一个单价，但尺码表里一张单可有多款 → 有尺码表按表里款号拆件数；未拆价时用订单单价；币种分开。
 */
import { aggregateCustomerStyles, CustomerStyleStatsService } from '../customer-style-stats.service';

const ord = (over: any) => ({
  id: 1, order_no: 'SO-1', style_no: 'A1', style_name: '夹克', qty_total: 100, unit_price: '10.0000',
  total_amount: '1000.0000', currency: 'USD', matrix_data: null, ...over,
});
const mx = (rows: any[]) => ({ pos: [{ po_no: 'P1' }, { po_no: 'P2' }], rows });

describe('#76 客户 × 款号：汇总口径', () => {
  it('同款三个 PO 两种币种，同币种按数量加权，跨币种不相加', () => {
    const r = aggregateCustomerStyles([ord({qty_total:60, total_amount:null, matrix_data:{
      pos:[{po_no:'A',currency:'USD',unit_price:8},{po_no:'B',currency:'CNY',unit_price:56.2},{po_no:'C',currency:'USD',unit_price:9}],
      rows:[{style_no:'A1',qtys:[10,20,30]}],
    }})]);
    expect(r.order_count).toBe(1);
    expect(r.rows).toMatchObject([
      {currency:'CNY', qty:20, amount:1124, unit_price:56.2, order_count:1},
      {currency:'USD', qty:40, amount:350, unit_price:8.75, order_count:1, multi_price:true},
    ]);
  });

  it('同款多张单：件数、金额相加；单价一致就是那个价；订单号去重列出', () => {
    const r = aggregateCustomerStyles([
      ord({ id: 1, order_no: 'SO-1', qty_total: 100 }),
      ord({ id: 2, order_no: 'SO-2', qty_total: 50, total_amount: '500' }),
    ]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ style_no: 'A1', style_name: '夹克', currency: 'USD', order_count: 2, order_nos: ['SO-1', 'SO-2'], qty: 150, amount: 1500, unit_price: 10, multi_price: false });
    expect(r.totals).toEqual([{ currency: 'USD', qty: 150, amount: 1500, style_count: 1 }]);
    expect(r.order_count).toBe(2);
  });

  it('同款单价不同：给加权平均价并标出最低/最高', () => {
    const r = aggregateCustomerStyles([
      ord({ id: 1, qty_total: 100, unit_price: '10' }),
      ord({ id: 2, qty_total: 300, unit_price: '12' }),
    ]);
    expect(r.rows[0]).toMatchObject({ qty: 400, amount: 4600, unit_price: 11.5, multi_price: true, min_price: 10, max_price: 12 });
  });

  it('一张单的尺码表里有两款：按尺码表里的款号拆件数（跨 PO 合计），金额按订单单价；款名只给订单头那款', () => {
    const r = aggregateCustomerStyles([ord({
      qty_total: 70,
      matrix_data: mx([
        { style_no: 'A1', color: 'BLK', size: 'S', qtys: [10, 20] },
        { style_no: 'B2', color: 'BLK', size: 'S', qtys: ['15', 5] },
        { style_no: '', color: 'RED', size: 'M', qtys: [20] }, // 行上没填款号 → 算订单头的款
        { style_no: 'B2', color: 'RED', size: 'M', qtys: [0, null] }, // 0 件的行不产生款
      ]),
    })]);
    const by = Object.fromEntries(r.rows.map((x) => [x.style_no, x]));
    expect(Object.keys(by).sort()).toEqual(['A1', 'B2']);
    expect(by.A1).toMatchObject({ qty: 50, amount: 500, style_name: '夹克', order_count: 1 });
    expect(by.B2).toMatchObject({ qty: 20, amount: 200, style_name: '', order_count: 1 });
  });

  it('库里还躺着的老平铺行（{style,qty}）也认；尺码表全 0 时退回订单头的款号和大货总数', () => {
    const legacy = aggregateCustomerStyles([ord({ matrix_data: JSON.stringify({ rows: [{ style: 'L9', size: 'S', qty: 7 }] }) })]);
    expect(legacy.rows.map((x) => [x.style_no, x.qty])).toEqual([['L9', 7]]);
    const empty = aggregateCustomerStyles([ord({ qty_total: 30, matrix_data: mx([{ style_no: 'A1', qtys: [0] }]) })]);
    expect(empty.rows.map((x) => [x.style_no, x.qty])).toEqual([['A1', 30]]);
  });

  it('没有单价但有总金额：按 总金额 ÷ 件数；币种不同分两行、合计也分开', () => {
    const r = aggregateCustomerStyles([
      ord({ id: 1, unit_price: null, total_amount: '250', qty_total: 100, currency: 'USD' }),
      ord({ id: 2, unit_price: '80', qty_total: 10, total_amount: '800', currency: 'CNY' }),
    ]);
    expect(r.rows.map((x) => [x.currency, x.style_no, x.unit_price, x.amount])).toEqual([['CNY', 'A1', 80, 800], ['USD', 'A1', 2.5, 250]]);
    expect(r.totals.map((t) => [t.currency, t.amount])).toEqual([['CNY', 800], ['USD', 250]]);
  });

  it('订单头没填款号：显示「（未填款号）」，不丢件数', () => {
    const r = aggregateCustomerStyles([ord({ style_no: null, style_name: null })]);
    expect(r.rows[0]).toMatchObject({ style_no: '（未填款号）', qty: 100 });
  });
});

describe('#76 客户 × 款号：查询条件与授权', () => {
  const build = (orders: any[] = []) => {
    const ds = { query: jest.fn().mockResolvedValue(orders) };
    const customers = { findOne: jest.fn().mockResolvedValue({ id: 5 }) };
    return { ds, customers, svc: new CustomerStyleStatsService(ds as any, customers as any) };
  };

  it('客户（中间商或最终买家）、建单日期（止日含当天）、状态都进 SQL 参数；先过客户授权', async () => {
    const { ds, customers, svc } = build([ord({})]);
    const user = { id: 9, role: 'BUSINESS' };
    const res = await svc.customerStyles({ customer_id: 5, start: '2026-09-01', end: '2026-09-30', status: 'CONFIRMED,CONTRACTED' }, user);
    expect(customers.findOne).toHaveBeenCalledWith(5, user);
    const [sql, params] = ds.query.mock.calls[0];
    expect(sql).toMatch(/o\.customer_id = \? OR o\.buyer_id = \?/);
    expect(sql).toMatch(/o\.created_at >= \?/);
    expect(sql).toMatch(/o\.created_at < DATE_ADD\(\?, INTERVAL 1 DAY\)/);
    expect(sql).toMatch(/o\.status IN \(\?,\?\)/);
    expect(sql).toMatch(/o\.deleted = 0/);
    expect(params).toEqual([5, 5, '2026-09-01 00:00:00', '2026-09-30', 'CONFIRMED', 'CONTRACTED']);
    expect(res.rows).toHaveLength(1);
  });

  it('不传日期和状态：只按客户；看不见这家客户（404）就不查订单', async () => {
    const { ds, customers, svc } = build();
    await svc.customerStyles({ customer_id: 5 }, { id: 1, role: 'ADMIN' });
    expect(ds.query.mock.calls[0][1]).toEqual([5, 5]);
    ds.query.mockClear();
    customers.findOne.mockRejectedValueOnce(new Error('客户 #5 不存在'));
    await expect(svc.customerStyles({ customer_id: 5 }, { id: 9, role: 'BUSINESS' })).rejects.toThrow(/不存在/);
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('开始晚于结束、状态写错：400，不查库', async () => {
    const { ds, svc } = build();
    await expect(svc.customerStyles({ customer_id: 5, start: '2026-10-02', end: '2026-10-01' }, undefined)).rejects.toThrow(/开始日期不能晚于结束日期/);
    await expect(svc.customerStyles({ customer_id: 5, status: 'DRAFT,SHIPPED' }, undefined)).rejects.toThrow(/不认识的订单状态：SHIPPED/);
    expect(ds.query).not.toHaveBeenCalled();
  });
});
