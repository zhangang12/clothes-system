import type { CheckAction, CheckItem } from '@i9/types';
import type { DataSource } from 'typeorm';
import type { ExportInvoiceService } from './export-invoice.service';
import { orderReceiptShare } from './receipt-share';

type Invoice = Awaited<ReturnType<ExportInvoiceService['findOne']>>;
interface SettlementRow {
  id: number; order_id: number; settlement_no: string; status: string; refund_status: string;
  tax_refund: number; profit_reviewed_at: string | null; final_profit: number | null; needs_recalc: number;
}
interface Allocation { settlement_id: number; invoice_id: number | null; receipt_id: number | null; amount: number }
interface Proof { settlement_id: number; amount: number; bank_ref: string; proof_url: string }
const r4 = (n: number) => Number(n.toFixed(4));
const link = (id: number, label = '查看结算单'): CheckAction => ({ type: 'route', label, route: '/settlements/' + id + '/view' });

function fullyAllocated(inv: Invoice, orderId: number, allocations: Allocation[]) {
  if (!inv.receipts.length) return false;
  let unallocated = 0;
  for (const receipt of inv.receipts) {
    const expected = orderReceiptShare(inv.items, orderId, +inv.total_amount, +receipt.amount);
    const assigned = allocations.filter(row => Number(row.receipt_id) === +receipt.id).reduce((n, row) => n + +row.amount, 0);
    if (r4(assigned - expected) > 0) return false;
    unallocated += r4(expected - assigned);
  }
  const legacy = allocations.filter(row => row.receipt_id == null).reduce((n, row) => n + +row.amount, 0);
  return r4(unallocated - legacy) === 0;
}

