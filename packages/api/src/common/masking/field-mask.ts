import { UserRole } from '@i9/types';

// 字段级角色脱敏（设计稿 F 系列 rec:0）：
//   版师(PATTERNMAKER)/打样(SAMPLE_MAKER) 不见「对客单价与毛利」及供应商成本；
//   结算「成本/毛利/净利」限 财务(FINANCE)/管理(ADMIN/SUPERVISOR)。
const MAKER_ROLES: string[] = [UserRole.PATTERNMAKER, UserRole.SAMPLE_MAKER];
const FINANCE_PRIVILEGED: string[] = [UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR];

function strip(rec: any, fields: string[]): void {
  if (!rec || typeof rec !== 'object') return;
  for (const f of fields) if (f in rec) rec[f] = null;
}

// 兼容三种载荷：数组、分页 {items,total,...}、单条记录（含自身 items/materials 子表）
// 关键：分页包裹无自身 id；单条明细有 id（避免把报价明细 items 误当分页项）
function eachRecord(payload: any, fn: (rec: any) => void): any {
  if (!payload || typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) { payload.forEach(fn); return payload; }
  if (Array.isArray(payload.items) && !('id' in payload)) { payload.items.forEach(fn); return payload; }
  fn(payload);
  return payload;
}

// 报价：对客单价/合计（版师/打样脱敏）
export function maskQuote(payload: any, role: string): any {
  if (!MAKER_ROLES.includes(role)) return payload;
  return eachRecord(payload, (q) => {
    strip(q, ['rmb_total', 'usd_total']);
    (q.items ?? []).forEach((it: any) => strip(it, ['rmb_price', 'usd_price', 'loss_amount']));
    (q.fees ?? []).forEach((f: any) => strip(f, ['rmb_price', 'usd_price']));
  });
}

// 订单：对客单价/金额（版师/打样脱敏）
export function maskOrder(payload: any, role: string): any {
  if (!MAKER_ROLES.includes(role)) return payload;
  return eachRecord(payload, (o) => {
    strip(o, ['unit_price', 'total_amount']);
    (o.po_details ?? []).forEach((line: any) => strip(line, ['unit_price', 'amount']));
    (o.po_totals ?? []).forEach((group: any) => strip(group, ['amount']));
    if (typeof o.matrix?.matrix_data === 'string') {
      try { o.matrix.matrix_data = JSON.parse(o.matrix.matrix_data); }
      catch { o.matrix.matrix_data = null; }
    }
    const pos = o.matrix?.matrix_data?.pos;
    if (Array.isArray(pos)) pos.forEach(line => strip(line, ['unit_price', 'amount']));
    (o.materials ?? []).forEach((m: any) => strip(m, ['unit_price', 'budget']));
  });
}

