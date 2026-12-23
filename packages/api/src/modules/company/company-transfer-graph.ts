import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { canTransferDocument, isAdminRole, UserRole } from '@i9/types';
import { EntityManager } from 'typeorm';
import { checkReceiptRoute } from '../invoice/domestic-offset';
import { canRead, DocRef, DocumentKind, InternalUser, keyOf, kinds, typeOf } from './company-document';
import { tracedOffsetDocuments } from './company-transfer-dependencies';

export interface TransferDocument extends DocRef {
  no: string;
  label: string;
  companyId: number;
}

interface Relation {
  left: DocumentKind;
  right: DocumentKind;
  from: string;
  leftId: string;
  rightId: string;
  filter?: string;
}

function relation(left: DocumentKind, right: DocumentKind, from: string, leftId: string, rightId: string, filter?: string): Relation {
  return { left, right, from, leftId, rightId, filter };
}

function header(left: DocumentKind, right: DocumentKind, column: string) {
  return relation(left, right, `${left} h`, 'h.id', `h.${column}`);
}

// 只按主键、已保存的来源单号或合并开票组号追溯。款号、客户、工厂及金额不能用来判断归属。
const relations = [
  header('quotation', 'sample_garment', 'sample_id'),
  relation('quotation', 'sample_garment', 'sample_quote_source s', 's.quote_id', 's.sample_id'),
  header('order_main', 'quotation', 'quote_id'),
  relation('order_main', 'quotation', 'order_material m JOIN quotation_item q ON q.id=m.quote_item_id', 'm.order_id', 'q.quote_id'),
  header('contract', 'contract', 'parent_id'),
  header('contract', 'order_main', 'order_id'),
  relation('contract', 'order_main', 'contract_material m JOIN order_material o ON o.id=m.order_material_id', 'm.contract_id', 'o.order_id'),
  header('reconciliation', 'contract', 'contract_id'),
  relation('reconciliation', 'contract', 'reconciliation_shipment s', 's.reconcile_id', 's.contract_id'),
  relation('reconciliation', 'contract', 'contract_shipment s', 's.reconcile_id', 's.contract_id'),
  relation('reconciliation', 'contract', 'reconciliation_shipment r JOIN contract_shipment s ON s.id=r.shipment_id', 'r.reconcile_id', 's.contract_id'),
  relation('reconciliation', 'reconciliation', 'reconciliation a JOIN reconciliation b ON b.invoice_group=a.invoice_group AND a.id<b.id',
    'a.id', 'b.id', "a.invoice_group<>'' AND a.deleted=0 AND b.deleted=0"),
  relation('reconciliation', 'sample_garment', 'reconciliation_labor_item l', 'l.reconcile_id', 'l.sample_id'),
  header('prepayment', 'contract', 'contract_id'),
  relation('prepayment', 'contract', 'prepayment_contract c', 'c.prepayment_id', 'c.contract_id'),
  header('payment_request', 'contract', 'contract_id'),
  header('payment_request', 'reconciliation', 'reconcile_id'),
  relation('payment_request', 'reconciliation', 'payment_request_line l', 'l.pr_id', 'l.reconcile_id', 'l.deleted=0'),
  header('settlement', 'order_main', 'order_id'),
  relation('settlement', 'reconciliation', 'settlement_cost c JOIN reconciliation r ON r.reconcile_no=c.reconcile_no',
    'c.settlement_id', 'r.id', "c.source='AUTO'"),
  relation('settlement', 'export_invoice', 'settlement_receipt r JOIN export_invoice i ON i.invoice_no=r.invoice_no',
    'r.settlement_id', 'i.id', "r.source='INVOICE'"),
  relation('export_invoice', 'order_main', 'export_invoice_item i', 'i.invoice_id', 'i.order_id'),
  relation('customs_doc', 'order_main', 'customs_doc_order o', 'o.doc_id', 'o.order_id'),
];

function grouped(refs: DocRef[]) {
  const groups = new Map<DocumentKind, number[]>();
  for (const ref of refs) {
    if (!groups.has(ref.kind)) groups.set(ref.kind, []);
    groups.get(ref.kind)!.push(ref.id);
  }
  return groups;
}

// 每层一次查找正、反向引用。按当前层的主键限制每段查询，合并付款行和跨订单用料均可反查。
const groupedMembers: Partial<Record<DocumentKind, DocumentKind[]>> = {
  payment_request: ['reconciliation'], prepayment: ['contract'],
  reconciliation: ['reconciliation', 'contract'], export_invoice: ['order_main'],
};

