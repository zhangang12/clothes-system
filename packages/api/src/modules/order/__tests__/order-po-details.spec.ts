import { UserRole } from '@i9/types';
import { DataSource } from 'typeorm';
import { withCompany } from '../../../common/company-scope';
import { buildPoDetails } from '../order-po-details';
import { addOrderPoDetails, matrixPoSearch } from '../order-list-po';
import { OrderMain } from '../order-main.entity';

describe('订单列表按 PO 核对下单和开票件数', () => {
  const order = { style_no: 'I27.340.07736', qty_total: 2400, customer_po: '旧编号' };
  const matrix = {
    pos: [{ po_no: '6800183718' }, { po_no: '6800183719' }, { po_no: '6800183718' }],
    rows: [{ qtys: [300, 400, 250] }, { qtys: [600, 500, 350] }],
  };

  it('同一 PO 的多列、多次开票合并，订单 2400 件和 S26DTX0106 开票 2384 件各自合计', () => {
    expect(buildPoDetails(order, JSON.stringify(matrix), [
      { po_no: '6800183718', quantity: 1400 }, { po_no: '6800183719', quantity: 893 },
      { po_no: '6800183718', quantity: 91 },
    ])).toEqual([
      { po_no: '6800183718', bds_order_no: null, order_qty: 1500, invoice_qty: 1491 },
      { po_no: '6800183719', bds_order_no: null, order_qty: 900, invoice_qty: 893 },
    ]);
  });

  it('按 PO 取各自的 BDS，只有 BDS 可唯一确定 PO 时才匹配', () => {
    const lines = buildPoDetails({ bds_order_no: '表头' }, {
      pos: [{ po_no: '001', bds_order_no: 'B1' }, { po_no: '002', bds_order_no: 'B2' }, { po_no: '003' }],
      rows: [{ qtys: [3, 2, 1] }],
    }, [{ bds_order_no: ' b2 ', quantity: 2 }, { po_no: '001', bds_order_no: 'B2', quantity: 4 }]);
    expect(lines).toEqual([
      { po_no: '001', bds_order_no: 'B1', order_qty: 3, invoice_qty: 0 },
      { po_no: '002', bds_order_no: 'B2', order_qty: 2, invoice_qty: 2 },
      { po_no: '003', bds_order_no: null, order_qty: 1, invoice_qty: 0 },
      { po_no: '001', bds_order_no: 'B2', order_qty: null, invoice_qty: 4, unmatched: true },
    ]);
  });

  it('旧订单有多个 PO、多个 BDS 时不按顺序猜配，不把整单件数复制到每个 PO', () => {
    const old = { ...order, customer_po: 'P1，P2、p1', bds_order_no: 'B1;B2' };
    expect(buildPoDetails(old, null, [{ quantity: 10 }, { quantity: 20 }])).toEqual([
      { po_no: 'p1', bds_order_no: null, order_qty: null, invoice_qty: 0 },
      { po_no: 'P2', bds_order_no: null, order_qty: null, invoice_qty: 0 },
      { po_no: null, bds_order_no: null, order_qty: null, invoice_qty: 30, unmatched: true },
    ]);
    expect(buildPoDetails({ ...order, qty_total: 2800 }, matrix).every(row => row.order_qty === null)).toBe(true);
    expect(buildPoDetails(order, { ...matrix, rows: [{ qtys: [2400] }] }).every(row => row.order_qty === null)).toBe(true);
  });

  it('表头只有一个 BDS 且矩阵未填写时才回退；款号不符、共用 BDS 时均单列待核对', () => {
    const rows = buildPoDetails({ ...order, bds_order_no: 'B1' }, matrix,
      [{ style_no: '其他款', po_no: '6800183718', quantity: 3 }, { bds_order_no: 'B1', quantity: 2 }]);
    expect(rows.map(row => [row.bds_order_no, row.invoice_qty, !!row.unmatched])).toEqual([
      ['B1', 0, false], ['B1', 0, false], [null, 3, true], ['B1', 2, true],
    ]);
  });

  it('旧平铺行能按 PO 汇总，表头已更正时不带回旧号', () => {
    const old = { rows: [{ po: 'A', qty: 5 }, { po: 'B', qty: 8 }, { po: 'A', qty: 1 }] };
    expect(buildPoDetails({ customer_po: 'A,B' }, old).map(line => line.order_qty)).toEqual([6, 8]);
    expect(buildPoDetails({ customer_po: 'C', qty_total: 14 }, old)).toEqual([
      { po_no: 'C', bds_order_no: null, order_qty: 14, invoice_qty: 0 },
    ]);
  });

  it('按本单更正记录核对旧开票行，保留凭证原值', () => {
    const original = { style_no: 'OLD', po_no: 'A', bds_order_no: '01', quantity: 2 };
    const current = { style_no: 'NEW', po_no: 'B', bds_order_no: '02' };
    const data = { pos: [current], po_corrections: [{ from: original, to: current }] };
    expect(buildPoDetails(current, JSON.stringify(data), [original])).toEqual([
      { po_no: 'B', bds_order_no: '02', order_qty: null, invoice_qty: 2 },
    ]);
    expect(original.po_no).toBe('A');
  });

  it('仅有单一 PO 可以带入总数，缺开票数量或无权限时保留空值', () => {
    expect(buildPoDetails({ qty_total: 12 }, null)).toEqual([
      { po_no: null, bds_order_no: null, order_qty: 12, invoice_qty: 0 },
    ]);
    expect(buildPoDetails(order, null, [{ quantity: 12 }])[0]).toMatchObject({ order_qty: 2400, invoice_qty: 12 });
    expect(buildPoDetails(order, null, [{ quantity: null }, { quantity: 8 }])[0].invoice_qty).toBeNull();
    expect(buildPoDetails(order, null, null)[0].invoice_qty).toBeNull();
  });
});

