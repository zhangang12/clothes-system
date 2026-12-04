import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CostSheetDocument, CostSheetEdits, CostSheetSource } from '@i9/types';
import { EntityManager } from 'typeorm';
import { companySql } from '../../common/company-scope';
import { readMaterialCosts } from './material-cost-report';
import { MaterialEstimateDto } from './dto/create-settlement.dto';

type SavedEstimate = MaterialEstimateDto & { operator: number };
export type Estimates = Record<string, SavedEstimate>;
export const parseJson = <T>(value: any, fallback: T): T =>
  value == null ? fallback : typeof value === 'string' ? JSON.parse(value) : value;

export async function loadOrderCosts(db: EntityManager, orderId: number, estimates: Estimates = {}, savedSettlement = false, wholeStyle = false) {
  const base = await readMaterialCosts(db, orderId, true, wholeStyle);
  if (!base) {
    if (!savedSettlement) throw new NotFoundException('当前公司未找到该订单');
    return {style_no:'',style_orders:0,order_count:0,order_qty:null,shipped:0,extra_sources:[] as CostSheetSource[],rows:[],period_freight:0,pending:[{kind:'待分配' as const,doc:'原订单',description:'历史订单资料缺失，逐料金额待核',currency:'CNY',amount:null}]};
  }
  const rows = base.rows.map((m) => {
    const estimate = estimates[m.material_id];
    const manual = m.category === '材料' && !m.contracts.length && !m.statements.length;
    const gross = manual
      ? (estimate?.amount ?? null)
      : ['合同待签', '归属待核'].includes(m.status)
        ? null
        : m.estimated_amount;
    let net: number | null = null;
    if (gross != null) {
      if (manual && estimate?.tax_rate != null) net = gross / (1 + estimate.tax_rate / 100);
      if (!manual && m.confirmed_net != null && m.remaining_net != null) net = m.confirmed_net + m.remaining_net;
    }
    return {
      key: m.material_id,
      category: m.category,
      order_no: m.order_no,
      source_order_qty: m.source_order_qty,
      name: m.name,
      part: m.part,
      color: m.color,
      supplier: m.supplier,
      ordered: m.ordered_qty,
      shipped: m.shipped_qty,
      price: m.unit_price,
      usage: m.net_usage,
      contract_price: m.contract_price,
      contracts: m.contracts,
      statements: m.statements,
      status: manual && estimate ? '财务预计' : m.status,
      manual,
      estimate: estimate ?? null,
      superseded: !!estimate && !manual,
      contract: ['尚未签约', '合同待签', '归属待核'].includes(m.status) ? null : m.contract_amount,
      confirmed: m.statements.length ? m.confirmed_amount : null,
      paid: m.statements.length ? m.paid_amount : null,
      gross,
      net,
    };
  });
  const addExpense = (
    key: string,
    name: string,
    supplier: string,
    doc: string,
    amount: number,
    rate: number,
    status: string,
    qty: number = null,
    price: number = null
  ) => {
    rows.push({
      key,
      category: '费用',
      order_no: '',
      source_order_qty: undefined,
      name,
      supplier,
      part: null,
      color: null,
      ordered: null,
      shipped: qty,
      price,
      usage: null,
      contract_price: price,
      contracts: [],
      statements: [doc],
      status,
      manual: false,
      estimate: null,
      superseded: false,
      contract: null,
      confirmed: amount,
      paid: null,
      gross: amount,
      net: amount == null || rate == null ? null : amount / (1 + Number(rate) / 100),
    });
  };
  for (const [i, r] of base.references.entries()) {
    if (r.trial && r.currency === 'CNY')
      addExpense('adjustment-' + (r.source_id ?? i), r.description, '', r.doc, r.amount, r.tax_rate, '已对账');
  }
  // 无合同的拖车、港杂等款级成本须能唯一定位订单；同款多单时保留核对记录。
  const expenses = base.style_no
    ? await db.query(
        `SELECT r.id,r.reconcile_no,f.name supplier,IF(r.sub_type='CASH_NO_INVOICE',0,r.tax_rate) tax_rate,r.currency,e.id expense_id,e.qty,e.unit_price,
    COALESCE(e.expense_name,r.description) name,COALESCE(e.amount,r.total_amount) amount,
    r.style_no header_style,e.style_no line_style,
    (SELECT COUNT(*) FROM order_main o WHERE o.deleted=0 AND o.style_no=?${companySql('o')}) owners,
    EXISTS (SELECT 1 FROM reconciliation_expense_item x WHERE x.reconcile_id=r.id AND NULLIF(TRIM(x.style_no),'') IS NOT NULL
      AND TRIM(x.style_no)<>?) mixed_styles
    FROM reconciliation r LEFT JOIN reconciliation_expense_item e ON e.reconcile_id=r.id
    LEFT JOIN factory f ON f.id=r.factory_id
    WHERE r.type='NO_CONTRACT' AND r.deleted=0 AND r.status IN ('CONFIRMED','PAID')${companySql('r')}
      AND COALESCE(NULLIF(e.style_no,''),r.style_no)=?
      AND COALESCE(r.sub_type,'') <> 'PREPAY' ORDER BY r.id,e.id`,
        [base.style_no, base.style_no, base.style_no]
      )
    : [];
  const extraSources: CostSheetSource[] = [];
  let periodFreight = 0;
  const pending = base.references.filter(
    (r) => (!r.trial || r.currency !== 'CNY') && !(r.kind === '费用' && expenses.some((f: any) => f.reconcile_no === r.doc))
  );
  if (expenses.some(f => Number(f.owners) !== base.style_orders))
    pending.push({kind: '待分配', doc: '无合同费用', description: '本公司多个客户使用同一款号，待确认费用所属客户', currency: 'CNY', amount: null});
  for (const f of expenses) {
    // 无合同费用没有客户字段，只能由本公司款号唯一对应的客户认领。
    if (Number(f.owners) !== base.style_orders) continue;
    if (Number(f.owners) !== base.order_count || (!f.line_style && Number(f.mixed_styles)) || f.currency !== 'CNY') {
      pending.push({
        kind: '待分配',
        doc: f.reconcile_no,
        description: f.name + '（订单归属或人民币折算待核）',
        currency: f.currency,
        amount: Number(f.amount),
      });
      continue;
    }
    const isFreight = /拖车|港杂|报关/.test(f.name || '');
    if (!isFreight) {
      extraSources.push({
        key: 'expense-' + f.id + '-' + (f.expense_id || 0), category: '费用', name: f.name || '无合同费用',
        usage: null, ordered: null, shipped: f.qty == null ? null : Number(f.qty),
        price: f.unit_price == null ? null : Number(f.unit_price), confirmed: Number(f.amount),
        supplier: f.supplier || '', documents: [f.reconcile_no],
      });
      continue;
    }
    addExpense(
      'freight-' + f.id + '-' + (f.expense_id || 0),
      f.name,
      f.supplier,
      f.reconcile_no,
      Number(f.amount),
      f.tax_rate,
      '已对账',
      f.qty,
      f.unit_price
    );
    // 只有归入本款自动期间费用的同一凭证，才在试算中抵消一次。
    if (f.header_style === base.style_no) periodFreight += Number(f.amount);
  }
  if (base.style_no && base.order_count === base.style_orders) {
    const labor = await db.query(
      `SELECT i.id,i.piece_count,i.labor_unit_price,i.labor_amount,r.reconcile_no,r.currency,r.patternmaker_name
       FROM reconciliation r JOIN reconciliation_labor_item i ON i.reconcile_id=r.id
       JOIN sample_garment s ON s.id=i.sample_id AND s.customer_id=? AND (s.company_id IS NULL OR s.company_id=r.company_id)
       WHERE r.deleted=0 AND r.type='LABOR' AND r.status IN ('CONFIRMED','PAID')${companySql('r')}
         AND i.style_no=? ORDER BY r.id,i.id`, [base.customer_id, base.style_no]);
    for (const l of labor) {
      if (l.currency !== 'CNY' || l.labor_amount == null) {
        pending.push({ kind: '待分配', doc: l.reconcile_no, description: '样衣工时金额或人民币折算待核', currency: l.currency, amount: null });
        continue;
      }
      extraSources.push({ key: 'labor-' + l.id, name: '样衣工时费', category: '费用', usage: null,
        ordered: null, shipped: l.piece_count == null ? null : Number(l.piece_count),
        price: l.labor_unit_price == null ? null : Number(l.labor_unit_price), confirmed: Number(l.labor_amount),
        supplier: l.patternmaker_name || '', documents: [l.reconcile_no] });
    }
  }
  return { style_no: base.style_no, style_orders: base.style_orders, order_count: base.order_count, extra_sources: extraSources, order_qty: base.order_qty, shipped: base.shipped, rows, pending, period_freight: periodFreight };
}