async function neighbors(manager: EntityManager, frontier: DocRef[], membersOnly = false) {
  const ids = grouped(frontier);
  const selects: string[] = [];
  const params: number[][] = [];
  for (const [index, r] of relations.entries()) {
    if (membersOnly && !groupedMembers[r.left]?.includes(r.right)) continue;
    const conditions: string[] = [];
    const directions: [DocumentKind, string][] = [[r.left, r.leftId]];
    // 目标主体的合并单只查自己保存的成员。合并开票组的两张对账单地位相同。
    if (!membersOnly || r.left === r.right) directions.push([r.right, r.rightId]);
    for (const [kind, column] of directions) {
      if (ids.has(kind)) {
        conditions.push(`${column} IN (?)`);
        params.push(ids.get(kind)!);
      }
    }
    if (!conditions.length) continue;
    selects.push(`SELECT DISTINCT ${index} relationId,${r.leftId} leftId,${r.rightId} rightId FROM ${r.from}
      WHERE (${conditions.join(' OR ')}) AND ${r.leftId} IS NOT NULL AND ${r.rightId} IS NOT NULL ${r.filter ? 'AND ' + r.filter : ''}`);
  }
  if (!selects.length) return [];
  const rows = await manager.query(selects.join(' UNION ALL '), params);
  return rows.map((row: any) => {
    const r = relations[row.relationId];
    return { index: Number(row.relationId), left: { kind: r.left, id: Number(row.leftId) }, right: { kind: r.right, id: Number(row.rightId) } };
  });
}

// 已属目标主体的普通单据是边界。若该单合并了多份凭证，仍须核对同一组合单的其他明确成员。
async function targetGroupMembers(manager: EntityManager, targets: DocRef[], actor: InternalUser) {
  const members = new Map<string, Map<string, DocRef>>(targets.map(ref => [keyOf(ref), new Map()]));
  for (const edge of await neighbors(manager, targets, true)) {
    members.get(keyOf(edge.left))?.set(keyOf(edge.right), edge.right);
    if (edge.left.kind === edge.right.kind) members.get(keyOf(edge.right))?.set(keyOf(edge.left), edge.left);
  }
  const links: string[] = [];
  const refs: DocRef[] = [];
  let restrictedGroup = false;
  for (const target of targets) {
    const list = [...members.get(keyOf(target))!.values()];
    const sameInvoice = target.kind === 'reconciliation' && list.some(r => r.kind === 'reconciliation');
    if (list.length < 2 && !sameInvoice) continue;
    if (!canRead(target.kind, actor) && actor.role !== UserRole.BUSINESS && actor.role !== UserRole.FINANCE) {
      restrictedGroup = true;
      continue;
    }
    for (const member of list) {
      refs.push(member);
      links.push(`${keyOf(target)}:${keyOf(member)}`);
    }
  }
  return { refs, links, restrictedGroup };
}

interface DocumentRow extends TransferDocument {
  createdBy: number;
  customerId: number | null;
  buyerId: number | null;
  state: string | null;
  modified: string;
}

async function loadDocuments(manager: EntityManager, refs: DocRef[]): Promise<DocumentRow[]> {
  const selects: string[] = [];
  const params: number[][] = [];
  for (const [kind, ids] of grouped(refs)) {
    const spec = typeOf(kind);
    // 报价按客户授权整张隐藏。订单、样衣只遮蔽机密客户名称，本预览不读取或展示客户名称。
    const parties = kind === 'quotation' ? 'd.customer_id customerId,d.buyer_id buyerId' : 'NULL customerId,NULL buyerId';
    const modified = kind === 'customs_doc' ? 'd.created_at' : 'd.updated_at';
    selects.push(`SELECT '${kind}' kind,d.id,${spec.no} no,d.company_id companyId,d.created_by createdBy,
      ${parties},${spec.status} state,CAST(${modified} AS CHAR) modified FROM ${kind} d
      WHERE d.id IN (?) ${kind === 'prepayment' ? '' : 'AND d.deleted=0'}`);
    params.push(ids);
  }
  const rows = await manager.query(selects.join(' UNION ALL '), params);
  return rows.map((r: any) => ({ ...r, id: Number(r.id), companyId: r.companyId == null ? null : Number(r.companyId), label: typeOf(r.kind).label }));
}