export async function collectSettlements(db: DataSource, inv: Invoice, orderIds: number[], financial: boolean, canCreate: boolean) {
  const checks: CheckItem[] = [], refunds: CheckItem[] = [];
  const costId = inv.items.find(i => i.order_company_id)?.order_company_id;
  const foreignIds = inv.items.filter(i => costId && i.order_company_id === costId).map(i => +i.order_id);
  const costJoin = costId ? " OR (o.id IN (?) AND o.company_id=? AND s.cost_company_id=o.company_id AND s.settlement_scope='CROSS_COMPANY')" : '';
  const settlements: SettlementRow[] = orderIds.length ? await db.query(
    `SELECT s.id,s.order_id,s.settlement_no,s.status,s.refund_status,s.tax_refund,s.needs_recalc,s.profit_reviewed_at,s.final_profit
     FROM settlement s JOIN order_main o ON o.id=s.order_id AND (o.company_id <=> s.company_id${costJoin}) AND o.deleted=0
     WHERE s.order_id IN (?) AND s.company_id <=> ? AND s.deleted=0 ORDER BY s.id`, [...(costId ? [foreignIds, costId] : []), orderIds, inv.company_id]) : [];
  const ids = settlements.map(s => +s.id);
  const allocations: Allocation[] = ids.length ? await db.query(
    `SELECT a.settlement_id, a.source_receipt_id AS receipt_id, a.amount, e.id AS invoice_id
     FROM settlement_receipt a JOIN settlement s ON s.id=a.settlement_id
     LEFT JOIN invoice_receipt r ON r.id=a.source_receipt_id AND a.source='INVOICE'
     LEFT JOIN export_invoice e ON e.deleted=0 AND e.company_id <=> s.company_id AND a.source='INVOICE'
       AND ((a.source_receipt_id IS NOT NULL AND e.id=r.invoice_id)
         OR (a.source_receipt_id IS NULL AND a.invoice_no<>'' AND e.invoice_no=a.invoice_no))
       AND EXISTS (SELECT 1 FROM export_invoice_item ei WHERE ei.invoice_id=e.id AND ei.order_id=s.order_id)
     WHERE a.settlement_id IN (?) AND a.amount>0`, [ids]) : [];
  const mine = allocations.filter(row => Number(row.invoice_id) === +inv.id);
  const mineIds = [...new Set(mine.map(row => +row.settlement_id))];
  const proofs: Proof[] = mineIds.length ? await db.query(
    'SELECT settlement_id,proof_url,bank_ref,amount FROM settlement_refund_entry WHERE settlement_id IN (?)', [mineIds]) : [];
  for (const orderId of orderIds) {
    const scope = inv.items.find(i => +i.order_id === orderId)?.order_no || inv.invoice_no;
    const related = settlements.filter(s => +s.order_id === orderId);
    const own = related.filter(s => mineIds.includes(+s.id));
    const ownRows = mine.filter(row => own.some(s => +s.id === +row.settlement_id));
    const full = fullyAllocated(inv, orderId, ownRows) && own.length > 0;
    const unknown = related.filter(s => {
      const rows = allocations.filter(row => +row.settlement_id === +s.id);
      return !mineIds.includes(+s.id) && (!rows.length || rows.some(row => row.invoice_id == null));
    });
    if (!full) {
      for (const s of unknown) checks.push({ key: 'scope-' + s.id, title: '结算归属', scope: scope + ' / ' + s.settlement_no,
        status: 'warn', state_label: '结算归属待确认', detail: '请核对出货批次，在结算单确认本票的收汇分摊。', owner: '业务 / 财务', action: link(s.id, '核对归属') });
      if (own.length) checks.push({ key: 'share-' + orderId, title: '本票收汇分摊', scope, status: 'warn', state_label: '分摊待核对',
        detail: '本订单在本票的实收份额与已分摊金额不一致。', owner: '财务', action: link(own[0].id, '核对分摊') });
      if (!own.length && !unknown.length) checks.push({ key: 'create-' + orderId, title: '本票结算单', scope, status: 'todo', state_label: '待建立',
        detail: '该订单尚无属于本票的结算单。', owner: '业务 / 财务',
        action: canCreate ? { type: 'route', label: '建立结算单', route: '/settlements?order_id=' + orderId + '&create=1' + (foreignIds.includes(orderId) ? '&cost_company_id=' + costId : '') } : undefined });
    }
    if (!own.length) refunds.push({ key: 'refund-source-' + orderId, title: '退税与利润', scope, status: 'todo',
      state_label: '待本票结算单', detail: '确定本票结算归属后核对。', owner: '财务' });
    for (const s of own) {
      const context = scope + ' / ' + s.settlement_no;
      checks.push({ key: 'settlement-' + s.id, title: '订单结算单', scope: context,
        status: s.status === 'CONFIRMED' ? 'done' : 'todo', state_label: s.status === 'CONFIRMED' ? '已确认' : '结算草稿',
        detail: '已有本票收汇分摊记录。', owner: '财务', action: link(s.id) });
      const records = proofs.filter(p => +p.settlement_id === +s.id && (p.bank_ref || p.proof_url));
      const gap = r4(+s.tax_refund - records.reduce((n, p) => n + +p.amount, 0));
      const exempt = s.refund_status === 'NOT_APPLICABLE', received = s.refund_status === 'RECEIVED';
      const missing = received && (!records.length || gap > 0);
      const refundDone = exempt || (received && !missing);
      refunds.push({ key: 'refund-' + s.id, title: '退税实到', scope: context, status: refundDone ? 'done' : missing ? 'warn' : 'todo',
        state_label: exempt ? '无需退税' : missing ? '历史凭证待补' : received ? '到账已核实' : s.refund_status === 'PARTIAL' ? '部分到账' : '待核实到账',
        detail: missing ? '请在原结算单补挂银行流水或到账回单。' : '按本结算单的退税登记核对。', owner: '财务',
        action: link(s.id, '查看退税登记'), files: financial ? records.map(p => p.proof_url).filter(Boolean) : [] });
      if (financial) {
        const done = !!s.profit_reviewed_at && !Number(s.needs_recalc) && s.final_profit != null;
        refunds.push({ key: 'profit-' + s.id, title: '结算单净利', scope: context, status: done ? 'done' : 'todo',
          state_label: done ? '财务已核定' : Number(s.needs_recalc) ? '结算单待重算' : '待财务核定',
          detail: done ? '整张结算单净利 ¥' + Number(s.final_profit).toFixed(2) : Number(s.needs_recalc) ? '请在原结算单重开、重算并重新确认。' : '在结算单核定成本和最终净利。',
          owner: '财务', action: link(s.id) });
      }
    }
  }
  if (!orderIds.length) refunds.push({ key: 'refund-source', title: '退税与利润', scope: inv.invoice_no, status: 'todo', state_label: '待本票结算单',
    detail: '确定本票结算归属后，核对退税与利润。', owner: '财务' });
  return { checks, refunds };
}
