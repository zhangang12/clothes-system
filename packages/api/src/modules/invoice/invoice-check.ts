import { attachmentUrls, INVOICE_FEE_LABEL, isAdminRole, PAYMENT_SLIP_ROLES, resolveMenuKeys, UserRole } from '@i9/types';
import type {
  ArchiveBucket, ArchiveLinkedRecord, CheckAction, CheckItem, CheckStage, CheckStatus, InvoiceCheckResponse,
} from '@i9/types';
import type { DataSource } from 'typeorm';
import type { ExportInvoiceService } from './export-invoice.service';
import { conversionStatus } from '../settlement/settlement-progress';
import { collectSettlements } from './check-settlements';

export const CHECK_KINDS = ['商业发票', '报关单', '提单或货代收据', '装箱单', '采购发票', '其他凭证'];
type Invoice = Awaited<ReturnType<ExportInvoiceService['findOne']>>;
type Actor = { id: number; role: UserRole; menu_keys?: string[] };
type Source = ArchiveBucket['source_files'][number];
const money = (n: number | string) => Number(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
// 件数：整数不带小数（4,312 件），非整数最多 3 位
const piece = (n: number | string) => Number(n).toLocaleString('zh-CN', {
  minimumFractionDigits: 0, maximumFractionDigits: Number.isInteger(Number(n)) ? 0 : 3,
});

export function canDeleteArchive(actor: Actor, uploader: number | null) {
  return PAYMENT_SLIP_ROLES.includes(actor.role) && (isAdminRole(actor.role) || actor.role === UserRole.FINANCE || (uploader != null && Number(uploader) === +actor.id));
}
function restricted(key: string, title: string, detail: string): CheckItem {
  return { key, title, scope: '', status: 'restricted', state_label: '需授权岗位核对', detail, owner: '授权经办人' };
}
function stage(key: CheckStage['key'], title: string, items: CheckItem[], description?: string): CheckStage {
  const statuses: CheckStatus[] = ['todo', 'warn', 'restricted'];
  const status = statuses.find(s => items.some(i => i.status === s)) ?? (items.length ? 'done' : 'todo');
  const pending = items.filter(i => i.status === 'todo' || i.status === 'warn').length;
  const summary = description || (pending ? pending + ' 项待办' : status === 'done' ? '已完成' : '需授权岗位核对');
  return { key, title, items, status, summary };
}
function collectionStages(inv: Invoice, actor: Actor): CheckStage[] {
  const record = !inv.order_restricted && PAYMENT_SLIP_ROLES.includes(actor.role);
  // 2026-12-09 单票核对闭环 §1.1：扣费确认/更正与财务同权（ADMIN 判定含同权的 SUPERVISOR）
  const canReviewFee = !inv.order_restricted && (isAdminRole(actor.role) || actor.role === UserRole.FINANCE);
  const paid = inv.receipts.length > 0 && inv.settled;
  const pendingFees = inv.receipts.flatMap(r => r.fees.filter(f => f.status === 'PENDING'));
  const pendingCompanyFees = pendingFees.filter(f => f.payer !== 'CUSTOMER').reduce((n, f) => n + +f.amount, 0);
  const coveredByPending = !paid && pendingCompanyFees > 0 && pendingCompanyFees >= inv.receipt_balance - 0.01;
  // §1.2 扣费直达入口：已收汇未结清时在「货款收汇」行挂次入口——
  // 单笔收汇一步弹 ReceiptFeeDialog；多笔收汇滚动到逐笔收汇表按行操作（用户不用再找入口）
  const feeLabel = canReviewFee ? '核实扣费' : '登记扣费';
  const secondaryAction: CheckAction | undefined = !paid && inv.receipts.length > 0 && record
    ? (inv.receipts.length === 1
      ? { type: 'open_fee', receipt_id: Number(inv.receipts[0].id), label: feeLabel }
      : { type: 'open_receipts', label: feeLabel })
    : undefined;
  const collection: CheckItem[] = coveredByPending ? [] : [{ key: 'collection', title: '货款收汇', scope: inv.invoice_no, status: paid ? 'done' : 'todo',
    state_label: paid ? inv.collection_status : inv.receipts.length ? '货款未收齐' : '尚未收汇',
    detail: '银行实收 ' + inv.currency + ' ' + money(inv.receipt_total) + '，已确认本公司扣费 ' + money(inv.confirmed_fee) + '，客户待收 ' + money(inv.receipt_balance) + '。',
    owner: '经办人', action: !paid && record ? { type: 'open_add_receipt', label: inv.receipts.length ? '补登收汇' : '登记收汇' } : undefined,
    secondary_action: secondaryAction }];
  const conversions: CheckItem[] = [];
  for (const r of inv.receipts) {
    const id = Number(r.id);
    const scope = String(r.receipt_date).slice(0, 10) + ' · ' + inv.currency + ' ' + money(r.amount);
    const files = attachmentUrls(r.slip_url);
    for (const fee of r.fees.filter(f => f.status === 'PENDING')) {
      collection.push({ key: 'fee-' + id + '-' + fee.fee_type, title: INVOICE_FEE_LABEL[fee.fee_type], scope, status: 'warn', state_label: '待财务核实',
        detail: inv.currency + ' ' + money(fee.amount) + '，财务或管理员核对承担方及凭证。客户待收 ' + money(inv.receipt_balance) + '。', owner: '财务 / 管理员',
        action: canReviewFee ? { type: 'open_fee', receipt_id: id, kind: fee.fee_type, label: '核实扣费' } : undefined });
    }
    collection.push({ key: 'slip-' + id, title: '收汇水单', scope, status: files.length ? 'done' : 'todo', state_label: files.length ? '已归档' : '缺收汇水单',
      detail: '', owner: '经办人', files, action: !files.length && record ? { type: 'upload_receipt_slip', receipt_id: id, label: '补传水单' } : undefined });
    const state = conversionStatus(+r.amount, Number(r.conversion_amount || 0));
    conversions.push({ key: 'conversion-' + id, title: '银行结汇', scope, status: state === '已结汇' ? 'done' : 'todo', state_label: state,
      detail: '已结汇 ' + inv.currency + ' ' + money(r.conversion_amount || 0), owner: '经办人',
      action: state !== '已结汇' && record ? { type: 'open_conversion', receipt_id: id, label: '登记结汇' } : undefined });
  }
  if (!conversions.length) conversions.push({ key: 'conversion-wait', title: '银行结汇', scope: inv.invoice_no, status: 'todo',
    state_label: '待收汇', detail: '先登记收汇，再按银行记录办理结汇。', owner: '经办人' });
  return [stage('collection','货款与扣费',collection),
    stage('conversion','银行结汇',conversions, inv.receipts.length ? '已结汇 ' + conversions.filter(c => c.status === 'done').length + '/' + inv.receipts.length + ' 笔' : '尚无收汇，请先登记收汇')];
}

export async function invoiceChecklist(db: DataSource, inv: Invoice, actor: Actor): Promise<InvoiceCheckResponse> {
  const menu = resolveMenuKeys(actor.role, actor.menu_keys);
  const financial = isAdminRole(actor.role) || actor.role === UserRole.FINANCE;
  const ids = [...new Set(inv.items.filter(i => i.order_no).map(i => +i.order_id))];
  // order_company_id 仅由已验证双主体权限的发票详情返回，使用原订单 ID 限定可查范围。
  const costId = inv.items.find(i => i.order_company_id)?.order_company_id;
  const foreignIds = inv.items.filter(i => costId && i.order_company_id === costId).map(i => +i.order_id);
  const foreignSql = (id: string, company: string) => costId ? ' OR (' + id + ' IN (?) AND ' + company + '=?)' : '';
  const foreignParams = costId ? [foreignIds, costId] : [];
  const sources = new Map<string, Source[]>();
  function addFiles(kind: string, urls: string | null, source: string) {
    const current = sources.get(kind) || [];
    for (const url of attachmentUrls(urls)) if (!current.some(f => f.url === url)) current.push({ name: kind, url, source });
    sources.set(kind, current);
  }
  addFiles('商业发票', inv.source_url, '出口发票');
  const orders: CheckItem[] = [];
  const canOrders = menu.includes('orders'), canSettle = menu.includes('settlements');
  if (inv.order_restricted) orders.push(restricted('cross-access','关联订单','请由有双主体结算权限的财务人员核对关联订单。'));
  else if (!canOrders) orders.push(restricted('orders-access','关联订单','需订单菜单权限查看。'));
  else {
    if (!ids.length || inv.items.some(i => !i.order_no)) orders.push({ key: 'order-links', title: '款项行对应订单', scope: inv.invoice_no, status: 'todo',
      state_label: '待关联订单', detail: '请核对本票款项明细中的订单。', owner: '业务', action: { type: 'open_items', label: '核对款项行' } });
    const rows = ids.length ? await db.query(`SELECT o.id,o.order_no,o.status,o.att_po,o.att_packing,
      (SELECT COUNT(*) FROM order_shipment sh WHERE sh.order_id=o.id) shipments,
      NOT EXISTS (SELECT 1 FROM export_invoice_item ei JOIN export_invoice e ON e.id=ei.invoice_id AND e.deleted=0
        WHERE ei.order_id=o.id AND e.id<>?) exclusive_invoice FROM order_main o WHERE o.id IN (?) AND (o.company_id <=> ?${foreignSql('o.id','o.company_id')}) AND o.deleted=0`, [inv.id, ids, inv.company_id, ...foreignParams]) : [];
    for (const o of rows) {
      const cross = foreignIds.includes(+o.id);
      if (cross) o.order_no = '滔远 · ' + o.order_no;
      const action = cross ? undefined : { type: 'route' as const, label: '查看订单', route: '/orders/' + o.id + '/view' };
      if (o.status === 'DRAFT') orders.push({ key: 'draft-' + o.id, title: '订单状态', scope: o.order_no, status: 'warn', state_label: '订单草稿',
        detail: '订单尚未正式下单。', owner: '业务', action });
      orders.push({ key: 'shipment-' + o.id, title: '订单出货', scope: o.order_no, status: +o.shipments ? 'done' : 'todo',
        state_label: +o.shipments ? '已有出货记录' : '待补出货', detail: '该订单共 ' + o.shipments + ' 批出货。', owner: '业务 / 船务', action });
      orders.push({ key: 'po-' + o.id, title: '客户 PO', scope: o.order_no, status: o.att_po ? 'done' : 'todo', state_label: o.att_po ? '已有原件' : '待补客户 PO',
        detail: '', owner: '业务', action, files: cross ? [] : attachmentUrls(o.att_po) });
      if (!cross && Number(o.exclusive_invoice)) addFiles('装箱单', o.att_packing, o.order_no);
    }
  }
  if (!menu.includes('contracts')) orders.push(restricted('contract-access','采购或加工合同','需合同菜单权限核对签章。'));
  else if (ids.length) {
    // §2.3 合同签章：查询带 portal_status，按真实状态给出明确的 state_label + detail（不再留空 detail），
    // 未完成统一给「去补盖章件」并带 #contract-stamp 锚点，点击直达合同页「落款·盖章」补传纸质件。
    const contracts = await db.query(`SELECT id,company_id,contract_no,portal_status,stamp_mode,stamp_paper_url,stamped_at,stamped_by_supplier,revised,JSON_UNQUOTE(JSON_EXTRACT(snapshot_json,'$.stamped_at')) AS snapshot_stamp
      FROM contract WHERE order_id IN (?) AND (company_id <=> ?${foreignSql('order_id','company_id')}) AND deleted=0 AND status<>'CANCELLED' ORDER BY id`, [ids, inv.company_id, ...foreignParams]);
    for (const c of contracts) {
      const cross = costId && +c.company_id === costId;
      const paper = c.stamp_mode === 'PAPER' || (!c.stamp_mode && c.stamp_paper_url);
      const electronic = !!c.stamped_at && !!c.stamped_by_supplier && (c.stamp_mode === 'ESEAL' || (!c.stamp_mode && !paper && Number.isFinite(Date.parse(c.snapshot_stamp))));
      const done = !Number(c.revised) && (electronic || (paper && !!c.stamp_paper_url));
      const state_label = done ? (electronic ? '已盖电子章' : '已有纸质盖章件')
        : Number(c.revised) ? '改版待重签'
        : c.portal_status === 'DRAFT' ? '合同未推送'
        : paper && !c.stamp_paper_url ? '待补纸质盖章件'
        : '待签章';
      const detail = done ? ''
        : Number(c.revised) ? '合同修改后需重新盖章，可让供应商重签或在合同页补传最新盖章件。'
        : c.portal_status === 'DRAFT' ? '草稿合同尚未推送，可推送走电子章或在合同页补传纸质盖章件。'
        : paper && !c.stamp_paper_url ? '请在合同页「落款·盖章」上传双方纸质盖章件。'
        : '供应商可在门户电子签章，或由业务/管理员在合同页补传纸质盖章件。';
      orders.push({ key: 'contract-' + c.id, title: '合同签章', scope: cross ? '滔远 · ' + c.contract_no : c.contract_no, status: done ? 'done' : 'warn',
        state_label, detail: cross ? '请切换至滔远核对原合同。' + detail : detail, owner: '业务',
        action: cross ? undefined : { type: 'route', label: done ? '查看合同' : '去补盖章件', route: '/contracts/' + c.id + '/edit#contract-stamp' },
        files: paper && !cross ? attachmentUrls(c.stamp_paper_url) : [] });
    }
  }
  if (ids.length && menu.includes('ai-tools')) {
    const customs = await db.query(`SELECT DISTINCT c.title,c.packing_url FROM customs_doc c JOIN customs_doc_order co ON co.doc_id=c.id
      WHERE co.order_id IN (?) AND c.company_id <=> ? AND c.deleted=0
      AND NOT EXISTS (SELECT 1 FROM customs_doc_order d WHERE d.doc_id=c.id AND
        (d.order_id NOT IN (?) OR EXISTS (SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id AND e.deleted=0
          AND e.company_id <=> c.company_id WHERE i.order_id=d.order_id AND e.id<>?)))`, [ids, inv.company_id, ids, inv.id]);
    for (const c of customs) addFiles('装箱单', c.packing_url, c.title);
  }
  const stages = collectionStages(inv, actor);
  const settlement = canSettle ? await collectSettlements(db, inv, ids, financial, financial || actor.role === UserRole.BUSINESS) :
    { checks: [restricted('settle-access','结算单','需结算菜单权限查看。')], refunds: [] as CheckItem[] };
  if (canSettle && !financial) settlement.refunds.push(restricted('profit-access','结算单净利','需财务核对成本和最终净利。'));
  stages.push(stage('settlement','订单与结算',orders.concat(settlement.checks)), canSettle ? stage('refund','出口退税与利润',settlement.refunds) :
    { key: 'refund', title: '出口退税与利润', status: 'restricted', summary: '需结算菜单权限查看', items: [] });
  const docs = await db.query(`SELECT d.id,d.kind,d.file_url,d.original_name,d.created_by,
    EXISTS(SELECT 1 FROM invoice_receipt r WHERE r.slip_url=d.file_url) AS used_slip
    FROM invoice_check_document d WHERE d.invoice_id=? ORDER BY d.id`, [inv.id]);
  // §4.7 原件区联动：本票已导入的「电子税务局报关单 / 数电进项专票」记录摘要，
  // 有系统核验记录即可视为该原件齐备（仍可由用户补传扫描件）。
  const linked = new Map<string, ArchiveLinkedRecord[]>();
  if ((financial || menu.includes('export-tax')) && inv.company_id != null) {
    const keyword = encodeURIComponent(inv.invoice_no);
    const declarations = await db.query(
      `SELECT declaration_no,source_values FROM export_tax_declaration WHERE company_id=? AND contract_no=?`,
      [inv.company_id, inv.invoice_no]);
    if (declarations.length) {
      const statuses = new Set<string>();
      let pieceQty = 0;
      let usd = 0;
      for (const row of declarations) {
        const values = typeof row.source_values === 'string' ? JSON.parse(row.source_values) : row.source_values ?? {};
        pieceQty += Number(values['成交数量']) || 0;
        usd += Number(values['美元离岸价']) || 0;
        if (values['数据类型']) statuses.add(String(values['数据类型']).trim());
      }
      const taxState = statuses.size === 1 ? [...statuses][0] : '部分已使用';
      linked.set('报关单', [{
        label: '电子税务局报关单（' + declarations.length + ' 条 · ' + piece(pieceQty) + ' 件）',
        detail: 'USD ' + money(usd) + ' · 状态：' + taxState,
        route: '/export-tax?tab=declarations&keyword=' + keyword,
      }]);
    }
    const [invoiceLines] = await db.query(
      `SELECT COUNT(*) AS line_count,COALESCE(SUM(total_amount),0) AS total,COALESCE(SUM(refundable_amount),0) AS refundable
       FROM export_tax_invoice_line WHERE company_id=? AND contract_no=? AND invoice_status='正常' AND is_positive=1`,
      [inv.company_id, inv.invoice_no]);
    if (invoiceLines && Number(invoiceLines.line_count) > 0) {
      linked.set('采购发票', [{
        label: '电子税务局数电进项专票（' + Number(invoiceLines.line_count) + ' 行）',
        detail: '价税合计 ¥' + money(invoiceLines.total) + ' · 应退税额 ¥' + money(invoiceLines.refundable),
        route: '/export-tax?tab=invoices&keyword=' + keyword,
      }]);
    }
  }
  const archives: ArchiveBucket[] = CHECK_KINDS.map(kind => {
    const uploaded = docs.filter(d => d.kind === kind).map(d => ({ id: Number(d.id), name: d.original_name, url: d.file_url,
      created_by: d.created_by == null ? null : Number(d.created_by), can_delete: !Number(d.used_slip) && canDeleteArchive(actor, d.created_by) }));
    const sourceFiles = (sources.get(kind) || []).filter(f => !uploaded.some(d => d.url === f.url));
    const linkedRecords = linked.get(kind) ?? [];
    const required = kind !== '其他凭证';
    return {
      kind, required,
      status: required && !sourceFiles.length && !uploaded.length && !linkedRecords.length ? 'todo' : 'done',
      source_files: sourceFiles, uploaded_docs: uploaded,
      ...(linkedRecords.length ? { linked_records: linkedRecords } : {}),
    };
  });
  const pending = stages.flatMap(s => s.items.filter(i => i.status === 'todo' || i.status === 'warn'));
  const blockers = [...new Set(pending.map(i => i.state_label))];
  const next = pending.find(i => i.key.startsWith('fee-'));
  const actionable = pending.filter(i => i.key !== 'conversion-wait');
  const nextStep = next ? next.title + ' ' + next.detail.split('，')[0] + ' 待核实' :
    [...new Set(actionable.map(i => i.state_label))].slice(0, 2).join('、');
  const missing = archives.filter(a => a.required && a.status !== 'done').map(a => a.kind);
  const required = archives.filter(a => a.required).length;
  const hasRestricted = stages.some(s => s.status === 'restricted' || s.items.some(i => i.status === 'restricted'));
  const businessDone = !hasRestricted && stages.every(s => s.status === 'done');
  const closed = businessDone && !missing.length;
  const headline = closed ? '本票已办结' : businessDone ? '业务已办完 · 原件缺' + missing.join('、') :
    pending.length ? pending.length + ' 项待办 · ' + nextStep : (!financial || !canSettle ? '可见事项已齐备 · 需财务核对' : '可见事项已齐备 · 其余环节需授权岗位核对');
  return { invoice_no: inv.invoice_no, stages, archives, summary: { closed, business_done: businessDone, has_restricted: hasRestricted,
    todo_count: pending.length, headline, blockers, archive_count: required - missing.length, archive_required: required, missing_archives: missing } };
}
