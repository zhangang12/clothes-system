/**
 * 合同「发货对比（按色/码）」共享纯函数。
 *
 * 2026-12-09 需求 1（合同编辑页只读「实发数量」列）：
 * 列表页详情抽屉与编辑页货物明细必须用**同一份**实发汇总口径，否则两处数字对不上。
 * 这里把原 ContractListView.vue 里的 shipCompare computed 原样抽出来，两个页面共用。
 *
 * 口径（与后端 contract.service.recalcShippedQty 一致，勿改）：
 * 1. 合同行在「分色/分码」生成时本就是拆开的，实发按批次物料行 material_id 归集；
 * 2. **跳过 approval_status === 'REJECTED' 的批次**——驳回后供应商重新提交是「新插一批」，
 *    被驳回那批还留在 shipments 里；#211/#212 反馈驳回复提后已发数翻倍（14250→42900→99650），
 *    根因就是遍历了全部批次；
 * 3. 门户发货时「按物料行填写实发数」是可选的：只填总量的批次没有 items，其数量**无法归到**
 *    某个色/码。这类差额（含「部分填报」：批次 qty 大于 items 合计）计入 unassigned，
 *    不能悄悄算成 0（那会让人以为某个色码一件没发），也不能摊给某一行（那是编数据）。
 *
 * 只读计算：不改合同原数量、原金额，不产生任何写接口入参。
 */

export interface ShipCompareRow {
  /** 合同物料行 id；新建行/未保存行没有 id，此时该行实发恒为 0 */
  material_id?: number;
  item_name?: string | null;
  color?: string | null;
  size?: string | null;
  /** 合同行数量（合同原数量，不被实发改写） */
  ordered: number;
  /** 按 material_id 归集的累计实发（已排除驳回批次） */
  shipped: number;
  /** 订单数 − 实发数：正数为未发完，负数为超发 */
  diff: number;
  /** 超发差额（仅 shipped > ordered + 0.0001 时 > 0） */
  overShipped: number;
  /** 进度百分比（0~100，超发也封顶 100） */
  pct: number;
}

export interface ShipCompareResult {
  rows: ShipCompareRow[];
  /** 未按物料行填报（或行合计 < 批次总量）的件数合计 */
  unassigned: number;
  /** 完全没按行填报的批次数（部分填报只计件数、不额外计批次，与抽取前行为一致） */
  unassignedBatches: number;
}

/**
 * 按合同物料行汇总实发数量，并统计「归不到具体色/码」的件数与批次数。
 * 空 materials 直接返回空结果（与抽取前一致：没有合同行就没有对比表）。
 *
 * @param materials 合同明细行（含 id/item_name/color/size/qty）
 * @param shipments 发货批次（含 approval_status/qty/items[{ material_id, qty }]）
 */
export function shipCompare(
  materials: readonly any[] | null | undefined,
  shipments: readonly any[] | null | undefined,
): ShipCompareResult {
  const mats: readonly any[] = Array.isArray(materials) ? materials : [];
  const ships: readonly any[] = Array.isArray(shipments) ? shipments : [];
  if (!mats.length) return { rows: [], unassigned: 0, unassignedBatches: 0 };

  const shippedBy = new Map<number, number>();
  let unassigned = 0;
  let unassignedBatches = 0;
  for (const b of ships) {
    // 与后端 recalcShippedQty 同一口径：已驳回批次不计入实发（重提是另一批）
    if (b?.approval_status === 'REJECTED') continue;
    const items: readonly any[] = Array.isArray(b?.items) ? b.items : [];
    const lined = items.reduce((sm: number, it: any) => sm + (Number(it?.qty) || 0), 0);
    for (const it of items) {
      const mid = it?.material_id != null ? +it.material_id : null;
      if (mid == null) continue;
      shippedBy.set(mid, (shippedBy.get(mid) ?? 0) + (Number(it.qty) || 0));
    }
    // 整批没按行填 / 行合计小于批次总量（部分填报）：差额都算作归不到色码的部分
    const rest = (Number(b?.qty) || 0) - lined;
    if (rest > 0.0001) { unassigned += rest; if (!items.length) unassignedBatches += 1; }
  }

  const rows: ShipCompareRow[] = mats.map((m: any) => {
    const ordered = Number(m.qty) || 0;
    const shipped = shippedBy.get(+m.id) ?? 0;
    const diff = +(ordered - shipped).toFixed(4);
    // 超发阈值：严格 shipped > ordered + 0.0001（与方案/列表页原口径一致，微小尾差不标红）
    const over = shipped - ordered;
    return {
      material_id: m.id != null ? +m.id : undefined,
      item_name: m.item_name,
      color: m.color,
      size: m.size,
      ordered,
      shipped,
      diff,
      overShipped: over > 0.0001 ? +over.toFixed(4) : 0,
      pct: ordered > 0 ? Math.min(100, Math.round((shipped / ordered) * 100)) : 0,
    };
  });
  return { rows, unassigned: +unassigned.toFixed(4), unassignedBatches };
}