type Report = Awaited<ReturnType<typeof loadOrderCosts>>;
export function mergeEstimate(report: Report, saved: Estimates, input: MaterialEstimateDto, operator: number) {
  const key = String(input.material_id);
  const row = report.rows.find((r) => r.key === key);
  if (!row) throw new BadRequestException('该材料不属于当前订单');
  if (input.amount == null) {
    delete saved[key];
    return;
  }
  if (!row.manual) throw new BadRequestException('该行已有合同或对账来源，请刷新核对');
  if (!input.basis?.trim()) throw new BadRequestException('请填写预计金额的依据');
  saved[key] = {
    material_id: input.material_id,
    amount: input.amount,
    basis: input.basis.trim(),
    tax_rate: input.tax_rate ?? null,
    operator,
  };
}

function worksheetSources(report: Report): CostSheetSource[] {
  const num = (value: unknown) => value == null ? null : Number(value);
  return [...report.rows.map(row => ({
    key: row.key, name: row.name, category: row.category, color: row.color, order_no: row.order_no,
    source_order_qty: row.source_order_qty, contract_amount: num(row.contract),
    usage: num(row.usage), ordered: num(row.ordered), shipped: num(row.shipped),
    price: num(row.contract_price), confirmed: num(row.confirmed), unresolved: row.status === '归属待核', supplier: row.supplier || '',
    documents: [...row.contracts, ...row.statements],
  })), ...(report.extra_sources || [])];
}