describe('订单列表的主体、菜单与搜索范围', () => {
  const companies = [{ id: 1, name: '南京达泰服装有限公司' }, { id: 3, name: '江苏滔远体育户外用品有限公司' }];
  const orders = [11, 12, 13].map(id => ({ id, style_no: '同款', customer_po: 'P1', qty_total: 12 } as OrderMain));
  function load(company: number, role: UserRole, menu_keys?: string[], grants?: number[]) {
    const query = jest.fn(async (sql: string, args: number[][]) => {
      if (sql.includes('FROM company_profile')) return companies;
      if (sql.includes('FROM sys_config')) return grants ? [{ cfg_value: JSON.stringify(grants) }] : [];
      if (sql.includes('LEFT JOIN order_size_matrix')) return orders.map(({ id }) =>
        ({ order_id: String(id), matrix_data: null, foreign_invoice: id === 12 ? 1 : 0 }));
      if (sql.includes('SELECT i.order_id')) {
        expect(sql).toContain('e.deleted=0 AND e.company_id IN (?)');
        expect(sql).toContain('o.company_id = ' + company);
        expect(sql).toContain('o.id=i.order_id');
        return args[0].map(Number).filter(id => id !== 13).map(id => ({ order_id: String(id), quantity: id }));
      }
      throw new Error(sql);
    });
    return withCompany(company, async () => ({
      rows: await addOrderPoDetails({ query } as unknown as DataSource, orders.map(o => ({ ...o })), { id: 9, role, menu_keys }),
      query,
    }));
  }

  it('有双主体权限的财务可在滔远订单查看达泰发票，同款同 PO 的不同订单不串单', async () => {
    const { rows, query } = await load(3, UserRole.FINANCE);
    expect(rows.map(row => row.po_details[0].invoice_qty)).toEqual([11, 12, 0]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('SELECT i.order_id'), [['11', '12', '13'], [3, 1]]);
  });

  it.each([
    [3, UserRole.BUSINESS, undefined, undefined],
    [3, UserRole.FINANCE, undefined, [3]],
    [3, UserRole.FINANCE, ['orders', 'export-invoices'], undefined],
    [1, UserRole.FINANCE, undefined, [1, 3]],
  ] as const)('主体 %s 的 %s 不允许反向或越权查发票', async (company, role, menus, ids) => {
    const { rows, query } = await load(company, role, menus && [...menus], ids && [...ids]);
    expect(rows.map(row => row.po_details[0].invoice_qty)).toEqual([11, null, 0]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('SELECT i.order_id'), [['11', '13'], [company]]);
  });

  it('没有出口发票菜单时只加载订单自己的尺码表', async () => {
    const { rows, query } = await load(3, UserRole.FINANCE, ['orders', 'settlements']);
    expect(rows.every(row => row.po_details[0].invoice_qty === null)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).not.toContain('export_invoice');
  });

  it('PO 和 BDS 搜索使用绑定参数并保留订单分页', () => {
    const filter = matrixPoSearch("BDS-01'");
    const sql = filter.getSql('o.id');
    expect(sql).toContain('EXISTS');
    expect(sql).toContain('mx.order_id=o.id');
    expect(sql).toContain('batch.po_no LIKE :poKeyword OR batch.bds_no LIKE :poKeyword');
    expect(sql).not.toContain("BDS-01'");
    expect(filter.objectLiteralParameters).toEqual({ poKeyword: "%BDS-01'%" });
  });
});
