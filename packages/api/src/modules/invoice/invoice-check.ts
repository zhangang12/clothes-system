import { isAdminRole, resolveMenuKeys, UserRole } from '@i9/types';
import type { DataSource } from 'typeorm';
import type { ExportInvoiceService } from './export-invoice.service';
import { conversionStatus } from '../settlement/settlement-progress';

export const CHECK_KINDS = ['商业发票','报关单','提单或货代收据','装箱单','采购发票','其他凭证'];
export interface CheckRow {
  item: string; scope: string; state: string; detail: string; owner: string; action: string;
  files?: string[]; path?: string;
}
type Invoice = Awaited<ReturnType<ExportInvoiceService['findOne']>>;
export async function invoiceChecklist(db: DataSource, inv: Invoice, actor: {role: UserRole; menu_keys?: string[]}) {
  const menu = resolveMenuKeys(actor.role,actor.menu_keys);
  const financial = isAdminRole(actor.role) || actor.role === UserRole.FINANCE;
  const rows: CheckRow[] = [], ticket = inv.invoice_no, unit = inv.currency;
  const money = (n: unknown) => Number(n ?? 0).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:4});
  const files = (v: string) => String(v || '').split(',').filter(Boolean);
  function add(item: string, scope: string, state: string, detail: string, owner: string, action: string, path?: string, originals?: string[]) {
    rows.push({item,scope,state,detail,owner,action,path,files: originals?.filter(Boolean)});
  }
  const docs = await db.query('SELECT id,kind,file_url,original_name FROM invoice_check_document WHERE invoice_id=? ORDER BY id',[inv.id]);
  const attached = (kind: string) => docs.filter(d => d.kind === kind).map(d => d.file_url);
  const originals = [...files(inv.source_url),...attached('商业发票')];
  add('出口发票',ticket,'已登记',unit+' '+money(inv.total_amount),'业务','核对票面',undefined,originals);
  add('货款',ticket,inv.collection_status,'银行实收 '+money(inv.receipt_total)+'，财务确认扣费 '+money(inv.confirmed_fee)+'，客户尚欠 '+unit+' '+money(inv.receipt_balance),'财务','查看逐笔收汇','receipts',inv.receipts.map(r => r.slip_url));
  const converted = inv.receipts.reduce((n,r) => n + Number(r.conversion_amount || 0),0);
  add('银行结汇',ticket,conversionStatus(+inv.receipt_total,converted),'已结汇 '+unit+' '+money(converted),'财务','办理结汇','receipts');
  for (const r of inv.receipts) {
    const d = String(r.receipt_date).slice(0,10);
    add('收汇水单',d,r.slip_url ? '已有原件' : '待补原件',unit+' '+money(r.amount),'经办人',r.slip_url ? '核对银行水单' : '补传本笔水单',r.slip_url ? 'receipts' : 'receipt-file/'+r.id,files(r.slip_url));
    if (r.fees?.some(f => f.status === 'PENDING')) add('银行扣费',d,'待财务核实','核对费用由谁承担及扣费凭证','财务','核对扣费','receipts');
  }
  const ids = [...new Set(inv.items.filter(i => i.order_no).map(i => +i.order_id))];
  const canOrders = menu.includes('orders'), canContracts = menu.includes('contracts'), canSettle = menu.includes('settlements');
  if (canOrders && (!ids.length || inv.items.some(i => !i.order_no))) add('关联订单',ticket,'待核对','部分款项行缺少本公司的有效订单','业务','核对款项行','items');
  const orders = ids.length && canOrders ? await db.query(`SELECT o.id,o.order_no,o.status,o.att_po,o.att_packing,
    (SELECT COUNT(*) FROM order_shipment sh WHERE sh.order_id=o.id) shipments
    FROM order_main o WHERE o.id IN (?) AND o.deleted=0 AND o.company_id <=> ?`,[ids,inv.company_id]) : [];
  const packs: string[] = [];
  for (const o of orders) {
    const path = '/orders/'+o.id+'/view';
    add('订单及出货',o.order_no,+o.shipments ? '已有出货记录' : '待补出货',o.status==='DRAFT' ? '订单草稿，已登记 '+o.shipments+' 批出货' : '已登记 '+o.shipments+' 批出货','业务 / 船务','查看订单',path);
    add('客户 PO',o.order_no,o.att_po ? '已有原件' : '待补原件','','业务','查看订单',path,files(o.att_po));
    packs.push(...files(o.att_packing));
  }
  if (ids.length && canContracts) {
    const contracts = await db.query('SELECT contract_no,id,stamp_paper_url FROM contract WHERE order_id IN (?) AND company_id <=> ? AND deleted=0 ORDER BY id',[ids,inv.company_id]);
    for (const c of contracts) add('采购或加工合同',c.contract_no,'已有记录',c.stamp_paper_url ? '已上传盖章原件' : '可在合同内核对签章方式','业务','查看合同','/contracts/'+c.id+'/edit',files(c.stamp_paper_url));
  }
  if (ids.length && menu.includes('ai-tools')) {
    const customs = await db.query('SELECT DISTINCT c.id,c.title,c.packing_url,c.invoice_url,c.loading_url FROM customs_doc c JOIN customs_doc_order o ON o.doc_id=c.id WHERE o.order_id IN (?) AND c.company_id <=> ? AND c.deleted=0',[ids,inv.company_id]);
    for (const c of customs) {
      packs.push(...files(c.packing_url));
      add('订单清关资料',c.title,'已有记录','按订单已归档的资料，请核对本次出货批次','船务','查看清关记录','/ai-tools/customs-docs',[c.packing_url,c.invoice_url,c.loading_url]);
    }
  }
  if (canSettle) {
    const settlements = ids.length ? await db.query(`SELECT s.id,s.order_id,s.settlement_no,s.status,s.refund_status,s.tax_refund,s.needs_recalc,s.profit_reviewed_at,s.final_profit,s.profit_ready,s.goods_amount_tax,s.unpaid_goods_tax,o.order_no
      FROM settlement s JOIN order_main o ON s.order_id=o.id AND s.company_id <=> o.company_id
      WHERE s.order_id IN (?) AND s.company_id <=> ? AND s.deleted=0 AND o.deleted=0 ORDER BY s.id`,[ids,inv.company_id]) : [];
    for (const id of ids.filter(id => !settlements.some(s => +s.order_id === id))) {
      const scope = inv.items.find(i => +i.order_id === id)?.order_no || ticket;
      add('结算单',scope,'待建立','该订单尚无结算单','业务 / 财务','建立结算单','/settlements');
      add('退税实到',scope,'待核对','建单后按银行凭证登记到账或核实无需退税','财务','建立结算单','/settlements');
      if (financial) add('成本及最终利润',scope,'待核对','先归集该批次成本，再核定最终利润','财务','建立结算单','/settlements');
    }
    for (const s of settlements) {
      const path = '/settlements/'+s.id+'/view', scope = s.order_no+' / '+s.settlement_no;
      add('订单结算单',scope,s.status === 'CONFIRMED' ? '已确认' : '结算草稿','同一订单可分批结算，请核对出货批和收汇分摊','财务','查看结算单',path);
      const entries = await db.query('SELECT proof_url, bank_ref, amount FROM settlement_refund_entry WHERE settlement_id=?',[s.id]);
      const actual = ['PARTIAL','RECEIVED'].includes(s.refund_status);
      add('退税实到',scope,({RECEIVED:'已到账',PARTIAL:'部分到账',NOT_APPLICABLE:'无需退税'} as Record<string,string>)[s.refund_status] || '待核实到账',
        actual ? '已登记 ¥'+money(s.tax_refund)+(entries.reduce((n,r) => n + +r.amount,0) < +s.tax_refund ? '，历史凭证待补' : '') : '按银行实到登记','财务','核对到账凭证',path,financial ? entries.map(e=>e.proof_url) : []);
      if (financial) {
        add('成本及最终利润',scope,s.profit_reviewed_at && !+s.needs_recalc ? '财务已核定' : '待财务核定',
          '已计含税货款 ¥'+money(s.goods_amount_tax)+'，已确认未付 ¥'+money(s.unpaid_goods_tax)+(s.profit_reviewed_at && !+s.needs_recalc ? '，本结算单最终净利 ¥'+money(s.final_profit) : ''),'财务','核对成本及利润',path);
      }
    }
  }
  for (const kind of CHECK_KINDS.filter(k => k !== '其他凭证')) {
    const f = kind==='商业发票' ? originals : kind==='装箱单' ? [...packs,...attached(kind)] : attached(kind);
    add(kind+'原件',ticket,f.length ? '已有原件' : '待核对原件',f.length ? '已归档 '+f.length+' 份' : '按本票实际业务核对并归档',kind==='采购发票'?'财务':'业务 / 船务','补充原件','archive',f);
  }
  for (const d of docs.filter(d => d.kind==='其他凭证')) add(d.kind,ticket,'已有原件',d.original_name,'经办人','查看原件',undefined,[d.file_url]);
  return {invoice_no:ticket,rows,documents:docs,kinds:CHECK_KINDS};
}