export async function loadSettlementCosts(db: EntityManager, order: number, estimates: Estimates = {}, saved = false) {
  const report = await loadOrderCosts(db, order, estimates, saved);
  const style = report.style_orders > 1 ? await loadOrderCosts(db, order, estimates, saved, true) : report;
  const sources = worksheetSources(style);
  return { ...report, style_sheet: { sources, pending: style.pending, order_count: style.order_count,
    order_qty: style.order_qty, shipped: style.shipped } };
}

type SheetReport = Report & { style_sheet?: Awaited<ReturnType<typeof loadSettlementCosts>>['style_sheet'];
  snapshot?: string; fee_rate?: number; manual_freight?: boolean; auto_period?: any };

export async function costDocumentLinks(db: EntityManager, report: SheetReport) {
  const sources = report.style_sheet?.sources || worksheetSources(report);
  const names = [...new Set([...sources.flatMap(row => row.documents), ...report.pending.map(p => p.doc),
    ...(report.style_sheet?.pending || []).map(p => p.doc)])];
  const links: Record<string, CostSheetDocument> = Object.create(null);
  if (!names.length) return links;
  const docs = await db.query(
    `SELECT id,contract_no doc,'contract' type FROM contract c WHERE c.deleted=0${companySql('c')} AND c.contract_no IN (?)
     UNION ALL SELECT id,reconcile_no doc,'reconciliation' type FROM reconciliation r WHERE r.deleted=0${companySql('r')}
       AND r.reconcile_no IN (?)`, [names,names]);
  for (const doc of docs) links[doc.doc] = { id: String(doc.id), type: doc.type };
  return links;
}

export function publicOrderCosts(report: SheetReport, finance: boolean, allowSheet = finance, edits: CostSheetEdits = {},
  documents: Record<string, CostSheetDocument> = {}) {
  const { style_sheet, extra_sources, ...order } = report;
  const pending = (style_sheet?.pending || report.pending).map(p =>
    !finance && p.kind === '实付待分配' ? {...p, amount: null} : p);
  const sheet = allowSheet ? { worksheet: {
    ...(style_sheet || {sources: worksheetSources(report), order_qty: report.order_qty ?? null, shipped: report.shipped,
      order_count: 1}), pending, documents, edits } } : {};
  if (finance) return {...order, ...sheet};
  return {
    style_no: report.style_no,
    shipped: report.shipped,
    snapshot: report.snapshot,
    ...sheet,
    rows: report.rows.map(
      ({ key, category, name, part, color, supplier, ordered, shipped, contracts, statements, status }) => ({
        key,
        category,
        name,
        part,
        color,
        supplier,
        ordered,
        shipped,
        contracts,
        statements,
        status,
      })
    ),
    pending: report.pending.map(({ kind, doc, description }) => ({ kind, doc, description })),
  };
}
