import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CostSheetEdits, CostSheetSource } from '@i9/types';
import { EntityManager } from 'typeorm';
import { companySql } from '../../common/company-scope';
import { readMaterialCosts } from './material-cost-report';
import { MaterialEstimateDto } from './dto/create-settlement.dto';

type SavedEstimate = MaterialEstimateDto & { operator: number };
export type Estimates = Record<string, SavedEstimate>;
export const parseJson = <T>(value: any, fallback: T): T =>
  value == null ? fallback : typeof value === 'string' ? JSON.parse(value) : value;

export async function loadOrderCosts(db: EntityManager, orderId: number, estimates: Estimates = {}, savedSettlement = false) {
  const base = await readMaterialCosts(db, orderId, true);
  if (!base) {
    if (!savedSettlement) throw new NotFoundException('当前公司未找到该订单');
    return {style_no:'',order_qty:null,shipped:0,rows:[],period_freight:0,pending:[{kind:'待分配' as const,doc:'原订单',description:'历史订单资料缺失，逐料金额待核',currency:'CNY',amount:null}]};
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
  const freight = base.style_no
    ? await db.query(
        `SELECT r.id,r.reconcile_no,f.name supplier,IF(r.sub_type='CASH_NO_INVOICE',0,r.tax_rate) tax_rate,r.currency,e.id expense_id,e.qty,e.unit_price,
    COALESCE(e.expense_name,r.description) name,COALESCE(e.amount,r.total_amount) amount,
    r.style_no header_style,e.style_no line_style,
    (SELECT COUNT(*) FROM order_main o WHERE o.deleted=0 AND o.style_no=?${companySql('o')}) owners
    FROM reconciliation r LEFT JOIN reconciliation_expense_item e ON e.reconcile_id=r.id
    LEFT JOIN factory f ON f.id=r.factory_id
    WHERE r.type='NO_CONTRACT' AND r.deleted=0 AND r.status IN ('CONFIRMED','PAID')${companySql('r')}
      AND COALESCE(NULLIF(e.style_no,''),r.style_no)=?
      AND COALESCE(e.expense_name,r.description,'') REGEXP '拖车|港杂|报关' ORDER BY r.id,e.id`,
        [base.style_no, base.style_no]
      )
    : [];
  let periodFreight = 0;
  const pending = base.references.filter(
    (r) => !r.trial && !(r.kind === '费用' && freight.some((f: any) => f.reconcile_no === r.doc))
  );
  for (const f of freight) {
    if (Number(f.owners) !== 1 || f.currency !== 'CNY') {
      pending.push({
        kind: '待分配',
        doc: f.reconcile_no,
        description: f.name + '（订单归属或人民币折算待核）',
        currency: f.currency,
        amount: Number(f.amount),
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
  return { style_no: base.style_no, order_qty: base.order_qty, shipped: base.shipped, rows, pending, period_freight: periodFreight };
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

export function publicOrderCosts(
  report: Report & { snapshot?: string; fee_rate?: number; manual_freight?: boolean; auto_period?: any },
  finance: boolean, allowSheet = finance, edits: CostSheetEdits = {}
) {
  const num = (value: unknown) => value == null ? null : Number(value);
  const sources: CostSheetSource[] = report.rows.map(row => ({
    key: row.key, name: row.name, category: row.category, color: row.color,
    usage: num(row.usage), ordered: num(row.ordered), shipped: num(row.shipped),
    price: num(row.contract_price), confirmed: num(row.confirmed), supplier: row.supplier || '',
    documents: [...row.contracts, ...row.statements],
  }));
  const sheet = allowSheet ? { worksheet: {sources, order_qty: report.order_qty ?? null, shipped: report.shipped, edits} } : {};
  if (finance) return {...report, ...sheet};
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
