import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { storedCompanyFile } from '../../common/services/company-file-access';
import type { DocRef, DocumentKind } from './company-document';

function idsOf(documents: DocRef[], kind: DocumentKind) {
  return documents.filter(doc => doc.kind === kind).map(doc => doc.id);
}

async function sampleSources(manager: EntityManager, docs: DocRef[], from: number, to: number) {
  const samples = idsOf(docs, 'sample_garment'), quotes = idsOf(docs, 'quotation');
  if (!samples.length && !quotes.length) return [];
  return manager.query(`SELECT s.quote_id,s.sample_id,s.created_sample,d.sample_id AS target_sample,
      COALESCE(g.deleted,1) AS target_deleted
    FROM sample_quote_source s LEFT JOIN sample_quote_source d ON d.company_id=? AND d.quote_id=s.quote_id
    LEFT JOIN sample_garment g ON g.id=d.sample_id
    WHERE s.company_id=? AND (s.quote_id IN (?) OR s.sample_id IN (?)) ORDER BY s.quote_id`,
  [to, from, quotes.length ? quotes : [0], samples.length ? samples : [0]]);
}

async function invoiceFiles(manager: EntityManager, docs: DocRef[]) {
  const paths = new Set<string>();
  for (const [kind, column] of [['export_invoice','source_url'], ['reconciliation','invoice_url']] as const) {
    const ids = idsOf(docs, kind);
    if (!ids.length) continue;
    const rows = await manager.query(`SELECT ${column} AS urls FROM ${kind} WHERE id IN (?) AND ${column} IS NOT NULL`, [ids]);
    for (const row of rows) for (const url of row.urls.split(',')) {
      const path = storedCompanyFile(url.trim());
      if (path) paths.add(path.toLowerCase());
    }
  }
  return [...paths].sort();
}

interface OffsetEntry { kind: 'prepayment' | 'payment_request'; id: number; factory: number; units: string }

// 历史冲抵只存工厂余额和申请累计额。仅在同厂已冲抵的两侧均完整迁移且金额相符时可安全更正。
async function offsetEntries(manager: EntityManager, docs: DocRef[], from: number) {
  const preps = idsOf(docs, 'prepayment'), requests = idsOf(docs, 'payment_request');
  const ledger = {
    prepayment: "SELECT 'prepayment' kind,id,factory_id factory,CAST(used_amount*10000 AS SIGNED) units FROM prepayment WHERE company_id=? AND used_amount>0",
    payment_request: "SELECT 'payment_request' kind,id,factory_id factory,CAST(prepay_offset*10000 AS SIGNED) units FROM payment_request WHERE company_id=? AND deleted=0 AND approval_status IN ('APPROVED','PAID') AND prepay_offset>0",
  };
  const factories = new Set<number>();
  for (const [kind, ids] of [['prepayment',preps], ['payment_request',requests]] as const) {
    if (!ids.length) continue;
    for (const row of await manager.query(ledger[kind] + ' AND id IN (?)', [from, ids])) factories.add(+row.factory);
  }
  if (!factories.size) return [];
  const factoryIds = [...factories].sort((a,b) => a-b);
  const entries: OffsetEntry[] = await manager.query(`${ledger.prepayment} AND factory_id IN (?) UNION ALL
    ${ledger.payment_request} AND factory_id IN (?) ORDER BY factory,kind,id`, [from,factoryIds,from,factoryIds]);
  return entries;
}

function offsetGroups(entries: OffsetEntry[]) {
  const byFactory = new Map<number,OffsetEntry[]>();
  for (const row of entries) {
    const group = byFactory.get(+row.factory);
    if (group) group.push(row);
    else byFactory.set(+row.factory, [row]);
  }
  return byFactory;
}

function balanced(rows: OffsetEntry[]) {
  return rows.reduce((sum,row) => sum + (row.kind === 'prepayment' ? 1n : -1n) * BigInt(row.units), 0n) === 0n;
}

// 只有单笔来源或单笔去向且两侧金额相符时，旧余额记录能唯一确定本组实际涉及的单据。
export async function tracedOffsetDocuments(manager: EntityManager, frontier: DocRef[], from: number): Promise<DocRef[]> {
  const connected: DocRef[] = [];
  for (const rows of offsetGroups(await offsetEntries(manager, frontier, from)).values()) {
    const prepaid = rows.filter(row => row.kind === 'prepayment').length;
    if ((prepaid === 1 || rows.length - prepaid === 1) && balanced(rows)) {
      for (const row of rows) connected.push({kind: row.kind, id: +row.id});
    }
  }
  return connected;
}

async function inspectOffsets(manager: EntityManager, docs: DocRef[], from: number) {
  const entries = await offsetEntries(manager, docs, from);
  const moving = new Set(docs.map(doc => doc.kind + ':' + doc.id));
  const blockers: string[] = [];
  for (const [factory,rows] of offsetGroups(entries)) {
    if (rows.some(row => !moving.has(row.kind + ':' + row.id))) {
      blockers.push('工厂 #' + factory + ' 的历史预付款按工厂余额冲抵，部分已冲抵的预付款或付款申请在本次清单之外，无法核实对应关系。');
    } else if (!balanced(rows)) {
      blockers.push('工厂 #' + factory + ' 的历史预付款已用金额与付款申请冲抵合计不符，请由财务核对。');
    }
  }
  return { entries, blockers };
}