function permitted(row: DocumentRow, actor: InternalUser, visible: Set<number> | null, isRoot = false) {
  // 2026-12-15 业务要求：业务员/财务对根单据有权修改公司主体时，允许连同整组关联单据一并更正
  // （避免因关联了下游对账单/付款单/结算单/出口发票或他人经办单被拦，导致工厂开票受阻）；
  // 根单据仍严格校验 canTransferDocument，报价单仍保留机密客户可见性保护。
  const allowedByRole = isRoot
    ? canTransferDocument(row.kind, actor, row.createdBy)
    : (isAdminRole(actor.role) || actor.role === UserRole.BUSINESS || actor.role === UserRole.FINANCE || canTransferDocument(row.kind, actor, row.createdBy));
  if (!allowedByRole) return false;
  return row.kind !== 'quotation' || !visible || [row.customerId, row.buyerId].every(id => id == null || visible.has(Number(id)));
}

const restricted = '部分关联单据超出当前账号的办理范围，请由对整组单据有权限的人员办理。';

// 财务已选择保留滔远订单。发票明细、收汇、扣费和归档原件按 invoice_id 归属，
// 本次只变更发票主表，绝不按款号扩展到采购、对账和付款。
export async function buildInvoiceOnlyGraph(manager: EntityManager, root: DocRef, actor: InternalUser, fromId: number, toId: number) {
  const [invoice] = await loadDocuments(manager, [root]);
  if (invoice?.kind !== 'export_invoice' || invoice.companyId !== fromId) {
    throw new NotFoundException('当前主体下未找到该出口发票');
  }
  if (!permitted(invoice, actor, null, true)) throw new ForbiddenException('当前账号无权办理该单的主体更正');
  const documents: TransferDocument[] = [{ ...root, companyId: fromId, label: invoice.label, no: invoice.no }];
  const blockers: string[] = [];
  const lines = await manager.query(
    `SELECT i.*,e.currency,e.total_amount,o.currency AS order_currency,o.order_no,o.updated_at,o.settled_at
       FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
       LEFT JOIN order_main o ON o.id=i.order_id AND o.deleted=0 AND o.company_id=?
       WHERE i.invoice_id=? ORDER BY i.id`, [fromId, root.id]);
  const retainedOrders = [...new Set<string>(lines.map(row => row.order_no).filter(Boolean))];
  if (!lines.length || lines.some(row => !row.order_no)) {
    blockers.push('请先核对出口发票，所有款项行均须关联滔远的有效原订单。');
  }
  if (lines.some(row => row.settled_at)) blockers.push('关联订单已结清，不能单独更正出口发票主体。');
  if (lines.some(row => row.order_no && row.order_currency !== row.currency)) blockers.push('订单与发票币种不一致，请先核对。');
  const orders = lines.filter(row => row.order_no).map(row => row.order_id);
  // 同一订单的出口收入必须同属一家公司，避免其中一票转出后另一票漏算。
  const otherIncome = await manager.query(
    `SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
       WHERE i.order_id IN (?) AND e.id<>? AND e.deleted=0 AND NOT (e.company_id <=> ?) LIMIT 1`,
    [orders.length ? orders : [0], root.id, toId]);
  if (otherIncome.length) blockers.push('原订单另有未归入达泰的出口发票，请先核对整单收入归属，不能单独转出本票。');
  try {
    await checkReceiptRoute(manager, root.id, fromId, false);
  } catch (err) {
    if (!(err instanceof BadRequestException)) throw err;
    blockers.push(err.message);
  }
  const domestic = await manager.query(
    `SELECT id FROM domestic_invoice_order WHERE order_id IN (?)
       UNION ALL SELECT id FROM domestic_receipt WHERE export_invoice_id=? AND voided_at IS NULL LIMIT 1`,
    [orders.length ? orders : [0], root.id]);
  if (domestic.length) blockers.push('关联订单或出口发票已用于内销开票或抵减，请先核实内销归属。');
  const settlements = await manager.query(
    `SELECT s.settlement_no,s.company_id,s.status,s.profit_reviewed_at FROM settlement s
       WHERE s.deleted=0 AND (s.order_id IN (?) OR EXISTS (
         SELECT 1 FROM settlement_receipt sr LEFT JOIN invoice_receipt ir ON ir.id=sr.source_receipt_id
          WHERE sr.settlement_id=s.id AND (sr.invoice_no=? OR ir.invoice_id=?))) ORDER BY s.id`,
    [orders.length ? orders : [0], invoice.no, root.id]);
  if (settlements.some(s => s.status !== 'DRAFT' || s.profit_reviewed_at || Number(s.company_id) !== fromId)) {
    blockers.push('已有确认结算、核定净利或其他主体的结算记录，不能单独更正出口发票主体。');
  } else if (settlements.length) {
    blockers.push('请在滔远「结算清单」核对旧草稿 ' + settlements.map(s => s.settlement_no).join('、') +
      '。确认无需保留后，由主管或管理员在「更多 → 删除」处理，再更正发票。');
  }
  // 收汇和扣费的调整不一定会更新发票时间，须单独纳入确认凭据。
  const receipts = await manager.query('SELECT * FROM invoice_receipt WHERE invoice_id=? ORDER BY id', [root.id]);
  const fees = await manager.query('SELECT * FROM invoice_receipt_fee WHERE invoice_id=? ORDER BY id', [root.id]);
  const files = await manager.query('SELECT id,file_url FROM invoice_check_document WHERE invoice_id=? ORDER BY id', [root.id]);
  return { documents, blockers, retainedOrders, signature: [invoice, lines, receipts, fees, files] };
}

