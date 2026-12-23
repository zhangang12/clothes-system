import type { CreateOrderMaterialDto } from './dto/create-order.dto';
import type { OrderMaterial } from './order-material.entity';

export interface MaterialFieldChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface ContractedMaterialDiff {
  id: number;
  item_name: string;
  contracts: string[];
  changes: MaterialFieldChange[];
  priceChanged: boolean;
  supplierChanged: boolean;
  affectsContract: boolean;
}

const str = (v: unknown) => String(v ?? '').trim();
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const sameNum = (a: number | null, b: number | null, eps = 1e-6) => {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) <= eps;
};
const fmtNum = (v: number | null) => (v === null ? '空' : String(Number(v.toFixed(4))));

export function cleanSpecs(specs: Record<string, string> | null | undefined): Record<string, string> | null {
  if (!specs || typeof specs !== 'object') return null;
  const entries = Object.entries(specs)
    .map(([k, v]) => [k, str(v)] as const)
    .filter(([, v]) => v !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? Object.fromEntries(entries) : null;
}

const specsStr = (specs: Record<string, string> | null | undefined) => {
  const c = cleanSpecs(specs);
  return c ? Object.entries(c).map(([k, v]) => `${k}:${v}`).join(' ') : '';
};

const SPLIT_LABEL: Record<string, string> = {
  NONE: '不拆',
  BY_COLOR: '按色',
  BY_SIZE: '按码',
  BY_BOTH: '按色+码',
  PER_COLOR: '按色单行',
};

const ROUND_LABEL = (v: number | null) => (v === 1 ? '向上取整' : v === 0 ? '不取整' : '默认');

function wasManualStored(orig: OrderMaterial): boolean {
  if (!(Number(orig.final_purchase) > 0)) return false;
  return orig.final_purchase_manual == null
    ? Number(orig.final_purchase) !== Number(orig.total_purchase)
    : Number(orig.final_purchase_manual) === 1;
}

/**
 * 合并已订材料行入参：若接口调用方省略了某些可选字段（strictly undefined），沿用库里原值，
 * 避免简化入参把历史字段误清空；前端显式传 '' 或 null 时按修改/清空处理。
 */
export function mergeContractedInput(orig: OrderMaterial, m: CreateOrderMaterialDto): CreateOrderMaterialDto {
  const merged: CreateOrderMaterialDto = {
    ...m,
    id: orig.id,
    quote_item_id: m.quote_item_id !== undefined ? m.quote_item_id : (orig.quote_item_id ?? undefined),
    item_name: m.item_name !== undefined ? m.item_name : orig.item_name,
    part: m.part !== undefined ? m.part : (orig.part ?? undefined),
    width: m.width !== undefined ? m.width : (orig.width ?? undefined),
    color: m.color !== undefined ? m.color : (orig.color ?? undefined),
    composition: m.composition !== undefined ? m.composition : (orig.composition ?? undefined),
    supplier: m.supplier !== undefined ? m.supplier : (orig.supplier ?? undefined),
    puller: m.puller !== undefined ? m.puller : (orig.puller ?? undefined),
    zipper_teeth: m.zipper_teeth !== undefined ? m.zipper_teeth : (orig.zipper_teeth ?? undefined),
    code_band: m.code_band !== undefined ? m.code_band : (orig.code_band ?? undefined),
    split_mode: m.split_mode !== undefined ? m.split_mode : (orig.split_mode || 'NONE'),
    size_specs: m.size_specs !== undefined ? m.size_specs : (orig.size_specs ?? undefined),
    unit: m.unit !== undefined ? m.unit : (orig.unit ?? undefined),
    net_usage: m.net_usage !== undefined ? m.net_usage : (orig.net_usage == null ? undefined : +orig.net_usage),
    loss_rate: m.loss_rate !== undefined ? m.loss_rate : (orig.loss_rate == null ? undefined : +orig.loss_rate),
    unit_price: m.unit_price !== undefined ? m.unit_price : (orig.unit_price == null ? undefined : +orig.unit_price),
    round_up: m.round_up !== undefined ? m.round_up : (orig.round_up ?? undefined),
  };
  return merged;
}

/**
 * 若已订材料行本身没有任何公式或属性变动，且用户未手填新的最终采购量，
 * 保持历史记录原有的 final_purchase / final_purchase_manual / total_purchase / budget，
 * 避免只改了其他未订行时，把老单未进一的自动采购量误判成“改了已订行”。
 */
export function preserveUntouchedHistoricalPurchase(
  orig: OrderMaterial,
  input: CreateOrderMaterialDto,
  built: OrderMaterial,
): void {
  const formulaSame =
    str(built.item_name) === str(orig.item_name)
    && str(built.color) === str(orig.color)
    && str(built.unit) === str(orig.unit)
    && (built.split_mode || 'NONE') === (orig.split_mode || 'NONE')
    && sameNum(num(built.net_usage), num(orig.net_usage))
    && sameNum(num(built.loss_rate), num(orig.loss_rate), 1e-4)
    && (built.round_up ?? null) === (orig.round_up ?? null)
    && specsStr(built.size_specs) === specsStr(orig.size_specs);

  if (!formulaSame) return;

  const userSentManual = input.final_purchase_manual === 1 && Number(input.final_purchase) > 0;
  if (userSentManual) return;

  // 若原行本身不是手填（含老单 final_purchase_manual=NULL 且 final=total），且前端处于自动态未手改，原样保留
  const origWasManual = wasManualStored(orig);
  if (!origWasManual && (input.final_purchase_manual === 0 || input.final_purchase_manual === undefined) && !(Number(input.final_purchase) > 0)) {
    built.total_purchase = orig.total_purchase;
    built.final_purchase = orig.final_purchase;
    built.final_purchase_manual = orig.final_purchase_manual;
    built.loss_usage = orig.loss_usage;
    built.qty = orig.qty;
    const price = num(built.unit_price);
    built.budget = price ? +(Number(orig.final_purchase ?? 0) * price).toFixed(4) : null;
  }
}

export function diffContractedMaterial(
  orig: OrderMaterial,
  next: OrderMaterial,
  contracts: string[],
): ContractedMaterialDiff | null {
  const changes: MaterialFieldChange[] = [];
  const addText = (field: string, label: string, a: unknown, b: unknown) => {
    const sa = str(a), sb = str(b);
    if (sa !== sb) changes.push({ field, label, before: sa || '空', after: sb || '空' });
  };
  const addNum = (field: string, label: string, a: unknown, b: unknown, eps = 1e-6) => {
    const na = num(a), nb = num(b);
    if (!sameNum(na, nb, eps)) changes.push({ field, label, before: fmtNum(na), after: fmtNum(nb) });
  };

  addText('item_name', '品名', orig.item_name, next.item_name);
  addText('part', '部位', orig.part, next.part);
  addText('width', '门幅/尺寸', orig.width, next.width);
  addText('color', '颜色', orig.color, next.color);
  addText('composition', '成份', orig.composition, next.composition);
  addText('supplier', '供应商', orig.supplier, next.supplier);
  addText('puller', '拉头', orig.puller, next.puller);
  addText('zipper_teeth', '拉齿', orig.zipper_teeth, next.zipper_teeth);
  addText('code_band', '码带', orig.code_band, next.code_band);
  addText('unit', '单位', orig.unit, next.unit);

  const smA = orig.split_mode || 'NONE';
  const smB = next.split_mode || 'NONE';
  if (smA !== smB) {
    changes.push({ field: 'split_mode', label: '拆分方式', before: SPLIT_LABEL[smA] ?? smA, after: SPLIT_LABEL[smB] ?? smB });
  }
  const spA = specsStr(orig.size_specs);
  const spB = specsStr(next.size_specs);
  if (spA !== spB) {
    changes.push({ field: 'size_specs', label: '各码尺寸', before: spA || '空', after: spB || '空' });
  }

  addNum('net_usage', '单件耗用', orig.net_usage, next.net_usage);
  addNum('loss_rate', '损耗%', orig.loss_rate, next.loss_rate, 1e-4);
  addNum('unit_price', '单价', orig.unit_price, next.unit_price);
  addNum('final_purchase', '最终采购量', orig.final_purchase, next.final_purchase);

  const ruA = orig.round_up == null ? null : Number(orig.round_up);
  const ruB = next.round_up == null ? null : Number(next.round_up);
  if (ruA !== ruB) {
    changes.push({ field: 'round_up', label: '取整规则', before: ROUND_LABEL(ruA), after: ROUND_LABEL(ruB) });
  }

  if (!changes.length) return null;

  const fieldSet = new Set(changes.map((c) => c.field));
  const priceChanged = fieldSet.has('unit_price');
  const supplierChanged = fieldSet.has('supplier');
  const affectsContract = [
    'item_name', 'color', 'unit', 'supplier', 'split_mode', 'size_specs',
    'net_usage', 'loss_rate', 'unit_price', 'final_purchase', 'round_up',
  ].some((f) => fieldSet.has(f));

  return {
    id: Number(orig.id),
    item_name: str(next.item_name) || str(orig.item_name),
    contracts,
    changes,
    priceChanged,
    supplierChanged,
    affectsContract,
  };
}

export function formatMaterialAuditSummary(diffs: ContractedMaterialDiff[], side: 'before' | 'after', syncedNos?: string[]): string {
  const parts = diffs.map((d) => {
    const items = d.changes.map((c) => `${c.label}:${side === 'before' ? c.before : c.after}`).join(',');
    return `${d.item_name}(${items})`;
  });
  const suffix = side === 'after' && syncedNos?.length ? ` [同步合同:${syncedNos.join('、')}]` : '';
  return (parts.join('；') + suffix).slice(0, 500);
}