export async function inspectTransferDependencies(manager: EntityManager, docs: DocRef[], from: number, to: number, keepOrderCompany = false) {
  const sources = await sampleSources(manager, docs, from, to);
  const paths = await invoiceFiles(manager, docs);
  const revisions = paths.length ? await manager.query(
    'SELECT relative_path,revision FROM company_file_transfer WHERE relative_path IN (?) ORDER BY relative_path', [paths]) : [];
  const {entries, blockers} = await inspectOffsets(manager, docs, from);
  // 银行退库流水属于原公司，整组更正不能将结算凭证与核销拆开。
  const settlements = idsOf(docs, 'settlement');
  const invoices = idsOf(docs, 'export_invoice');
  const orders = idsOf(docs, 'order_main');
  if (settlements.length || invoices.length) {
    const refund = await manager.query(
      `SELECT DISTINCT m.company_id FROM export_tax_refund_match m
         WHERE m.company_id IN (?,?) AND (EXISTS (
            SELECT 1 FROM export_invoice e WHERE e.id IN (?) AND e.invoice_no=m.contract_no)
         OR EXISTS (SELECT 1 FROM JSON_TABLE(COALESCE(JSON_EXTRACT(m.sync_detail,'$.entries'),m.sync_detail),
            '$[*]' COLUMNS(sid BIGINT PATH '$.settlement_id')) x WHERE x.sid IN (?)))`,
      [from,to,invoices.length ? invoices : [0],settlements.length ? settlements : [0]]);
    if (refund.length) blockers.push(keepOrderCompany
      ? '已有退税核销，请财务先在' + refund.map(r => Number(r.company_id) === to ? '达泰' : '滔远').join('、') +
        '「出口退税」核对并撤销原核销。更正后在达泰按各款开票货值重新分摊，勿重复登记。'
      : '本组单据已有退税核销，银行流水不能随单据更改公司。请先由财务核实核销归属。');
  }
  // 目标主体在普通关联图中属于边界，不能因此把已跨公司办理的订单或发票改回同一家公司。
  if (!keepOrderCompany && (orders.length || invoices.length || settlements.length)) {
    const orderIds = orders.length ? orders : [0];
    const cross = await manager.query(
      `SELECT e.id FROM export_invoice e JOIN export_invoice_item i ON i.invoice_id=e.id
         JOIN order_main o ON o.id=i.order_id
         WHERE (e.id IN (?) OR o.id IN (?)) AND e.deleted=0 AND o.deleted=0 AND e.company_id<>o.company_id
       UNION ALL SELECT id FROM settlement WHERE (id IN (?) OR order_id IN (?))
         AND deleted=0 AND settlement_scope='CROSS_COMPANY' LIMIT 1`,
      [invoices.length ? invoices : [0],orderIds,settlements.length ? settlements : [0],orderIds]);
    if (cross.length) blockers.push('本组单据已有跨公司出口发票或合并结算，不能整组修改公司主体。');
  }
  if (orders.length) {
    const domestic = await manager.query('SELECT id FROM domestic_invoice_order WHERE order_id IN (?) LIMIT 1', [orders]);
    if (domestic.length) blockers.push('本组订单已关联内销发票，请先核对内销归属。');
  }
  if (sources.some(s => s.target_sample != null && +s.target_sample !== +s.sample_id && !Number(s.target_deleted))) {
    blockers.push('目标公司已从同一份报价生成另一张样衣，请先核实两张样衣的来源。');
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([sources,paths,revisions,entries])).digest('hex');
  return { blockers, fingerprint };
}

export async function applyTransferDependencies(manager: EntityManager, docs: DocRef[], from: number, to: number) {
  const sources = await sampleSources(manager, docs, from, to);
  for (const row of sources) {
    if (row.target_sample != null && +row.target_sample !== +row.sample_id && !Number(row.target_deleted)) {
      throw new ConflictException('目标公司已从同一份报价生成另一张样衣，请重新预览。');
    }
    await manager.query(`INSERT INTO sample_quote_source (company_id,quote_id,sample_id,created_sample)
      VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE created_sample=IF(sample_id=VALUES(sample_id),
        GREATEST(created_sample,VALUES(created_sample)),VALUES(created_sample)),sample_id=VALUES(sample_id)`,
    [to,row.quote_id,row.sample_id,row.created_sample]);
    await manager.query('DELETE FROM sample_quote_source WHERE company_id=? AND quote_id=?', [from,row.quote_id]);
  }
  const quotes = idsOf(docs, 'quotation');
  if (quotes.length) {
    await manager.query(`INSERT IGNORE INTO quote_user_hidden (quote_id,company_id,user_id)
      SELECT quote_id,?,user_id FROM quote_user_hidden WHERE company_id=? AND quote_id IN (?)`, [to,from,quotes]);
    await manager.query('DELETE FROM quote_user_hidden WHERE company_id=? AND quote_id IN (?)', [from,quotes]);
  }
  for (const path of await invoiceFiles(manager, docs)) {
    await manager.query(`INSERT INTO company_file_transfer (relative_path,revision) VALUES (?,1)
      ON DUPLICATE KEY UPDATE revision=revision+1`, [path]);
  }
}