export async function buildTransferGraph(
  manager: EntityManager,
  root: DocRef,
  actor: InternalUser,
  visibleIds: number[] | null,
  fromId: number,
  toId: number,
  preserveExportInvoice = false,
) {
  const visible = visibleIds === null ? null : new Set(visibleIds.map(Number));
  const seen = new Set<string>();
  const documents: TransferDocument[] = [];
  const retainedInvoices = new Map<number, DocumentRow>();
  const issues = new Set<string>();
  const pendingReview = new Set<string>();
  const nodes: string[] = [];
  const edges = new Set<string>();
  let pending = [root];
  while (pending.length) {
    for (const ref of pending) seen.add(keyOf(ref));
    const rows = await loadDocuments(manager, pending);
    const frontier: DocRef[] = [];
    const targetGroups: DocRef[] = [];
    if (documents.length === 0 && !rows.length) throw new NotFoundException('当前主体下未找到该单据');
    for (const row of rows) {
      const isRoot = row.kind === root.kind && row.id === root.id;
      const shared = row.companyId == null && (row.kind === 'sample_garment' || row.kind === 'quotation');
      if (isRoot && row.companyId !== fromId) {
        if (shared && permitted(row, actor, visible, true)) throw new BadRequestException('该资料由两个主体共享，无需修改公司主体');
        throw new NotFoundException('当前主体下未找到该单据');
      }
      nodes.push(JSON.stringify([keyOf(row), row.companyId, row.no, row.state, row.modified]));
      if (shared) continue;
      if (row.companyId === toId) {
        if (groupedMembers[row.kind]) targetGroups.push(row);
        continue;
      }
      if (row.companyId == null) {
        if (permitted(row, actor, visible, isRoot)) pendingReview.add(row.label + ' ' + (row.no || '#' + row.id));
        else issues.add(restricted);
        continue;
      }
      if (row.companyId !== fromId) {
        issues.add('关联单据涉及其他公司，请先核实原单的关联关系。');
        continue;
      }
      // 达泰 → 滔远更正订单/采购等单据主体时，关联的达泰出口发票默认留在达泰，
      // 不随订单拉入滔远，也不借由拼柜发票连带拖走同票其他达泰订单。
      if (preserveExportInvoice && row.kind === 'export_invoice') {
        retainedInvoices.set(row.id, row);
        continue;
      }
      if (!permitted(row, actor, visible, isRoot)) {
        if (isRoot && row.kind === 'quotation') throw new NotFoundException('当前主体下未找到该单据');
        if (isRoot) throw new ForbiddenException('当前账号无权办理该单的主体更正');
        issues.add(restricted);
        continue;
      }
      documents.push({ kind: row.kind, id: row.id, no: row.no, label: row.label, companyId: row.companyId });
      frontier.push(row);
    }
    if (!frontier.length && !targetGroups.length) break;
    const next = new Map<string, DocRef>();
    for (const link of await neighbors(manager, frontier)) {
      edges.add(`${link.index}:${keyOf(link.left)}:${keyOf(link.right)}`);
      for (const ref of [link.left, link.right]) if (!seen.has(keyOf(ref))) next.set(keyOf(ref), ref);
    }
    for (const ref of await tracedOffsetDocuments(manager, frontier, fromId)) {
      if (!seen.has(keyOf(ref))) next.set(keyOf(ref), ref);
    }
    const boundary = await targetGroupMembers(manager, targetGroups, actor);
    if (boundary.restrictedGroup) issues.add(restricted);
    for (const link of boundary.links) edges.add(link);
    for (const ref of boundary.refs) if (!seen.has(keyOf(ref))) next.set(keyOf(ref), ref);
    pending = [...next.values()];
  }
  documents.sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || a.id - b.id);
  const retainedInvoiceIds = [...retainedInvoices.keys()].sort((a, b) => a - b);
  const retainedInvoiceNos = retainedInvoiceIds.map(id => retainedInvoices.get(id)!.no || '#' + id);
  if (retainedInvoiceIds.length) {
    const movingOrderIds = documents.filter(d => d.kind === 'order_main').map(d => d.id);
    const movingSettlementIds = documents.filter(d => d.kind === 'settlement').map(d => d.id);
    if (movingOrderIds.length || movingSettlementIds.length) {
      const settlements: { settlement_no: string; company_id: number; status: string; profit_reviewed_at: unknown }[] = await manager.query(
        `SELECT settlement_no, company_id, status, profit_reviewed_at
           FROM settlement
          WHERE deleted = 0 AND (id IN (?) OR order_id IN (?))
          ORDER BY id`,
        [movingSettlementIds.length ? movingSettlementIds : [0], movingOrderIds.length ? movingOrderIds : [0]],
      );
      if (settlements.some(s => s.status !== 'DRAFT' || s.profit_reviewed_at || Number(s.company_id) !== fromId)) {
        issues.add('关联订单已有已确认、已核定净利或其他主体的结算记录，达泰出口发票保留在达泰时不能将订单转入滔远。');
      } else if (settlements.length) {
        issues.add('关联订单在达泰已有结算草稿 ' + settlements.map(s => s.settlement_no).join('、') +
          '。达泰出口发票不会随订单转入滔远，请先由主管或管理员在达泰「结算清单」核对并删除旧草稿后，再将订单转入滔远。');
      }
    }
    if (movingOrderIds.length) {
      const linkedRows: { settled_at: unknown; order_currency: string | null; invoice_currency: string | null }[] = await manager.query(
        `SELECT o.settled_at, o.currency AS order_currency, e.currency AS invoice_currency
           FROM export_invoice_item i
           JOIN export_invoice e ON e.id = i.invoice_id AND e.deleted = 0
           JOIN order_main o ON o.id = i.order_id AND o.deleted = 0
          WHERE i.invoice_id IN (?) AND i.order_id IN (?)
          ORDER BY i.id`,
        [retainedInvoiceIds, movingOrderIds],
      );
      if (linkedRows.some(r => r.settled_at)) {
        issues.add('关联订单已结清，达泰出口发票保留在达泰时不能将订单转入滔远。');
      }
      if (linkedRows.some(r => r.order_currency && r.invoice_currency && r.order_currency !== r.invoice_currency)) {
        issues.add('订单与保留在达泰的出口发票币种不一致，请先核对。');
      }
    }
    const domesticReceipts = await manager.query(
      'SELECT id FROM domestic_receipt WHERE export_invoice_id IN (?) AND voided_at IS NULL LIMIT 1',
      [retainedInvoiceIds],
    );
    if (domesticReceipts.length) {
      issues.add('保留在达泰的出口发票已用于内销美元抵减，请先核实内销归属，不能将关联订单转入滔远。');
    }
    for (const invoiceId of retainedInvoiceIds) {
      try {
        await checkReceiptRoute(manager, invoiceId, fromId, false);
      } catch (err) {
        if (!(err instanceof BadRequestException)) throw err;
        issues.add(err.message);
      }
    }
  }
  if (pendingReview.size) {
    issues.add('请先在工作台「历史单据待归类」核实以下单据，再更正主体。' + [...pendingReview].sort().join('、'));
  }
  return {
    documents,
    blockers: [...issues].sort(),
    retainedInvoices: retainedInvoiceNos.length ? retainedInvoiceNos : undefined,
    signature: [nodes.sort(), [...edges].sort(), retainedInvoiceNos],
  };
}
