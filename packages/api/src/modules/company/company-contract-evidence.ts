import { EntityManager } from 'typeorm';
import { canRead, DocRef, DocumentKind, InternalUser } from './company-document';

export interface ContractEvidence {
  state: 'single' | 'mixed' | 'partial' | 'unknown' | 'none' | 'restricted';
  summary: string;
  contracts: { id: number; no: string; companyName: string | null; paths: string[]; files: { name: string; url: string }[] }[];
}

interface EvidenceRow {
  id: number | null;
  no: string | null;
  companyId: number | null;
  companyName: string | null;
  path: string;
  stampPaperUrl: string | null;
  restricted: number;
}

const restricted = (): ContractEvidence => ({
  state: 'restricted', summary: '当前账号无法核对完整的关联合同，请由有相应查看权限的员工核实。', contracts: [],
});

// 只读登记主体，路径来自单据之间的实际关联。同一合同可经不同订单或用料关联，只计一份。
type ContractFiles = ContractEvidence['contracts'][number]['files'];
type SignedCopies = (raw: string) => ContractFiles | Promise<ContractFiles>;

async function summarize(rows: EvidenceRow[], signedCopies?: SignedCopies): Promise<ContractEvidence> {
  const contracts = new Map<number, ContractEvidence['contracts'][number]>();
  const companies = new Set<number>();
  const missingPaths = new Set<string>();
  let incomplete = false;
  for (const row of rows) {
    if (!row.id || !row.no) {
      if (row.path) missingPaths.add(row.path);
      incomplete = true;
      continue;
    }
    if (row.companyId == null || !row.companyName) incomplete = true;
    else companies.add(Number(row.companyId));
    const id = Number(row.id);
    const entry = contracts.get(id) ?? {
      id, no: row.no, companyName: row.companyName, paths: [],
      files: row.stampPaperUrl && signedCopies ? await signedCopies(row.stampPaperUrl) : [],
    };
    if (!entry.paths.includes(row.path)) entry.paths.push(row.path);
    contracts.set(id, entry);
  }

  const entries = Array.from(contracts.values());
  const known = entries.filter(c => c.companyName != null);
  let state: ContractEvidence['state'], summary: string;
  if (!entries.length) {
    state = 'none'; summary = '未查到有效的关联合同。请结合本单资料和原始凭证核实主体。';
  } else if (companies.size > 1) {
    state = 'mixed'; summary = `关联合同分别登记在 ${companies.size} 家公司名下，请逐份核对原件。` +
      (incomplete ? '部分合同或业务来源仍缺少主体依据。' : '');
  } else if (!known.length) {
    state = 'unknown'; summary = `查到 ${entries.length} 份关联合同，均缺少可核实的登记主体。请核对合同原件。`;
  } else if (incomplete) {
    state = 'partial'; summary = `${known.length} 份合同登记在${known[0].companyName}名下，部分合同或业务来源仍缺少主体依据，请逐项核实。`;
  } else {
    state = 'single'; summary = `${entries.length} 份关联合同均登记在${known[0].companyName}名下，供核对本单归属时参考。`;
  }
  if (missingPaths.size) {
    const examples = Array.from(missingPaths).slice(0, 2).join('、');
    summary += `缺少合同依据的来源包括${examples}。`;
  }
  return { state, summary, contracts: entries };
}

