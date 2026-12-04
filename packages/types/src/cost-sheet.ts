export interface CostSheetRowEdit {
  key: string;
  name?: string;
  usage?: number | null;
  ordered?: number | null;
  shipped?: number | null;
  price?: number | null;
  amount?: number | null;
  supplier?: string | null;
}
export interface CostSheetEdits {
  revision?: number;
  shipped_qty?: number | null;
  rows?: CostSheetRowEdit[];
}
export interface CostSheetDocument {
  id: string;
  type: 'contract' | 'reconciliation';
}
export interface CostSheetSource {
  key: string;
  name: string;
  category: string;
  color?: string;
  order_no?: string;
  source_order_qty?: number | null;
  contract_amount?: number | null;
  usage: number | null;
  ordered: number | null;
  shipped: number | null;
  price: number | null;
  confirmed: number | null;
  unresolved?: boolean;
  supplier: string;
  documents: string[];
}
const roundCost = (value: number) => Number(value.toFixed(4));
export function calculateCostSheet(
  source: CostSheetSource[],
  orderQty: number | null,
  actual: number | null,
  edits: CostSheetEdits = {},
) {
  const byKey = new Map((edits.rows || []).map((row) => [row.key, row]));
  const manual: CostSheetSource[] = (edits.rows || []).filter(row => isManualCostKey(row.key)).map(row => ({
    key: row.key, name: row.name || '其他费用', category: '手填费用', usage: null, ordered: null,
    shipped: null, price: null, confirmed: null, supplier: '', documents: [],
  }));
  const rows = [...source, ...manual].map((row) => {
    const edit = byKey.get(row.key) || { key: row.key };
    const usage = edit.usage === undefined ? row.usage : edit.usage;
    const basis = row.source_order_qty === undefined ? orderQty : row.source_order_qty;
    const ordered =
      edit.ordered !== undefined
        ? edit.ordered
        : row.category === '材料'
          ? usage == null || basis == null
            ? null
            : roundCost(usage * basis)
          : row.ordered;
    const price = edit.price === undefined ? row.price : edit.price;
    const shipped = edit.shipped === undefined ? row.shipped : edit.shipped;
    let amount = row.confirmed;
    if (amount == null || edit.price !== undefined || edit.shipped !== undefined) {
      amount = (row.unresolved && edit.price === undefined && edit.shipped === undefined) || price == null || shipped == null
        ? null : roundCost(price * shipped);
    }
    if (edit.amount !== undefined) amount = edit.amount;
    const supplier = edit.supplier === undefined ? row.supplier : edit.supplier;
    return { ...row, usage, ordered, shipped, price, amount, supplier, edited: byKey.has(row.key) };
  });
  const shipped = edits.shipped_qty === undefined ? actual : edits.shipped_qty;
  const known = rows.filter((row) => row.amount != null);
  const total = known.length ? roundCost(known.reduce((sum, row) => sum + Number(row.amount), 0)) : null;
  return {
    rows,
    shipped,
    total,
    missing: rows.length - known.length,
    unit: total != null && shipped ? roundCost(total / shipped) : null,
  };
}

export const isManualCostKey = (key: string) => /^manual-[a-f0-9]{32}$/.test(key);
