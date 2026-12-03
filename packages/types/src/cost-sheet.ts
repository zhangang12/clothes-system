export interface CostSheetRowEdit {
  key: string;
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
export interface CostSheetSource {
  key: string;
  name: string;
  category: string;
  color?: string;
  usage: number | null;
  ordered: number | null;
  shipped: number | null;
  price: number | null;
  confirmed: number | null;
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
  const rows = source.map((row) => {
    const edit = byKey.get(row.key) || { key: row.key };
    const usage = edit.usage === undefined ? row.usage : edit.usage;
    const ordered =
      edit.ordered !== undefined
        ? edit.ordered
        : row.category === '材料'
          ? usage == null || orderQty == null
            ? null
            : roundCost(usage * orderQty)
          : row.ordered;
    const price = edit.price === undefined ? row.price : edit.price;
    const shipped = edit.shipped === undefined ? row.shipped : edit.shipped;
    let amount = row.confirmed;
    if (amount == null || edit.price !== undefined || edit.shipped !== undefined) {
      amount = price == null || shipped == null ? null : roundCost(price * shipped);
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