// 保留未产生订单、未产生合同的分支。如果某报价下两张订单仅一张有合同，结果为“部分”。
const orderBranches: Partial<Record<DocumentKind, string>> = {
  order_main: `SELECT o.id orderId,CONCAT('订单 ',o.order_no) path
    FROM order_main o WHERE o.id=? AND o.deleted=0`,
  quotation: `SELECT o.id orderId,CONCAT_WS(' → ',CONCAT('报价 ',q.quote_no),CONCAT('订单 ',o.order_no)) path
    FROM quotation q LEFT JOIN order_main o ON o.quote_id=q.id AND o.deleted=0 WHERE q.id=? AND q.deleted=0`,
  sample_garment: `SELECT o.id orderId,CONCAT_WS(' → ',CONCAT('样衣 ',s.sample_no),CONCAT('报价 ',q.quote_no),CONCAT('订单 ',o.order_no)) path
    FROM sample_garment s LEFT JOIN quotation q ON q.sample_id=s.id AND q.deleted=0
    LEFT JOIN order_main o ON o.quote_id=q.id AND o.deleted=0 WHERE s.id=? AND s.deleted=0`,
  settlement: `SELECT o.id orderId,CONCAT('结算清单 → 订单 ',o.order_no) path
    FROM settlement s LEFT JOIN order_main o ON o.id=s.order_id AND o.deleted=0 WHERE s.id=? AND s.deleted=0`,
  export_invoice: `SELECT o.id orderId,CONCAT('发票明细 → 订单 ',o.order_no) path
    FROM export_invoice_item i LEFT JOIN order_main o ON o.id=i.order_id AND o.deleted=0 WHERE i.invoice_id=?`,
  customs_doc: `SELECT o.id orderId,CONCAT('清关单据 → 订单 ',o.order_no) path
    FROM customs_doc_order d LEFT JOIN order_main o ON o.id=d.order_id AND o.deleted=0 WHERE d.doc_id=?`,
};

function orderContractPaths(branches: string) {
  return `branches AS (${branches}),
    links AS (
      SELECT b.orderId,c.id contractId,'合同表头' source
      FROM branches b JOIN contract c ON c.order_id=b.orderId AND c.deleted=0
      UNION
      SELECT b.orderId,c.id,'合同用料'
      FROM branches b JOIN order_material om ON om.order_id=b.orderId
      JOIN contract_material cm ON cm.order_material_id=om.id JOIN contract c ON c.id=cm.contract_id AND c.deleted=0
    ),
    paths AS (SELECT l.contractId,CONCAT_WS(' → ',b.path,l.source) path
      FROM branches b LEFT JOIN links l ON l.orderId=b.orderId)`;
}

const paymentReconciliations = `SELECT reconcile_id id FROM payment_request WHERE id=? AND deleted=0 AND reconcile_id IS NOT NULL
  UNION SELECT reconcile_id FROM payment_request_line WHERE pr_id=? AND deleted=0 AND line_status<>'REJECTED' AND reconcile_id IS NOT NULL`;

// 历史对账可能同时保存表头合同、明细合同和原发货批次的合同，三处都取，避免只呈现其中一家公司。
function reconciliationPaths(isPayment: boolean) {
  const roots = isPayment ? paymentReconciliations : 'SELECT ? id';
  return `roots AS (${roots}),
    rec AS (SELECT r.id,r.contract_id,r.type,CONCAT('对账单 ',r.reconcile_no) path
      FROM roots LEFT JOIN reconciliation r ON r.id=roots.id AND r.deleted=0),
    rec_links AS (
      SELECT id,contract_id contractId,'表头合同' source FROM rec WHERE contract_id IS NOT NULL
      UNION ALL SELECT r.id,x.contract_id,'对账明细' FROM rec r JOIN reconciliation_shipment x ON x.reconcile_id=r.id WHERE x.contract_id IS NOT NULL
      UNION ALL SELECT r.id,s.contract_id,'发货批次' FROM rec r JOIN reconciliation_shipment x ON x.reconcile_id=r.id
        LEFT JOIN contract_shipment s ON s.id=x.shipment_id WHERE s.contract_id IS NOT NULL OR x.contract_id IS NULL
      UNION ALL SELECT r.id,NULL,'费用明细' FROM rec r WHERE r.type='NO_CONTRACT' AND EXISTS (SELECT 1 FROM reconciliation_expense_item x WHERE x.reconcile_id=r.id)
      UNION ALL SELECT r.id,NULL,'工时明细' FROM rec r WHERE EXISTS (SELECT 1 FROM reconciliation_labor_item x WHERE x.reconcile_id=r.id)
    ),
    paths AS (
      SELECT l.contractId,CONCAT_WS(' → ',r.path,l.source) path FROM rec r LEFT JOIN rec_links l ON l.id=r.id
      ${isPayment ? `UNION ALL SELECT contract_id,'付款申请 → 表头合同' FROM payment_request WHERE id=? AND deleted=0 AND contract_id IS NOT NULL
      UNION ALL SELECT NULL,'付款明细' FROM payment_request_line l JOIN payment_request p ON l.pr_id=p.id
        WHERE p.id=? AND p.deleted=0 AND l.deleted=0 AND l.line_status<>'REJECTED' AND l.reconcile_id IS NULL AND (l.line_type<>'CONTRACT' OR p.contract_id IS NULL)` : ''}
    )`;
}

