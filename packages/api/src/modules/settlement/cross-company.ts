import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { invoiceCurrency } from './settlement-currency';

export type SettlementScope = 'SINGLE' | 'CROSS_COMPANY';
export const CROSS_COMPANY_ROLES = ['ADMIN', 'FINANCE', 'SUPERVISOR'];
export function canAccessCrossCompany(role?: string | null): boolean {
  return CROSS_COMPANY_ROLES.includes(String(role ?? ''));
}

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const r2 = (n: number) => +Number(n).toFixed(2);
const r4 = (n: number) => +Number(n).toFixed(4);
export function shareCents(total:number,weights:number[],target:number) {
  const sum=weights.reduce((x,y)=>x+BigInt(y),BigInt(0));
  if(sum<=0||weights.some(n=>n<0))throw new BadRequestException('请核实各款开票货值。');
  let remaining=total;
  for(let i=0;i<weights.length;i++){
    const n=i===weights.length-1?remaining:Math.min(remaining,Number((BigInt(total)*BigInt(weights[i])+sum/BigInt(2))/sum));
    if(i===target)return n;
    remaining-=n;
  }
  return 0;
}
const taxDenom = (rate: number) => {
  const d = 1 + (Number(rate) || 0) / 100;
  return d > 0 ? d : 1;
};
const extaxOf = (amount: number, hasInvoice: number | undefined, rate: number) =>
  hasInvoice === 0 ? amount : amount / taxDenom(rate);

export interface CompanyProfileLite {
  id: number;
  name: string;
  short_name?: string | null;
  tax_no?: string | null;
}

export interface CrossCompanyLoadParams {
  order: {
    id: number;
    order_no?: string | null;
    style_no?: string | null;
    currency?: string | null;
    company_id?: number | string | null;
  };
  exportCompanyId: number;
  costCompanyId: number;
  styleNo?: string;
  contractIds?: number[];
  internalFactoryIds?: number[];
  /** 当前结算单ID：查询「已被其他结算单引用」的合同时排除本单 */
  settlementId?: number;
  vatRate: number;
}

/** 公司名/简称归一化：去空白、括号与常见分隔符，便于识别集团内部互为供需方的主体。 */
export function normalizeCompanyName(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s()（）·.,，、\-]/g, '');
}

const COMPANY_SUFFIX_RE = /(?:有限责任公司|股份有限公司|有限公司|公司|集团|工厂|厂)$/;
const GENERIC_NAME_TOKENS = new Set([
  '中国', '江苏', '南京', '苏州', '杭州', '浙江', '上海', '北京', '广东', '国内',
  '集团', '公司', '有限', '工厂', '服装', '服饰', '制衣', '针织', '梭织', '纺织',
  '面料', '辅料', '加工', '制造', '生产', '贸易', '实业', '科技', '发展', '体育',
  '户外', '用品', '供应链', '进出口', '商贸', '工贸',
]);
const GENERIC_TOKEN_RE = /^(?:有限责任公司|股份有限公司|有限公司|公司|集团|工厂|厂|服装|服饰|制衣|针织|梭织|纺织|面料|辅料|加工|制造|生产|贸易|实业|科技|发展|体育|户外|用品|供应链|进出口|商贸|工贸|有限|中国|江苏|南京|苏州|杭州|浙江|上海|北京|广东)+$/;

function stripCompanySuffix(normalized: string): string {
  let text = normalized;
  for (let index = 0; index < 3; index++) {
    const next = text.replace(COMPANY_SUFFIX_RE, '');
    if (next === text) break;
    text = next;
  }
  return text;
}

function nameVariants(value: unknown): string[] {
  const full = normalizeCompanyName(value);
  const core = stripCompanySuffix(full);
  return [...new Set([full, core].filter(Boolean))];
}

function isSpecificToken(token: string): boolean {
  return token.length >= 2 && !GENERIC_NAME_TOKENS.has(token) && !GENERIC_TOKEN_RE.test(token);
}

function variantsMatch(left: string[], right: string[]): boolean {
  for (const a of left) {
    for (const b of right) {
      if (a === b) return true;
      const shorter = a.length <= b.length ? a : b;
      const longer = a.length <= b.length ? b : a;
      // 包含关系防误杀：短串必须是有辨识度的主体名（至少 2 字且不是「服装/公司/贸易」等通名）
      if (isSpecificToken(shorter) && longer.includes(shorter)) return true;
    }
  }
  return false;
}

type Supplier = { name?: string | null; short_name?: string | null; tax_no?: string | null };
/** 只有税号相符才自动抵消。缺税号时名称匹配仅生成待核对候选。 */
export function matchInternalProfile(factory: Supplier | null | undefined, profiles: CompanyProfileLite[]) {
  const tax = factory?.tax_no?.trim().toUpperCase();
  return tax ? profiles.find(p => p.tax_no?.trim().toUpperCase() === tax) ?? null : null;
}

export function possibleInternalProfile(factory: Supplier, profiles: CompanyProfileLite[]) {
  if (factory.tax_no?.trim()) return null;
  const factoryVariants = [...new Set([
    ...nameVariants(factory.name),
    ...nameVariants(factory.short_name),
  ])];
  if (!factoryVariants.length) return null;
  const byName = profiles.find(profile => {
    const profileVariants = [...new Set([
      ...nameVariants(profile.name),
      ...nameVariants(profile.short_name),
    ])];
    return variantsMatch(factoryVariants, profileVariants);
  });
  return byName ?? null;
}

