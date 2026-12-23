import { digest, fields, impact, mix, normalizeMatrix, recalcMaterials, revisionKey, revisionToken } from '../order-revision';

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
  it('自动进一持续跟随变更，人工量不随系统变化，历史分色件数未变时不自动进一', () => {
    const auto = { ...mat, split_mode: 'NONE', unit: '米', qty: 1000, net_usage: 0.2345, total_purchase: 234.5,
      final_purchase: 235, final_purchase_manual: 0 };
    const updated = recalcMaterials([
      auto,
      { ...auto, final_purchase_manual: 1, final_purchase: 234.5 },
      { ...auto, final_purchase_manual: null },
      { ...auto, final_purchase_manual: null, final_purchase: 234.5 },
      { ...auto, round_up: 0 },
      { ...auto, split_mode: 'PER_COLOR', color: '蓝', qty: 1500, total_purchase: 351.75, final_purchase: 351.75, final_purchase_manual: null },
    ], 1501, [...rows, { color: '红', size: 'S', qtys: [1] }]);
    expect(updated.map(r => [r.final_purchase, r.final_purchase_manual])).toEqual([
      [352, 0], [234.5, 1], [235, 1], [352, 0], [351.9845, 0], [351.75, null],
    ]);
    expect(updated[0]).toMatchObject({ total_purchase: 351.9845, budget: 1056 });
    const contractLine = { ...lines[0], size: '', unit: '米', qty: 235 };
    expect(impact(c, [contractLine], [{ ...auto, ...updated[0] }], rows, 1000, 1501)?.changes[0].after).toBe(352);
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

  it('旧待审单新增空来源不影响校验，改过来源或重新算出的用量不同仍须重新确认', () => {
    const view = { need: 12.3, after: 12.3 };
    const old = digest([view, [c], lines, [mat]]);
    expect(revisionToken(view, [c], lines, [{ ...mat, final_purchase_manual: null }])).toBe(old);
    for (const mode of [0, 1])
      expect(revisionToken(view, [c], lines, [{ ...mat, final_purchase_manual: mode }])).not.toBe(old);
    expect(revisionToken({ ...view, after: 13 }, [c], lines, [mat])).not.toBe(old);
  });

  it('方案 B 材料同步选项：仅对改单价的行同步单价，非人民币或换供应商自动降级为手工核对', () => {
    const updatedMat = { ...mat, unit_price: 4.5 };
    // 只在 onlyMaterialIds 中且 priceChangedIds 命中 → 数量和单价一起算
    const withPrice = impact(
      { ...c, currency: 'CNY' }, lines, [updatedMat], rows, 1500, 1500,
      { syncPrice: true, onlyMaterialIds: new Set(['15']), priceChangedIds: new Set(['15']) },
    )!;
    expect(withPrice.safe).toBe(true);
    expect(withPrice.total).toBe(6750); // (800 + 700) × 4.5
    expect(withPrice.changes[0]).toMatchObject({ priceBefore: 2, priceAfter: 4.5 });

    // 未改单价（priceChangedIds 为空）→ 保留合同原价 2
    const qtyOnly = impact(
      { ...c, currency: 'CNY' }, lines, [updatedMat], rows, 1500, 1500,
      { syncPrice: true, onlyMaterialIds: new Set(['15']), priceChangedIds: new Set() },
    )!;
    expect(qtyOnly.safe).toBe(true);
    expect(qtyOnly.total).toBe(3000);

    // 非人民币合同改单价 → safe=false 提示手工核对
    const usdContract = impact(
      { ...c, currency: 'USD' }, lines, [updatedMat], rows, 1500, 1500,
      { syncPrice: true, onlyMaterialIds: new Set(['15']), priceChangedIds: new Set(['15']) },
    )!;
    expect(usdContract.safe).toBe(false);
    expect(usdContract.suggestions.some((s) => s.includes('USD'))).toBe(true);

    // 换供应商 → safe=false 提示原合同工厂不变
    const supplierChanged = impact(
      { ...c, currency: 'CNY' }, lines, [{ ...updatedMat, supplier: '新供应商' }], rows, 1500, 1500,
      { syncPrice: true, onlyMaterialIds: new Set(['15']), supplierChangedIds: new Set(['15']) },
    )!;
    expect(supplierChanged.safe).toBe(false);
    expect(supplierChanged.suggestions.some((s) => s.includes('原合同签约工厂不变'))).toBe(true);
  });
});