// 合同：供应商单价/金额=成本（版师/打样脱敏）
// B030（2026-09-20 审查）：只抹顶层与 materials[] 不够——盖章快照 snapshot_json.materials[]、
// 发货批次 shipments[]（amount/snapshot_unit_price）及批次物料行 items[] 里的单价原样返回，
// 版师查任一已盖章合同详情，成本价全在快照里。这里把三处一并抹掉。
const LINE_PRICE_FIELDS = ['unit_price', 'amount'];
const SHIPMENT_PRICE_FIELDS = ['amount', 'snapshot_unit_price'];
function maskContractSnapshot(c: any): void {
  let snap = c.snapshot_json;
  if (snap == null) return;
  // json 列经 TypeORM 出来是对象；万一是字符串就先解析，解析不了宁可整体抹掉也不能原样放出去
  if (typeof snap === 'string') {
    try { snap = JSON.parse(snap); } catch { c.snapshot_json = null; return; }
    c.snapshot_json = snap;
  }
  if (!snap || typeof snap !== 'object') return;
  strip(snap, ['total_amount']);
  (Array.isArray(snap.materials) ? snap.materials : []).forEach((m: any) => strip(m, LINE_PRICE_FIELDS));
  if (snap.original_snapshot && typeof snap.original_snapshot === 'object') {
    strip(snap.original_snapshot, ['total_amount']);
    (Array.isArray(snap.original_snapshot.materials) ? snap.original_snapshot.materials : [])
      .forEach((m: any) => strip(m, LINE_PRICE_FIELDS));
  }
  if (Array.isArray(snap.revisions)) {
    snap.revisions.forEach((r: any) => strip(r, ['old_total', 'new_total']));
  }
}
function maskContractRevision(rev: any): void {
  if (!rev || typeof rev !== 'object') return;
  const d = rev.details;
  if (!d || typeof d !== 'object') return;
  strip(d, ['old_total', 'new_total', 'diff_total']);
  (Array.isArray(d.before_materials) ? d.before_materials : []).forEach((m: any) => strip(m, LINE_PRICE_FIELDS));
  (Array.isArray(d.after_materials) ? d.after_materials : []).forEach((m: any) => strip(m, LINE_PRICE_FIELDS));
  if (d.diff && typeof d.diff === 'object') {
    (Array.isArray(d.diff.added) ? d.diff.added : []).forEach((m: any) => strip(m, LINE_PRICE_FIELDS));
    (Array.isArray(d.diff.removed) ? d.diff.removed : []).forEach((m: any) => strip(m, LINE_PRICE_FIELDS));
    (Array.isArray(d.diff.changed) ? d.diff.changed : []).forEach((ch: any) => {
      strip(ch.before, LINE_PRICE_FIELDS);
      strip(ch.after, LINE_PRICE_FIELDS);
      if (Array.isArray(ch.changes)) ch.changes = ch.changes.filter((t: string) => !String(t).startsWith('单价'));
    });
  }
  (Array.isArray(d.synced_shipments) ? d.synced_shipments : []).forEach((s: any) => {
    strip(s, ['old_unit_price', 'new_unit_price', 'old_amount', 'new_amount']);
  });
}
export function maskContract(payload: any, role: string): any {
  if (!MAKER_ROLES.includes(role)) return payload;
  return eachRecord(payload, (c) => {
    strip(c, ['total_amount', 'unit_price']); // unit_price：price-hint 这类扁平行的单价
    (c.materials ?? []).forEach((m: any) => strip(m, LINE_PRICE_FIELDS));
    maskContractSnapshot(c);
    (c.shipments ?? []).forEach((s: any) => {
      strip(s, SHIPMENT_PRICE_FIELDS);
      (s.items ?? []).forEach((it: any) => strip(it, LINE_PRICE_FIELDS));
    });
    if (c.pending_revision) maskContractRevision(c.pending_revision);
    (Array.isArray(c.revisions) ? c.revisions : []).forEach(maskContractRevision);
  });
}

// 工厂：银行账号/税号/开票联系方式（版师/打样脱敏；B030 同批、G4 提出）
// 版师/打样默认菜单里有「工厂」（老板定过的口径，不用 @Roles 砍），敏感字段靠这里抹——
// 合同金额对这两个角色已脱敏，工厂的明文银行账号/税号却还在，口径不一致。
// 【只抹这 8 个字段】开户行名称、注册资金、年销售额属于工厂档案的常规资料，不在本次范围内；
// 要扩范围请与业务确认后再加，别顺手把页面抹空
const FACTORY_SENSITIVE = [
  'bank_account', 'bank_account2',
  'tax_no', 'tax_no2',
  'invoice_phone', 'invoice_phone2',
  'invoice_address', 'invoice_address2',
];
export function maskFactory(payload: any, role: string): any {
  if (!MAKER_ROLES.includes(role)) return payload;
  return eachRecord(payload, (f) => strip(f, FACTORY_SENSITIVE));
}

// 结算：成本/毛利/净利（限财务/管理，其余角色脱敏）
const SETTLEMENT_SENSITIVE = [
  'gross_profit', 'gross_margin', 'net_profit', 'net_profit_ex_refund',
  'cost_per_unit_tax', 'cost_per_unit_extax', 'goods_amount_tax', 'goods_amount_extax',
  'breakeven_rate_tax', 'breakeven_rate_extax', 'finance_fee', 'total_cost', 'cost_per_unit',
  'unpaid_goods_tax', 'unpaid_count', 'final_profit', 'estimated_profit', 'profit_reviewed_by',
];
export function maskSettlement(payload: any, role: string): any {
  if (FINANCE_PRIVILEGED.includes(role)) return payload;
  return eachRecord(payload, (s) => {
    strip(s, SETTLEMENT_SENSITIVE);
    (s.costs ?? []).forEach((c: any) => strip(c, ['unit_price', 'amount']));
    if (s.material_costs) {
      strip(s.material_costs, ['confirmed', 'estimated', 'confirmed_per_piece', 'estimated_per_piece']);
      for (const row of s.material_costs.rows) strip(row, ['contract_amount', 'confirmed_amount', 'estimated_amount', 'paid_amount']);
      for (const row of s.material_costs.references) strip(row, ['amount']);
    }
  });
}