function classifyFee(name: unknown): 'freight' | 'express' | 'sample' | 'other' {
  const text = String(name ?? '');
  if (/运|货代|物流|拖车|报关/.test(text)) return 'freight';
  if (/快递|快邮|邮寄|邮费/.test(text)) return 'express';
  if (/打样|样品|样衣/.test(text)) return 'sample';
  return 'other';
}

function profileLabel(profile: CompanyProfileLite | undefined): string {
  return profile?.short_name?.trim() || profile?.name || '';
}

function profileInfo(profile: CompanyProfileLite) {
  return { id: Number(profile.id), name: profile.name, short_name: profileLabel(profile), label: profileLabel(profile) };
}

/**
 * 跨公司合并结算数据拉取（只读）：
 *  - 收入/收汇/结汇/扣费/退税：仅取出口主体（当前公司）的出口发票、收汇、费用与退税核销记录；
 *  - 成本/合同/付款/外部费用：仅限定在 exportCompanyId / costCompanyId 双主体内按 order_id（可选款号、手动合同）取数；
 *  - 集团内部互为供需方的购销合同、内部对账与内部付款自动标记并排除出合并成本；
 *    「内部开给出口主体的退税专票」保留展示供退税核验，但不计入成本。
 */
export async function loadCrossCompanySnapshot(manager: EntityManager, params: CrossCompanyLoadParams) {
  const exportCompanyId = Number(params.exportCompanyId);
  const costCompanyId = Number(params.costCompanyId);
  const orderId = Number(params.order.id);
  const profilesRaw: any[] = await manager.query(
    'SELECT id,name,short_name,tax_no FROM company_profile WHERE deleted=0 ORDER BY id',
  );
  const profiles: CompanyProfileLite[] = profilesRaw.map(row => ({
    id: Number(row.id), name: String(row.name ?? ''), short_name: row.short_name ?? null, tax_no: row.tax_no ?? null,
  }));
  const profileMap = new Map(profiles.map(profile => [profile.id, profile]));
  const exportProfile = profileMap.get(exportCompanyId);
  const costProfile = profileMap.get(costCompanyId);
  if (!exportProfile || !costProfile) {
    throw new BadRequestException('所选双主体不存在或已删除，请重新核对出口主体与成本主体。');
  }
  if (exportCompanyId === costCompanyId) {
    throw new BadRequestException('成本主体不能与出口主体相同。');
  }

  const pair = [exportProfile, costProfile];
  const approved = new Set(params.internalFactoryIds ?? []);
  const candidates = new Map<number, { id: number; name: string; company: string; confirmed: boolean }>();
  function internalSupplier(row: any) {
    const supplier = {
      name: row.supplier_name ?? row.factory_name,
      short_name: row.supplier_short_name ?? row.factory_short_name,
      tax_no: row.supplier_tax_no ?? row.factory_tax_no,
    };
    const exact = matchInternalProfile(supplier, pair);
    if (exact || supplier.tax_no?.trim()) return exact;
    const possible = possibleInternalProfile(supplier, pair);
    const id = Number(row.factory_id);
    if (!possible || !id) return null;
    candidates.set(id, { id, name: supplier.name, company: possible.name, confirmed: approved.has(id) });
    return approved.has(id) ? possible : null;
  }

  const requestedContractIds = [...new Set((params.contractIds ?? []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  const styleFilter = String(params.styleNo ?? '').trim();
  const relations: string[] = ['c.order_id = ?'];
  const relationParams: unknown[] = [orderId];
  if (styleFilter) {
    relations.push('c.style_nos LIKE ?');
    relationParams.push('%' + styleFilter + '%');
  }
  if (requestedContractIds.length) {
    relations.push('c.id IN (?)');
    relationParams.push(requestedContractIds);
  }
  const contractRows: any[] = await manager.query(
    `SELECT c.id,c.contract_no,c.type,c.total_amount,c.company_id,c.factory_id,c.order_id,c.style_nos,c.status,c.vat_rate,
            f.name AS supplier_name, f.short_name AS supplier_short_name, f.tax_no AS supplier_tax_no
       FROM contract c
       LEFT JOIN factory f ON f.id=c.factory_id AND f.deleted=0
      WHERE c.deleted=0 AND c.company_id IN (?,?) AND c.status <> 'CANCELLED'
        AND (${relations.join(' OR ')})
      ORDER BY c.company_id, c.id`,
    [exportCompanyId, costCompanyId, ...relationParams],
  );
  if (requestedContractIds.length) {
    const found = new Set(contractRows.map(row => Number(row.id)));
    const missing = requestedContractIds.filter(id => !found.has(id));
    if (missing.length) {
      throw new BadRequestException('手动选择的合同不存在、已作废或不属于所选双主体：' + missing.join('、'));
    }
  }
  // 自动纳入成本的合同必须明确挂在本订单（order_id）或被人工勾选（contract_ids）；
  // 仅按 style_no 命中的同款其他订单/未挂订单合同只作为候选返回，绝不静默计入成本。
  const selectedRows = contractRows.filter(row =>
    (row.order_id != null && Number(row.order_id) === orderId) || requestedContractIds.includes(Number(row.id)));
  const candidateRows = contractRows.filter(row => !selectedRows.includes(row));
  const allContractIds = [...new Set(contractRows.map(row => Number(row.id)))];
  const referencedByContract = new Map<number, string[]>();
  if (allContractIds.length) {
    const refParams: unknown[] = [allContractIds];
    let excludeCurrent = '';
    if (params.settlementId != null && Number(params.settlementId) > 0) {
      excludeCurrent = ' AND s.id <> ?';
      refParams.push(Number(params.settlementId));
    }
    const refRows: any[] = await manager.query(
      `SELECT DISTINCT r.contract_id, s.settlement_no, s.id
         FROM settlement_cost sc
         JOIN settlement s ON s.id=sc.settlement_id AND s.deleted=0
         JOIN reconciliation r ON r.reconcile_no=sc.reconcile_no AND r.deleted=0
        WHERE r.contract_id IN (?)${excludeCurrent}
        ORDER BY r.contract_id, s.id`,
      refParams,
    );
    for (const ref of refRows) {
      const contractId = Number(ref.contract_id);
      const list = referencedByContract.get(contractId) ?? [];
      if (ref.settlement_no && !list.includes(String(ref.settlement_no))) list.push(String(ref.settlement_no));
      referencedByContract.set(contractId, list);
    }
  }
  const mapContract = (row: any) => {
    const sourceProfile = profileMap.get(Number(row.company_id));
    const internalProfile = internalSupplier(row);
    const internal = !!internalProfile;
    return {
      id: Number(row.id),
      contract_no: String(row.contract_no ?? ''),
      type: String(row.type ?? ''),
      total_amount: r2(num(row.total_amount)),
      company_id: Number(row.company_id),
      source_company_id: Number(row.company_id),
      source_company_name: sourceProfile?.name ?? '',
      source_company_short_name: profileLabel(sourceProfile),
      order_id: row.order_id == null ? null : Number(row.order_id),
      style_nos: row.style_nos ?? null,
      supplier_name: row.supplier_name ?? '',
      supplier_short_name: row.supplier_short_name ?? row.supplier_name ?? '',
      internal,
      internal_transaction: internal,
      internal_reason: internal ? `内部往来（${profileLabel(internalProfile ?? undefined)}）· 不计成本` : null,
    };
  };
  const contracts = selectedRows.map(row => {
    const byOrder = row.order_id != null && Number(row.order_id) === orderId;
    const byManual = requestedContractIds.includes(Number(row.id));
    return {
      ...mapContract(row),
      selection_source: byOrder && byManual ? 'ORDER+MANUAL' : byOrder ? 'ORDER' : 'MANUAL',
      referenced_by_settlements: referencedByContract.get(Number(row.id)) ?? [],
    };
  });
  const candidate_contracts = candidateRows.map(row => ({
    ...mapContract(row),
    selection_source: 'STYLE_NO_CANDIDATE',
    requires_manual_confirmation: true,
    candidate_reason: `仅按款号「${styleFilter}」匹配到同款其他订单/未挂订单合同，需人工勾选确认后才计入成本`,
    referenced_by_settlements: referencedByContract.get(Number(row.id)) ?? [],
  }));

  const contractIds = contracts.map(contract => contract.id);
  const internalContractIds = new Set(contracts.filter(contract => contract.internal).map(contract => contract.id));
  const internalReasonByContract = new Map(contracts.filter(contract => contract.internal).map(contract => [contract.id, contract.internal_reason]));
  let reconciliationRows: any[] = [];
  if (contractIds.length) {
    reconciliationRows = await manager.query(
      `SELECT r.id,r.factory_id,r.reconcile_no,r.contract_id,r.type,r.status,r.total_amount,r.tax_rate,r.has_invoice,
              r.company_id,r.style_no,r.invoice_no,r.description,
              COALESCE((SELECT SUM(rs.qty) FROM reconciliation_shipment rs WHERE rs.reconcile_id=r.id),0) AS qty,
              f.name AS supplier_name, f.short_name AS supplier_short_name, f.tax_no AS supplier_tax_no,
              c.contract_no, c.company_id AS contract_company_id
         FROM reconciliation r
         JOIN contract c ON c.id=r.contract_id
         LEFT JOIN factory f ON f.id=r.factory_id
        WHERE r.deleted=0 AND r.company_id IN (?,?) AND r.contract_id IN (?)
          AND r.type='CONTRACT' AND r.status IN ('PAID','CONFIRMED')
        ORDER BY r.company_id, r.id`,
      [exportCompanyId, costCompanyId, contractIds],
    );
  }
  const reconciliations = reconciliationRows.map(row => {
    const sourceProfile = profileMap.get(Number(row.company_id));
    const internalProfile = internalSupplier(row);
    const contractId = Number(row.contract_id);
    const internal = !!internalProfile || internalContractIds.has(contractId);
    const internalReason = internalProfile
      ? `内部往来（${profileLabel(internalProfile)}）· 不计成本`
      : internalReasonByContract.get(contractId) ?? (internal ? '内部往来 · 不计成本' : null);
    const qty = num(row.qty);
    const amount = r2(num(row.total_amount));
    const rate = row.tax_rate != null ? num(row.tax_rate) : Number(params.vatRate);
    const hasInvoice = row.has_invoice == null ? 1 : Number(row.has_invoice);
    return {
      id: Number(row.id),
      reconcile_no: String(row.reconcile_no ?? ''),
      contract_id: contractId,
      contract_no: String(row.contract_no ?? ''),
      status: String(row.status ?? ''),
      total_amount: amount,
      tax_rate: rate,
      has_invoice: hasInvoice,
      qty: qty > 0 ? r4(qty) : null,
      unit_price: qty > 0 ? r4(amount / qty) : null,
      company_id: Number(row.company_id),
      source_company_id: Number(row.company_id),
      source_company_name: sourceProfile?.name ?? '',
      source_company_short_name: profileLabel(sourceProfile),
      supplier_name: row.supplier_name ?? '',
      internal,
      internal_transaction: internal,
      internal_reason: internalReason,
      include_in_cost: !internal && String(row.status) === 'PAID',
    };
  });

  // 成本明细只有非内部往来、且已付款（PAID）的计入总货款；已确认未付带 included=0 灰显
  const cost_rows = reconciliations
    .filter(reconciliation => !reconciliation.internal)
    .map(reconciliation => ({
      cost_name: '对账 ' + reconciliation.reconcile_no,
      amount: r4(reconciliation.total_amount),
      has_invoice: reconciliation.has_invoice,
      tax_rate: reconciliation.tax_rate,
      reconcile_no: reconciliation.reconcile_no,
      supplier_name: reconciliation.supplier_name || null,
      pay_status: reconciliation.status,
      qty: reconciliation.qty,
      unit_price: reconciliation.unit_price,
      source: 'AUTO',
      included: reconciliation.status === 'PAID' ? 1 : 0,
      source_company_id: reconciliation.source_company_id,
      source_company_name: reconciliation.source_company_name,
      source_company_short_name: reconciliation.source_company_short_name,
      internal_transaction: false,
      _contract_id: reconciliation.contract_id,
    }));
  let paidTax = 0;
  let paidExtax = 0;
  let refundableExtax = 0;
  let unpaidTax = 0;
  let unpaidCount = 0;
  for (const row of cost_rows) {
    const amount = Number(row.amount);
    const rate = Number(row.tax_rate);
    if (Number(row.included)) {
      paidTax += amount;
      paidExtax += extaxOf(amount, row.has_invoice, rate);
      refundableExtax += row.has_invoice === 0 ? 0 : amount / (1 + rate / 100);
    } else {
      unpaidTax += amount;
      unpaidCount += 1;
    }
  }

  // ── 外部费用（无合同对账）：双主体内按款号拉取，内部往来同样剔除 ──
  const feeStyle = String(params.order.style_no ?? params.styleNo ?? '').trim();
  let feeRowsRaw: any[] = [];
  if (feeStyle) {
    feeRowsRaw = await manager.query(
      `SELECT r.id,r.factory_id,r.reconcile_no,r.status,r.total_amount,r.tax_rate,r.has_invoice,r.company_id,r.style_no,r.description,r.sub_type,
              f.name AS supplier_name, f.short_name AS supplier_short_name, f.tax_no AS supplier_tax_no
         FROM reconciliation r
         LEFT JOIN factory f ON f.id=r.factory_id
        WHERE r.deleted=0 AND r.type='NO_CONTRACT' AND r.status IN ('PAID','CONFIRMED')
          AND r.company_id IN (?,?) AND COALESCE(r.sub_type,'') <> 'PREPAY'
          AND COALESCE(NULLIF(r.style_no,''),'') = ?
        ORDER BY r.company_id, r.id`,
      [exportCompanyId, costCompanyId, feeStyle],
    );
  }
  const feeItemsByReconcile = new Map<number, Array<{ name: string; amount: number }>>();
  if (feeRowsRaw.length) {
    const feeIds = feeRowsRaw.map(row => Number(row.id));
    const feeItemRows: any[] = await manager.query(
      `SELECT reconcile_id,expense_name,amount FROM reconciliation_expense_item
        WHERE reconcile_id IN (?) AND style_no = ? ORDER BY id`,
      [feeIds, feeStyle],
    );
    for (const item of feeItemRows) {
      const id = Number(item.reconcile_id);
      const list = feeItemsByReconcile.get(id) ?? [];
      list.push({ name: String(item.expense_name ?? ''), amount: num(item.amount) });
      feeItemsByReconcile.set(id, list);
    }
  }
  const externalFeeRows = feeRowsRaw.map(row => {
    const sourceProfile = profileMap.get(Number(row.company_id));
    const internalProfile = internalSupplier(row);
    const internal = !!internalProfile;
    const amount = r2(num(row.total_amount));
    return {
      id: Number(row.id),
      reconcile_no: String(row.reconcile_no ?? ''),
      status: String(row.status ?? ''),
      amount,
      tax_rate: row.tax_rate != null ? num(row.tax_rate) : null,
      has_invoice: row.has_invoice == null ? 0 : Number(row.has_invoice),
      style_no: row.style_no ?? null,
      description: row.description ?? null,
      bucket: classifyFee(row.description),
      source_company_id: Number(row.company_id),
      source_company_name: sourceProfile?.name ?? '',
      source_company_short_name: profileLabel(sourceProfile),
      supplier_name: row.supplier_name ?? '',
      internal,
      internal_transaction: internal,
      internal_reason: internal ? `内部往来（${profileLabel(internalProfile ?? undefined)}）· 不计成本` : null,
      index: Number(row.id),
    };
  });
  const feeBuckets = { freight: 0, express: 0, sample: 0, other: 0 };
  const nonInternalFees = externalFeeRows.filter(row => !row.internal);
  for (const row of nonInternalFees) {
    let rowItemSum = 0;
    for (const item of feeItemsByReconcile.get(row.id) ?? []) {
      feeBuckets[classifyFee(item.name)] += item.amount;
      rowItemSum += item.amount;
    }
    if (row.amount > rowItemSum + 0.005) {
      feeBuckets[classifyFee(row.description)] += row.amount - rowItemSum;
    }
  }
  // 同款号多订单按出货件数占比分摊无合同外部费用（单订单时 feeShare = 1）
  let feeShare = 1;
  if (feeStyle && nonInternalFees.length) {
    const siblingOrders: Array<{ id: number | string }> = await manager.query(
      `SELECT id FROM order_main WHERE deleted=0 AND company_id IN (?,?) AND style_no=?`,
      [exportCompanyId, costCompanyId, feeStyle],
    );
    const siblingIds = [...new Set(siblingOrders.map(row => Number(row.id)).filter(id => id > 0))];
    if (siblingIds.length > 1 && siblingIds.includes(orderId)) {
      const shipRows: Array<{ order_id: number | string; qty: number | string }> = await manager.query(
        `SELECT order_id, COALESCE(SUM(qty),0) AS qty FROM order_shipment WHERE order_id IN (?) GROUP BY order_id`,
        [siblingIds],
      );
      const qtyByOrder = new Map(shipRows.map(row => [Number(row.order_id), num(row.qty)]));
      const totalQty = siblingIds.reduce((sum, id) => sum + (qtyByOrder.get(id) ?? 0), 0);
      feeShare = totalQty > 0 ? (qtyByOrder.get(orderId) ?? 0) / totalQty : 1 / siblingIds.length;
    }
  }
  const periodBuckets = {
    freight: r4(feeBuckets.freight * feeShare), express: r4(feeBuckets.express * feeShare),
    sample: r4(feeBuckets.sample * feeShare), other: r4(feeBuckets.other * feeShare),
  };
  const externalFeeTotal = r4(nonInternalFees.reduce((sum, row) => sum + row.amount, 0) * feeShare);

  // ── 内部付款（仅标记与展示，不进入合并成本） ──
  const reconciliationIds = reconciliations.map(row => row.id);
  let payments: any[] = [];
  if (contractIds.length || reconciliationIds.length) {
    const cond: string[] = [];
    const payParams: unknown[] = [];
    if (contractIds.length) { cond.push('pr.contract_id IN (?)'); payParams.push(contractIds); }
    if (reconciliationIds.length) { cond.push('pr.reconcile_id IN (?)'); payParams.push(reconciliationIds); }
    const paymentRows: any[] = await manager.query(
      `SELECT pr.id,pr.pr_no,pr.type,pr.contract_id,pr.reconcile_id,pr.factory_id,pr.amount,pr.prepay_offset,
              pr.actual_pay,pr.paid_total,pr.approval_status,pr.company_id,
              f.name AS factory_name, f.short_name AS factory_short_name, f.tax_no AS factory_tax_no
         FROM payment_request pr
         LEFT JOIN factory f ON f.id=pr.factory_id
        WHERE pr.deleted=0 AND pr.approval_status <> 'VOIDED' AND pr.company_id IN (?,?)
          AND (${cond.join(' OR ')})
        ORDER BY pr.id`,
      [exportCompanyId, costCompanyId, ...payParams],
    );
    payments = paymentRows.map(row => {
      const sourceProfile = profileMap.get(Number(row.company_id));
      const internalProfile = internalSupplier(row);
      const internal = !!internalProfile;
      return {
        id: Number(row.id),
        pr_no: String(row.pr_no ?? ''),
        type: String(row.type ?? ''),
        contract_id: row.contract_id == null ? null : Number(row.contract_id),
        reconcile_id: row.reconcile_id == null ? null : Number(row.reconcile_id),
        amount: r2(num(row.amount)),
        paid_total: r2(num(row.paid_total)),
        approval_status: String(row.approval_status ?? ''),
        source_company_id: Number(row.company_id),
        source_company_name: sourceProfile?.name ?? '',
        source_company_short_name: profileLabel(sourceProfile),
        factory_name: row.factory_name ?? '',
        internal,
        internal_transaction: internal,
        internal_reason: internal ? `内部往来付款（${profileLabel(internalProfile ?? undefined)}）· 不计成本` : null,
      };
    });
  }

  // ── 收入/收汇/结汇/扣费/退税：只取出口主体（当前公司）记录 ──
  const invoiceRows: any[] = await manager.query(
    `SELECT e.id,e.invoice_no,e.total_amount,e.currency,DATE_FORMAT(e.invoice_date,'%Y-%m-%d') AS invoice_date,
            e.company_id,
            COALESCE((SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id=e.id),0) AS receipt_total,
            COALESCE((SELECT SUM(r.conversion_amount) FROM invoice_receipt r WHERE r.invoice_id=e.id),0) AS conversion_total,
            COALESCE((SELECT SUM(r.available_cny) FROM invoice_receipt r WHERE r.invoice_id=e.id),0) AS available_cny,
            COALESCE((SELECT SUM(f.amount) FROM invoice_receipt_fee f WHERE f.invoice_id=e.id AND f.status='CONFIRMED' AND f.payer='COMPANY'),0) AS confirmed_fee,
            COALESCE(SUM(i.amount),0) AS order_amount
       FROM export_invoice e
       JOIN export_invoice_item i ON i.invoice_id=e.id
      WHERE e.deleted=0 AND e.company_id=? AND i.order_id=?
      GROUP BY e.id ORDER BY e.id`,
    [exportCompanyId, orderId],
  );
  const sourceCurrency = invoiceCurrency(invoiceRows);
  const mixed = !!sourceCurrency.currency_issue;
  let invoiceOrderAmountUsd = 0;
  let receiptOrderAmountUsd = 0;
  let availableCnyAllocated = 0;
  let confirmedFeeAllocated = 0;
  const invoiceShareByNo = new Map<string, number>();
  const exportInvoices = invoiceRows.map(row => {
    const total = r2(num(row.total_amount));
    const orderAmount = r2(num(row.order_amount));
    const receiptTotal = r2(num(row.receipt_total));
    const share = total > 0 ? orderAmount / total : 0;
    const invoiceNo = String(row.invoice_no ?? '');
    if (invoiceNo) invoiceShareByNo.set(invoiceNo, share);
    const receiptAllocated = r2(receiptTotal * share);
    const availableCny = r2(num(row.available_cny));
    const availableCnyAllocatedRow = r2(availableCny * share);
    const confirmedFee = r2(num(row.confirmed_fee));
    const confirmedFeeAllocatedRow = r2(confirmedFee * share);
    if (!mixed) {
      invoiceOrderAmountUsd += orderAmount;
      receiptOrderAmountUsd += receiptAllocated;
      confirmedFeeAllocated += confirmedFeeAllocatedRow;
    }
    availableCnyAllocated += availableCnyAllocatedRow;
    return {
      id: Number(row.id),
      invoice_no: String(row.invoice_no ?? ''),
      total_amount: total,
      currency: row.currency ?? null,
      invoice_date: row.invoice_date ?? null,
      order_amount: orderAmount,
      receipt_total: receiptTotal,
      receipt_allocated: receiptAllocated,
      conversion_total: r2(num(row.conversion_total)),
      available_cny: availableCny,
      available_cny_allocated: availableCnyAllocatedRow,
      confirmed_fee: confirmedFee,
      confirmed_fee_allocated: confirmedFeeAllocatedRow,
      source_company_id: exportProfile.id,
      source_company_name: exportProfile.name,
      source_company_short_name: profileLabel(exportProfile),
    };
  });
  const exportInvoiceIds = exportInvoices.map(invoice => invoice.id);
  const receiptRows: any[] = exportInvoiceIds.length ? await manager.query(
    `SELECT DISTINCT r.id,r.invoice_id,r.amount,DATE_FORMAT(r.receipt_date,'%Y-%m-%d') AS receipt_date,
            r.exchange_rate,r.conversion_amount,r.conversion_rate,r.available_cny,r.slip_url,e.invoice_no
       FROM invoice_receipt r
       JOIN export_invoice e ON e.id=r.invoice_id
      WHERE e.deleted=0 AND e.company_id=? AND e.id IN (?)
      ORDER BY r.id`,
    [exportCompanyId, exportInvoiceIds],
  ) : [];
  const shareById = new Map(exportInvoices.map(i => [i.id, i.total_amount > 0 ? i.order_amount / i.total_amount : 0]));
  const receipts = receiptRows.map(row => ({
    allocated_amount: r4(num(row.amount) * (shareById.get(Number(row.invoice_id)) ?? 0)),
    id: Number(row.id),
    invoice_id: Number(row.invoice_id),
    invoice_no: String(row.invoice_no ?? ''),
    amount: r2(num(row.amount)),
    receipt_date: row.receipt_date ?? null,
    exchange_rate: row.exchange_rate == null ? null : num(row.exchange_rate),
    conversion_amount: row.conversion_amount == null ? null : r2(num(row.conversion_amount)),
    conversion_rate: row.conversion_rate == null ? null : num(row.conversion_rate),
    available_cny: row.available_cny == null ? null : r2(num(row.available_cny)),
    slip_url: row.slip_url ?? null,
    source_company_id: exportProfile.id,
    source_company_name: exportProfile.name,
    source_company_short_name: profileLabel(exportProfile),
  }));
  const receiptAmountSum = mixed ? 0 : r4(receipts.reduce((sum, row) => sum + row.allocated_amount, 0));
  if (receipts.length) receiptOrderAmountUsd = receiptAmountSum;
  const allRated = receipts.length > 0 && receiptAmountSum > 0 && receipts.every(row => row.exchange_rate != null && row.exchange_rate > 0);
  const allocatedCny = allRated
    ? r4(receipts.reduce((sum, row) => sum + row.allocated_amount * Number(row.exchange_rate), 0))
    : null;
  const weightedReceiptRate = allocatedCny == null ? null : r4(allocatedCny / receiptAmountSum);
  const feeRows: any[] = exportInvoiceIds.length ? await manager.query(
    `SELECT f.id,f.invoice_id,f.receipt_id,f.fee_type,f.amount,f.payer,f.status,
            DATE_FORMAT(r.receipt_date,'%Y-%m-%d') AS receipt_date,e.invoice_no
       FROM invoice_receipt_fee f
       JOIN invoice_receipt r ON r.id=f.receipt_id
       JOIN export_invoice e ON e.id=r.invoice_id
      WHERE f.invoice_id IN (?) AND e.deleted=0 AND e.company_id=?
      ORDER BY f.id`,
    [exportInvoiceIds, exportCompanyId],
  ) : [];
  const receiptFees = feeRows.map(row => ({
    id: Number(row.id),
    invoice_id: Number(row.invoice_id),
    invoice_no: String(row.invoice_no ?? ''),
    receipt_id: Number(row.receipt_id),
    fee_type: String(row.fee_type ?? ''),
    amount: r2(num(row.amount)),
    payer: row.payer ?? null,
    status: row.status ?? null,
    receipt_date: row.receipt_date ?? null,
    source_company_id: exportProfile.id,
    source_company_name: exportProfile.name,
    source_company_short_name: profileLabel(exportProfile),
  }));

  const contractNos = exportInvoices.map(invoice => invoice.invoice_no).filter(Boolean);
  let refundRows: any[] = [];
  let taxInvoiceRows: any[] = [];
  if (contractNos.length) {
    refundRows = await manager.query(
      `SELECT m.id,m.contract_no,m.bank_statement_id,m.matched_amount,m.invoice_tax_total,m.diff_amount,
              m.settlement_synced,b.bank_serial_no,DATE_FORMAT(b.tx_date,'%Y-%m-%d') AS tx_date
         FROM export_tax_refund_match m
         LEFT JOIN bank_refund_statement b ON b.id=m.bank_statement_id AND b.company_id=m.company_id
        WHERE m.company_id=? AND m.contract_no IN (?)
        ORDER BY m.id`,
      [exportCompanyId, contractNos],
    );
    taxInvoiceRows = await manager.query(
      `SELECT id,invoice_no,line_seq,contract_no,seller_name,seller_tax_no,buyer_name,buyer_tax_no,
              goods_name,quantity,amount,tax_rate,tax_amount,total_amount,refundable_amount,invoice_status,is_positive,
              DATE_FORMAT(issue_date,'%Y-%m-%d') AS issue_date
         FROM export_tax_invoice_line
        WHERE company_id=? AND contract_no IN (?)
        ORDER BY id`,
      [exportCompanyId, contractNos],
    );
  }
  // 按实际发票明细的先后顺序分到分。跨多笔水单时，按累计应分金额减去上次已分金额。
  const bases: Array<{invoice_no:string;order_id:string|number;amount:number|string}>=refundRows.length?
    await manager.query(`SELECT e.invoice_no,i.order_id,SUM(i.amount) AS amount
      FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
      WHERE e.company_id=? AND e.deleted=0 AND e.invoice_no IN (?)
      GROUP BY e.invoice_no,i.order_id ORDER BY MIN(i.id)`,[exportCompanyId,contractNos]):[];
  const cumulative=new Map<string,number>();
  const refunds = refundRows.map(row => {
    const contractNo = String(row.contract_no ?? '');
    const share = invoiceShareByNo.get(contractNo) ?? 1;
    const matchedAmount = r2(num(row.matched_amount));
    const rows=bases.filter(r=>r.invoice_no===contractNo);
    const index=rows.findIndex(r=>Number(r.order_id)===orderId);
    const before=cumulative.get(contractNo)??0;
    const after=before+Math.round(matchedAmount*100);
    cumulative.set(contractNo,after);
    const weights=rows.map(r=>Math.round(num(r.amount)*10000));
    const allocated=index<0?r2(matchedAmount*share):
      (shareCents(after,weights,index)-shareCents(before,weights,index))/100;
    return {
      id: Number(row.id),
      contract_no: contractNo,
      bank_statement_id: Number(row.bank_statement_id),
      matched_amount: matchedAmount,
      allocated_amount: allocated,
      order_share: r4(share),
      invoice_tax_total: r2(num(row.invoice_tax_total)),
      diff_amount: r2(num(row.diff_amount)),
      settlement_synced: !!Number(row.settlement_synced),
      bank_serial_no: row.bank_serial_no ?? null,
      tx_date: row.tx_date ?? null,
      source_company_id: exportProfile.id,
      source_company_name: exportProfile.name,
      source_company_short_name: profileLabel(exportProfile),
    };
  });
  const refundTotal = r2(refunds.reduce((sum, row) => sum + row.allocated_amount, 0));
  const taxInvoices = taxInvoiceRows.map(row => {
    const internalSeller = matchInternalProfile({ name: row.seller_name, tax_no: row.seller_tax_no }, pair);
    const sourceProfile = internalSeller ?? exportProfile;
    const internal = !!internalSeller;
    const contractNo = row.contract_no ?? null;
    const share = contractNo ? (invoiceShareByNo.get(String(contractNo)) ?? 1) : 1;
    const refundableAmount = r2(num(row.refundable_amount));
    return {
      id: Number(row.id),
      invoice_no: String(row.invoice_no ?? ''),
      line_seq: Number(row.line_seq ?? 0),
      contract_no: contractNo,
      seller_name: row.seller_name ?? '',
      seller_tax_no: row.seller_tax_no ?? null,
      buyer_name: row.buyer_name ?? '',
      buyer_tax_no: row.buyer_tax_no ?? null,
      goods_name: row.goods_name ?? '',
      quantity: num(row.quantity),
      amount: r2(num(row.amount)),
      tax_rate: num(row.tax_rate),
      tax_amount: r2(num(row.tax_amount)),
      total_amount: r2(num(row.total_amount)),
      refundable_amount: refundableAmount,
      allocated_refundable_amount: r2(refundableAmount * share),
      order_share: r4(share),
      invoice_status: row.invoice_status ?? '',
      is_positive: Number(row.is_positive ?? 0),
      issue_date: row.issue_date ?? null,
      source_company_id: sourceProfile.id,
      source_company_name: sourceProfile.name,
      source_company_short_name: profileLabel(sourceProfile),
      internal,
      internal_transaction: internal,
      internal_reason: internal
        ? `内部往来专票（${profileLabel(internalSeller ?? undefined)} 开给 ${profileLabel(exportProfile)}）· 仅供退税核验，不计成本`
        : null,
      purpose: 'refund_verification',
      exclude_from_cost: true,
    };
  });
  const estimatedRefund = r2(taxInvoices
    .filter(row => row.invoice_status === '正常' && row.is_positive > 0)
    .reduce((sum, row) => sum + row.allocated_refundable_amount, 0));

  const internal_transactions = [
    ...contracts.filter(row => row.internal).map(row => ({
      kind: 'CONTRACT', doc_no: row.contract_no, title: `${row.type} 合同 ${row.contract_no}`,
      amount: row.total_amount, source_company_id: row.source_company_id,
      source_company_name: row.source_company_name, source_company_short_name: row.source_company_short_name,
      reason: row.internal_reason, internal_transaction: true,
    })),
    ...reconciliations.filter(row => row.internal).map(row => ({
      kind: 'RECONCILIATION', doc_no: row.reconcile_no, title: `对账 ${row.reconcile_no}`,
      amount: row.total_amount, source_company_id: row.source_company_id,
      source_company_name: row.source_company_name, source_company_short_name: row.source_company_short_name,
      reason: row.internal_reason, internal_transaction: true,
    })),
    ...externalFeeRows.filter(row => row.internal).map(row => ({
      kind: 'EXTERNAL_FEE', doc_no: row.reconcile_no, title: `无合同费用 ${row.reconcile_no}`,
      amount: row.amount, source_company_id: row.source_company_id,
      source_company_name: row.source_company_name, source_company_short_name: row.source_company_short_name,
      reason: row.internal_reason, internal_transaction: true,
    })),
    ...payments.filter(row => row.internal).map(row => ({
      kind: 'PAYMENT', doc_no: row.pr_no, title: `付款申请 ${row.pr_no}`,
      amount: row.amount, source_company_id: row.source_company_id,
      source_company_name: row.source_company_name, source_company_short_name: row.source_company_short_name,
      reason: row.internal_reason, internal_transaction: true,
    })),
    ...taxInvoices.filter(row => row.internal).map(row => ({
      kind: 'TAX_INVOICE', doc_no: row.invoice_no, title: `退税专票 ${row.invoice_no} · ${row.goods_name}`,
      amount: row.total_amount, source_company_id: row.source_company_id,
      source_company_name: row.source_company_name, source_company_short_name: row.source_company_short_name,
      reason: row.internal_reason, internal_transaction: true, purpose: 'refund_verification',
    })),
  ];

  // 保留历史单据和每张发票的票面信息，异币时不提供误导性的外币合计和加权汇率。
  const revenueTotals = {
    invoice_order_amount_usd: mixed ? null : r2(invoiceOrderAmountUsd),
    receipt_order_amount_usd: mixed ? null : r4(receiptOrderAmountUsd),
    receipt_order_amount_cny: allocatedCny,
    available_cny_allocated: r2(availableCnyAllocated),
    confirmed_fee_allocated: mixed ? null : r2(confirmedFeeAllocated),
    weighted_receipt_rate: weightedReceiptRate,
  };
  return {
    ...sourceCurrency,
    settlement_scope: 'CROSS_COMPANY' as SettlementScope,
    export_company: profileInfo(exportProfile),
    cost_company: profileInfo(costProfile),
    order: {
      id: orderId,
      order_no: params.order.order_no ?? null,
      style_no: params.order.style_no ?? null,
      currency: sourceCurrency.invoice_currency ?? params.order.currency ?? null,
      company_id: Number(params.order.company_id ?? exportCompanyId),
    },
    contracts,
    candidate_contracts,
    reconciliations,
    payments,
    tax_invoices: taxInvoices,
    external_fees: {
      rows: externalFeeRows,
      buckets: periodBuckets,
      share: r4(feeShare),
      total: externalFeeTotal,
    },
    revenue: {
      invoices: exportInvoices,
      receipts,
      fees: receiptFees,
      ...revenueTotals,
    },
    refunds: {
      matches: refunds,
      total: refundTotal,
      estimated_total: estimatedRefund,
    },
    cost_rows,
    internal_transactions,
    internal_candidates: [...candidates.values()],
    totals: {
      paid_goods_tax: r4(paidTax),
      paid_goods_extax: r4(paidExtax),
      refundable_extax: r4(refundableExtax),
      unpaid_goods_tax: r4(unpaidTax),
      unpaid_count: unpaidCount,
      period_fees: periodBuckets,
      refund_matched_total: refundTotal,
      refund_estimated_total: estimatedRefund,
      ...revenueTotals,
    },
  };
}

/** 把快照成本行裁成 settlement_cost 实体字段（来源归属不落库，详情按对账来源实时补齐）。 */
export function toSettlementCostRow(row: Record<string, any>) {
  return {
    cost_name: String(row.cost_name ?? ''),
    amount: r4(num(row.amount)),
    has_invoice: row.has_invoice ?? 1,
    tax_rate: row.tax_rate ?? 13,
    reconcile_no: row.reconcile_no ?? null,
    supplier_name: row.supplier_name ?? null,
    pay_status: row.pay_status ?? null,
    qty: row.qty ?? null,
    unit_price: row.unit_price ?? null,
    source: row.source ?? 'AUTO',
    included: row.included ?? 1,
  };
}

/** 把快照聚合为既有 create/refreshCost 使用的 GoodsAgg 形状。 */
export function snapshotAgg(snapshot: Awaited<ReturnType<typeof loadCrossCompanySnapshot>>) {
  return {
    paidTax: snapshot.totals.paid_goods_tax,
    paidExtax: snapshot.totals.paid_goods_extax,
    refundableExtax: snapshot.totals.refundable_extax,
    unpaidTax: snapshot.totals.unpaid_goods_tax,
    unpaidCount: snapshot.totals.unpaid_count,
    autoRows: snapshot.cost_rows.map(toSettlementCostRow),
  };
}
