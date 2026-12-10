import { describe, it, expect } from 'vitest';
import { shipCompare } from '../shipCompare';

// 需求 1（2026-12-09）：合同编辑页「实发数量」列与列表页「发货对比」共用同一份汇总口径。
// 这里锁死纯函数行为：按 material_id 归集、跳过驳回批次、未按物料行填报单列、
// 超发只输出 overShipped（调用方只展示，绝不回写合同数量/金额）。

const material = (id: number, qty: number, extra: Record<string, unknown> = {}) => ({
  id, item_name: '主标', color: '黑', size: 'S', qty, ...extra,
});
const batch = (approval_status: string, qty: number, items: Array<{ material_id: number | string; qty: number }> = []) => ({
  approval_status, qty, items,
});

describe('shipCompare 共享实发汇总', () => {
  it('按 material_id 汇总实发，计算 diff / overShipped / pct', () => {
    const r = shipCompare(
      [material(11, 100), material(12, 200, { size: 'M' })],
      [
        batch('APPROVED', 150, [{ material_id: 11, qty: 100 }, { material_id: '12', qty: 50 }]),
      ],
    );
    expect(r.rows.map((x) => [x.material_id, x.ordered, x.shipped, x.diff, x.overShipped, x.pct])).toEqual([
      [11, 100, 100, 0, 0, 100],
      [12, 200, 50, 150, 0, 25],
    ]);
    expect(r.unassigned).toBe(0);
    expect(r.unassignedBatches).toBe(0);
  });

  it('超发：overShipped = shipped − ordered，pct 封顶 100，diff 为负', () => {
    const r = shipCompare([material(11, 100)], [batch('APPROVED', 300, [{ material_id: 11, qty: 300 }])]);
    expect(r.rows[0]).toMatchObject({ ordered: 100, shipped: 300, diff: -200, overShipped: 200, pct: 100 });
  });

  it('已驳回批次不计入实发（#211/#212 翻倍根因回归）', () => {
    const r = shipCompare(
      [material(11, 100), material(12, 200)],
      [
        batch('REJECTED', 100, [{ material_id: 11, qty: 100 }]),
        batch('APPROVED', 150, [{ material_id: 11, qty: 100 }, { material_id: 12, qty: 50 }]),
      ],
    );
    expect(r.rows.map((x) => [x.shipped, x.diff])).toEqual([[100, 0], [50, 150]]);
  });

  it('未按物料行填报的批次：qty 全额计入 unassigned 且计批次数；部分填报只计差额、不重复计批次', () => {
    const r = shipCompare(
      [material(11, 100)],
      [
        batch('APPROVED', 80, []),                                  // 整批没按行填：80 件 + 1 批
        batch('APPROVED', 120, [{ material_id: 11, qty: 100 }]),    // 部分填报：20 件差额，不算"整批没填"
        batch('REJECTED', 60, []),                                  // 驳回批次：不算
      ],
    );
    expect(r.rows[0].shipped).toBe(100);
    expect(r.unassigned).toBe(100);        // 80 + 20
    expect(r.unassignedBatches).toBe(1);   // 只有第一批整批没填
  });

  it('空/缺省 materials 返回空；没有 id 的未保存行实发恒为 0', () => {
    expect(shipCompare([], [batch('APPROVED', 10, [{ material_id: 11, qty: 10 }])])).toEqual({
      rows: [], unassigned: 0, unassignedBatches: 0,
    });
    const r = shipCompare([{ item_name: '新行', qty: 5 }], [batch('APPROVED', 10, [{ material_id: 11, qty: 10 }])]);
    expect(r.rows[0]).toMatchObject({ material_id: undefined, ordered: 5, shipped: 0, diff: 5 });
    // shipments 缺省/为 null 时不炸
    expect(shipCompare([material(11, 10)], undefined).rows[0].shipped).toBe(0);
  });

  it('批次行合计大于 unassigned 阈值的尾差（≤0.0001）不误计', () => {
    const r = shipCompare([material(11, 10)], [batch('APPROVED', 10.00005, [{ material_id: 11, qty: 10 }])]);
    expect(r.unassigned).toBe(0);
    expect(r.unassignedBatches).toBe(0);
  });
});
