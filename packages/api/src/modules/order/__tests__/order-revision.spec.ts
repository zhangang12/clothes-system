import { fields, impact, mix, normalizeMatrix, recalcMaterials, revisionKey } from '../order-revision';

describe('订单变更', () => {
  const rows = [
    { color: '蓝', size: 'M', qtys: [700] },
    { color: '蓝', size: 'L', qtys: [800] },
  ];
  const mat: any = {
    id: '15',
    unit: '条',
    item_name: '分码拉链',
    net_usage: 1,
    loss_rate: 0,
    split_mode: 'BY_SIZE',
    unit_price: 3,
    total_purchase: 1500,
    final_purchase: 1500,
  };
  const lines = [
    { id: '23', size: 'L', qty: 900 },
    { id: '24', size: 'M', qty: 600 },
  ].map((l) => ({ ...l, unit: '条', item_name: mat.item_name, order_material_id: '15', unit_price: 2 }));
  const c = { id: 32, type: 'MATERIAL', portal_status: 'DRAFT', protected: '0' };
  it('总数不变时按尺码重新核算，保持原合同成交单价和行号', () => {
    const e = impact(c, lines, [mat], rows, 1500, 1500)!;
    expect(e.safe).toBe(true);
    expect(e.total).toBe(3000);
    expect(e.changes.map((l) => [l.id, l.after])).toEqual([
      [23, 800],
      [24, 700],
    ]);
  });
  it('已付或已签约只能查看差额', () => {
    for (const lock of [{ protected: '1' }, { portal_status: 'STAMPED' }, { parent_id: 23 }])
      expect(impact({ ...c, ...lock }, lines, [mat], rows, 1500, 1500)!.safe).toBe(false);
  });
  it('不能按行序覆盖不同尺码、无来源或合并行', () => {
    for (const l of [{ size: 'S' }, { order_material_id: 99 }, { unit: '米' }])
      expect(impact(c, [lines[0], { ...lines[1], ...l }], [mat], rows, 1500, 1500)!.safe).toBe(false);
  });
  it('按色重算、保留人工量、保留原加工价', () => {
    const blue = { ...mat, color: '蓝', split_mode: 'PER_COLOR', loss_rate: 3, final_purchase: 1590 };
    const out = recalcMaterials([blue], 2000, [...rows, { color: '红', size: 'L', qtys: [500] }])[0];
    expect(out).toMatchObject({ qty: 1500, total_purchase: 1545, final_purchase: 1590 });
    expect(impact({ ...c, type: 'PROCESS' }, [{ ...lines[0], qty: 1500 }], [], rows, 1500, 2000)?.total).toBe(4000);
  });
  it('PO 间调整不改变用量，负数、空表和小数不允许', () => {
    expect(mix(rows)).toEqual(mix(rows.map((r) => ({ ...r, qtys: [100, r.qtys[0] - 100] }))));
    for (const n of [-1, 0, 1.5, NaN])
      expect(() => normalizeMatrix({ pos: [{}], rows: [{ qtys: [n] }] })).toThrow();
  });
  it('订单变更支持修改加工厂（已下单后仍能改加工厂，生成加工合同时沿用）', () => {
    expect(fields).toContain('factory_id');
    const o: any = { id: 1, company_id: 1, factory_id: 7 };
    expect(revisionKey(o, rows)).not.toEqual(revisionKey({ ...o, factory_id: 9 }, rows));
  });
  it('客户 PO、配比或主体变化使旧页面失效', () => {
    const o: any = { id: 1, company_id: 1, customer_po: 'PO-1' };
    for (const override of [{ customer_po: 'PO-2' }, { company_id: 3 }])
      expect(revisionKey(o, rows)).not.toEqual(revisionKey({ ...o, ...override }, rows));
    expect(revisionKey(o, rows)).not.toEqual(revisionKey(o, []));
  });
});