const resolution = `SELECT DISTINCT c.id,c.contract_no no,cp.id companyId,cp.name companyName,p.path,c.stamp_paper_url stampPaperUrl,0 restricted
  FROM paths p LEFT JOIN contract c ON c.id=p.contractId AND c.deleted=0
  LEFT JOIN company_profile cp ON cp.id=c.company_id AND cp.deleted=0`;

export async function readContractEvidence(
  manager: EntityManager, actor: InternalUser, ref: DocRef, visibleCustomerIds: number[] | null, signedCopies?: SignedCopies,
): Promise<ContractEvidence> {
  if (!canRead(ref.kind, actor) || !canRead('contract', actor)) return restricted();
  const branches = orderBranches[ref.kind];
  let ctes: string, params: unknown[];
  let guard: { sql: string; params: unknown[] } | undefined;
  if (branches) {
    if (!canRead('order_main', actor) || (ref.kind === 'sample_garment' && !canRead('quotation', actor))) return restricted();
    if (visibleCustomerIds !== null && (ref.kind === 'quotation' || ref.kind === 'sample_garment')) {
      const column = ref.kind === 'quotation' ? 'id' : 'sample_id';
      const ids = visibleCustomerIds.length ? visibleCustomerIds : [0];
      guard = {
        sql: `SELECT 1 FROM quotation WHERE ${column}=? AND deleted=0
          AND (customer_id NOT IN (?) OR buyer_id NOT IN (?)) LIMIT 1`,
        params: [ref.id, ids, ids],
      };
    }
    ctes = orderContractPaths(branches);
    params = [ref.id];
  } else if (ref.kind === 'payment_request' || ref.kind === 'reconciliation') {
    const isPayment = ref.kind === 'payment_request';
    if (isPayment && !canRead('reconciliation', actor)) {
      guard = { sql: `SELECT 1 FROM (${paymentReconciliations}) linked LIMIT 1`, params: [ref.id, ref.id] };
    }
    ctes = reconciliationPaths(isPayment);
    params = isPayment ? [ref.id, ref.id, ref.id, ref.id] : [ref.id];
  } else if (ref.kind === 'contract') {
    ctes = `paths AS (SELECT parent_id contractId,'补料合同 → 原合同' path FROM contract WHERE id=? AND deleted=0 AND parent_id IS NOT NULL
      UNION ALL SELECT id,'原合同 → 补料合同' FROM contract WHERE parent_id=? AND deleted=0)`;
    params = [ref.id, ref.id];
  } else {
    ctes = `paths AS (SELECT contract_id contractId,'预付款 → 表头合同' path FROM prepayment WHERE id=? AND contract_id IS NOT NULL
      UNION ALL SELECT contract_id,'预付款 → 分摊合同' FROM prepayment_contract WHERE prepayment_id=?)`;
    params = [ref.id, ref.id];
  }
  // 在取证的同一个数据库快照中检查途经权限；存在隐藏来源时查询只返回一行标记。
  let query = `WITH ${ctes} ${resolution}`;
  if (guard) {
    query = `WITH ${ctes}, hidden_source AS (${guard.sql}) ${resolution}
      WHERE NOT EXISTS (SELECT 1 FROM hidden_source)
      UNION ALL SELECT NULL,NULL,NULL,NULL,NULL,NULL,1 FROM hidden_source`;
    params.push(...guard.params);
  }
  const rows: EvidenceRow[] = await manager.query(query + ' ORDER BY no,id,path', params);
  return rows.some(row => Number(row.restricted) === 1) ? restricted() : summarize(rows, signedCopies);
}
