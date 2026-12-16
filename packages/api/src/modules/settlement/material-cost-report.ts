import { companySql } from '../../common/company-scope';
import { EntityManager } from 'typeorm';

const round = (n: number) => +n.toFixed(4);
const id = (value: unknown) => String(value ?? '');
const same = (a: number, b: number) => Math.abs(a - b) < 0.00011;
function groupBy<T>(items: T[], key: (row: T) => unknown) {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const k = id(key(item));
    if (!result.has(k)) result.set(k, []);
    result.get(k)!.push(item);
  }
  return result;
}

type Source = '待分配' | '加工费' | '费用' | '扣款' | '实付待分配';
export interface MaterialCostReference {
  kind: Source;
  trial?: boolean;
  source_id?: string;
  missing_material_line_id?: string;
  tax_rate?: number;
  doc: string;
  description: string;
  currency: string;
  amount: number | null;
}
export interface MaterialCostRow {
  material_id?: string;
  category?: string;
  ordered_qty?: number;
  net_usage?: number;
  contract_price?: number;
  shipped_qty?: number;
  unit_price?: number;
  confirmed_net?: number | null;
  remaining_net?: number | null;
  order_no: string;
  source_order_qty?: number;
  name: string;
  part: string;
  color: string;
  supplier: string;
  contracts: string[];
  statements: string[];
  status: string;
  contract_amount: number;
  confirmed_amount: number;
  estimated_amount: number;
  paid_amount: number | null;
}
interface ContractLine {
  contract_id: string;
  contract_no: string;
  type: string;
  is_material_contract: number;
  currency: string;
  signed: number;
  contract_total: number;
  vat_rate?: number;
  owner_id: string;
  line_id: string;
  material_id: string;
  source_order: string;
  source_customer: string;
  owner_customer: string;
  has_line_style: number;
  matches_style: number;
  item_name: string;
  qty: number;
  price: number;
  amount: number;
  supplier?: string;
  color?: string;
}
interface Rec {
  id: string;
  reconcile_no: string;
  type: string;
  status: string;
  header_contract: string;
  style_no: string;
  currency: string;
  total_amount: number;
  tax_rate?: number;
}
interface Batch {
  id: string;
  rid: string;
  sid: string;
  cid: string;
  qty: number;
  amount: number;
}
interface Part {
  sid: string;
  line_id: string;
  qty: number;
  amount: number;
}
interface Adjustment {
  id: string;
  rid: string;
  expense_name: string;
  style_no: string;
  amount: number;
}

async function paymentAmounts(db: EntityManager, recIds: string[]) {
  const rows: {
    pr_id: string;
    pr_no: string;
    header_rec: string;
    cash: number;
    offset_amount: number;
    request_amount: number;
    line_id: string;
    rid: string;
    amount: number;
    status: string;
  }[] = await db.query(
    `SELECT p.id pr_id,p.pr_no,p.reconcile_id header_rec,p.paid_total cash,p.prepay_offset offset_amount,
       p.amount request_amount,l.id line_id,l.reconcile_id rid,l.amount,l.line_status status
     FROM payment_request p LEFT JOIN payment_request_line l ON l.pr_id=p.id AND l.deleted=0 AND l.line_status <> 'REJECTED'
     WHERE p.deleted=0${companySql('p')} AND p.paid_total>0 AND (p.reconcile_id IN (?) OR EXISTS
       (SELECT 1 FROM payment_request_line x WHERE x.pr_id=p.id AND x.deleted=0 AND x.reconcile_id IN (?)))`,
    [recIds, recIds],
  );
  const amounts = new Map<string, number>();
  const unresolved: { refs: string[]; doc: string; amount: number }[] = [];
  function add(rid: string, n: number) {
    amounts.set(rid, (amounts.get(rid) ?? 0) + n);
  }
  for (const request of groupBy(rows, (r) => r.pr_id).values()) {
    const p = request[0];
    const refs = [...new Set(request.map((r) => id(r.line_id ? r.rid : r.header_rec)))];
    if (refs.length === 1 && refs[0]) add(refs[0], +p.cash);
    else if (
      same(+p.offset_amount, 0) &&
      same(+p.cash, +p.request_amount) &&
      request.every((r) => r.status === 'APPROVED') &&
      same(
        request.reduce((n, r) => n + +r.amount, 0),
        +p.cash,
      )
    ) {
      for (const r of request) if (r.rid) add(id(r.rid), +r.amount);
    } else unresolved.push({ refs, doc: p.pr_no, amount: +p.cash });
  }
  return { amounts, unresolved };
}

/** 经营分析读视图。一份事务快照同时读取原始用料、已签合同、已确认对账及成衣实发。 */
export async function readMaterialCosts(db: EntityManager, orderId: number, orderOnly = false, wholeStyle = false) {
  const orders: { id: string; order_no: string; style_no: string; customer_id: string; qty_total: number; shipped: number; style_orders: number }[] = await db.query(
    `SELECT o.id,o.order_no,o.style_no,o.customer_id,o.qty_total,
        (SELECT COUNT(*) FROM order_main peer WHERE peer.deleted=0 AND peer.company_id <=> base.company_id AND peer.style_no=base.style_no AND peer.customer_id=base.customer_id${companySql('peer')}) style_orders,
        (SELECT COALESCE(SUM(s.qty),0) FROM order_shipment s WHERE s.order_id=o.id) shipped
     FROM order_main base JOIN order_main o ON o.deleted=0 AND o.company_id <=> base.company_id${companySql('o')} AND
       (o.id=base.id ${orderOnly && !wholeStyle ? '' : "OR (base.style_no<>'' AND o.style_no=base.style_no AND o.customer_id=base.customer_id)"})
     WHERE base.id=? AND base.deleted=0${companySql('base')} ORDER BY o.id`,
    [orderId],
  );
  if (!orders.length) return null;
  const orderIds = orders.map((o) => o.id),
    style = orders[0].style_no || '';
  const owns = new Set(orderIds.map(id));
  const original: { id: string; order_id: string; item_name: string; part: string; color: string; supplier: string; net_usage: number; ordered_qty: number; unit_price: number }[] =
    await db.query(
      'SELECT id,order_id,item_name,part,color,supplier,net_usage,COALESCE(final_purchase,total_purchase,qty) ordered_qty,unit_price FROM order_material WHERE order_id IN (?) ORDER BY order_id,sort_order,id',
      [orderIds],
    );
  const orderNos = new Map(orders.map((o) => [id(o.id), o.order_no]));
  const orderQty = new Map(orders.map(o => [id(o.id), o.qty_total == null ? null : Number(o.qty_total)]));
  const material = new Map<string, MaterialCostRow>(
    original.map((m) => [
      id(m.id),
      {
        order_no: orderNos.get(id(m.order_id)),
        ...(orderOnly ? { material_id: id(m.id), source_order_qty: orderQty.get(id(m.order_id)), category: '材料', net_usage: m.net_usage, ordered_qty: m.ordered_qty, unit_price: m.unit_price, shipped_qty: null, confirmed_net: 0, remaining_net: 0 } : {}),
        name: m.item_name,
        part: m.part,
        color: m.color,
        supplier: m.supplier,
        contracts: [],
        statements: [],
        status: '尚未签约',
        contract_amount: 0,
        confirmed_amount: 0,
        estimated_amount: 0,
        paid_amount: 0,
      },
    ]),
  );
  const lines: ContractLine[] = await db.query(
    `SELECT c.id contract_id,c.contract_no,CASE WHEN c.type='SUPPLEMENT' THEN COALESCE(parent.type,'MATERIAL') ELSE c.type END type,
       c.type='MATERIAL' is_material_contract,c.currency,c.vat_rate,c.total_amount contract_total,c.order_id owner_id,cm.color,f.name supplier,
       (c.stamped_at IS NOT NULL OR c.portal_status IN ('STAMPED','SHIPPING','RECONCILED','COMPLETED')) signed,
       cm.id line_id,cm.order_material_id material_id,src.id source_order,src.customer_id source_customer,head.customer_id owner_customer,
       COALESCE(TRIM(cm.style_no),'')<>'' has_line_style,TRIM(cm.style_no)=? matches_style,cm.item_name,cm.qty,cm.unit_price price,cm.amount
     FROM contract c LEFT JOIN factory f ON f.id=c.factory_id LEFT JOIN contract parent ON parent.id=c.parent_id${companySql('parent')}
       LEFT JOIN order_main head ON head.id=c.order_id AND head.deleted=0${companySql('head')}
       LEFT JOIN contract_material cm ON cm.contract_id=c.id
       LEFT JOIN order_material origin ON origin.id=cm.order_material_id
       LEFT JOIN order_main src ON src.id=origin.order_id AND src.deleted=0${companySql('src')}
     WHERE c.deleted=0${companySql('c')} AND c.status<>'CANCELLED' AND (c.order_id IN (?) OR EXISTS
       (SELECT 1 FROM contract_material x LEFT JOIN order_material om ON om.id=x.order_material_id
        LEFT JOIN order_main xo ON xo.id=om.order_id AND xo.deleted=0${companySql('xo')}
        WHERE x.contract_id=c.id AND (xo.id IN (?) OR (xo.id IS NULL AND ?<>'' AND TRIM(x.style_no)=?))))
     ORDER BY c.id,cm.sort_order,cm.id`,
    [style, orderIds, orderIds, style, style],
  );
  // 旧行仅用明确的行款号和合同已有的客户关系定位核对范围，不用料名或款号反推材料金额。
  const currentCustomer = id(orders[0].customer_id);
  const coversStyle = !!style && orders.length === Number(orders[0].style_orders);
  const unresolvedHere = new Set<ContractLine>();
  const contracts = new Map<string, ContractLine[]>();
  for (const [contractId, contractLines] of groupBy(lines, (r) => r.contract_id)) {
    const customers = new Set(contractLines.flatMap((l) => [l.owner_customer, l.source_customer]).filter(Boolean).map(id));
    const sameCustomer = !!currentCustomer && customers.size === 1 && customers.has(currentCustomer);
    for (const l of contractLines) {
      const ownsHeader = owns.has(id(l.owner_id));
      const styleMatch = !!Number(l.matches_style) && sameCustomer;
      const headerMatch = ownsHeader && (!Number(l.has_line_style) || styleMatch);
      // 有来源的明细只认来源订单。跨款合同可由明确的行款号及同一客户归入本款。
      const processHere = l.source_order ? owns.has(id(l.source_order)) :
        !l.material_id && (headerMatch || (styleMatch && coversStyle));
      if (orderOnly && l.type === 'PROCESS' && processHere) {
        l.material_id = 'process-' + (l.line_id || 'c' + l.contract_id);
        material.set(l.material_id, {
          material_id: l.material_id, category: '加工', order_no: orderNos.get(id(l.source_order || l.owner_id)) || '',
          name: l.item_name || '加工费', part: '', color: l.color, supplier: l.supplier,
          ordered_qty: l.qty, shipped_qty: null, unit_price: l.price,
          contracts: [], statements: [], status: '', contract_amount: 0, confirmed_amount: 0,
          estimated_amount: 0, paid_amount: 0, confirmed_net: 0, remaining_net: 0,
        });
        if (!l.line_id) l.amount = l.contract_total;
      } else if (!l.source_order && (headerMatch || styleMatch)) {
        unresolvedHere.add(l);
      }
    }
    if (contractLines.some((l) => material.has(id(l.material_id)) || unresolvedHere.has(l)))
      contracts.set(contractId, contractLines);
  }
  const contractIds = contracts.size ? [...contracts.keys()] : ['0'];
  const references: MaterialCostReference[] = [];
  let incomplete = false;
  const unknownRemainder = new Set<MaterialCostRow>();
  function flag(kind: Source, doc: string, description: string, currency: string, n: number, trial = false, taxRate?: number, sourceId?: string) {
    const reference: MaterialCostReference = { kind, doc, description, currency: currency || 'CNY', amount: n == null ? null : round(+n), ...(orderOnly ? { trial, tax_rate: taxRate, source_id: sourceId } : {}) };
    references.push(reference);
    if (kind === '待分配') incomplete = true;
    return reference;
  }
  const confirmedQty = new Map<string, number>();
  const lineRates = new Map<string, Set<number>>();
  const signedRows = new Set<MaterialCostRow>();
  for (const l of lines) {
    if (l.type === 'PROCESS' && !orderOnly) continue;
    const m = material.get(id(l.material_id));
    if (!m) {
      if (unresolvedHere.has(l) && +l.signed) {
        const ref = flag(
          '待分配',
          l.contract_no,
          l.line_id ? '合同行缺少来源用料 · ' + l.item_name + (+l.has_line_style ? '（行款号与合同客户相符）' : '（仅有表头订单）') : '合同缺少材料明细',
          l.currency,
          l.line_id ? l.amount : l.contract_total,
        );
        if (orderOnly && l.line_id && l.material_id == null && +l.is_material_contract && l.currency === 'CNY' &&
            +l.matches_style && l.owner_customer && id(l.owner_customer) === currentCustomer) {
          ref.missing_material_line_id = id(l.line_id);
        }
      }
      continue;
    }
    if (!m.contracts.includes(l.contract_no)) m.contracts.push(l.contract_no);
    if (!+l.signed) continue;
    signedRows.add(m);
    if (l.currency !== 'CNY') {
      unknownRemainder.add(m);
      flag('待分配', l.contract_no, '外币合同待确认人民币折算', l.currency, l.amount);
      continue;
    }
    m.contract_amount += +l.amount;
  }
  const recs: Rec[] = await db.query(
    `SELECT r.id,r.reconcile_no,r.type,r.status,r.contract_id header_contract,r.style_no,r.currency,r.total_amount,r.tax_rate
     FROM reconciliation r WHERE r.deleted=0${companySql('r')} AND r.status IN ('CONFIRMED','PAID') AND (
       r.type IN ('CONTRACT','NO_CONTRACT') AND (r.contract_id IN (?) OR EXISTS
       (SELECT 1 FROM reconciliation_shipment x LEFT JOIN contract_shipment s ON s.id=x.shipment_id
        WHERE x.reconcile_id=r.id AND COALESCE(s.contract_id,x.contract_id) IN (?)))) ORDER BY r.id`,
    [contractIds, contractIds],
  );
  const ids = recs.length ? recs.map((r) => r.id) : ['0'];
  const batches: Batch[] = await db.query(
    `SELECT r.id,r.reconcile_id rid,r.shipment_id sid,COALESCE(s.contract_id,r.contract_id) cid,r.qty,r.amount
     FROM reconciliation_shipment r LEFT JOIN contract_shipment s ON s.id=r.shipment_id
     WHERE r.reconcile_id IN (?) ORDER BY r.id`,
    [ids],
  );
  const parts: Part[] = batches.length
    ? await db.query(
        'SELECT shipment_id sid,material_id line_id,qty,amount FROM contract_shipment_item WHERE shipment_id IN (?)',
        [[...new Set(batches.map((b) => b.sid))]],
      )
    : [];
  const adjustments: Adjustment[] = await db.query(
    'SELECT id,reconcile_id rid,expense_name,style_no,amount FROM reconciliation_expense_item WHERE reconcile_id IN (?)',
    [ids],
  );
  const byRec = groupBy(batches, (b) => b.rid),
    byShipment = groupBy(parts, (p) => p.sid),
    byExpense = groupBy(adjustments, (e) => e.rid);
  const batchCount = groupBy(batches, (b) => b.sid);
  const { amounts: cash, unresolved } = await paymentAmounts(db, ids);
  const pendingPay = new Set(unresolved.flatMap((r) => r.refs));
  const eligibleRecs = new Set<string>();
  for (const r of recs) {
    const rs = byRec.get(id(r.id)) || [],
      extras = byExpense.get(id(r.id)) || [];
    if (r.type === 'NO_CONTRACT') {
      for (const e of extras)
        if (!e.style_no || e.style_no === style)
          flag('费用', r.reconcile_no, e.expense_name + '（按款费用线索）', r.currency, e.amount);
      if (!extras.length) flag('费用', r.reconcile_no, '无合同费用（按款列示）', r.currency, r.total_amount);
      continue;
    }
    const credited = new Map<MaterialCostRow, number>();
    let otherShare = false;
    for (const b of rs) {
      const cs = contracts.get(id(b.cid || r.header_contract));
      if (!cs) {
        otherShare = true;
        continue;
      }
      const c = cs[0];
      if (c.type === 'PROCESS' && !orderOnly) {
        flag('加工费', r.reconcile_no, '加工批次 · ' + c.contract_no, c.currency, b.amount);
        continue;
      }
      const detail = byShipment.get(id(b.sid)) || [];
      // 单一合同行可安全采用对账快照的成交价。多行须有完整的材料、数量及金额吻合的发货凭证。
      const itemIds = new Set(detail.map((p) => id(p.line_id)));
      const wholeBatch = detail.length && batchCount.get(id(b.sid))?.length === 1 &&
        same(detail.reduce((n, p) => n + +p.qty, 0), +b.qty);
      const single = cs.length === 1 && (cs[0].line_id || (orderOnly && c.type === 'PROCESS')) ? cs[0] :
        wholeBatch && itemIds.size === 1 ? cs.find((l) => l.line_id && itemIds.has(id(l.line_id))) : null;
      let matched: { line: ContractLine; qty: number; amount: number }[] = [];
      if (single && detail.every((p) => id(p.line_id) === id(single.line_id)))
        matched = [{ line: single, qty: +b.qty, amount: +b.amount }];
      else if (
        detail.length &&
        batchCount.get(id(b.sid))?.length === 1 &&
        same(
          detail.reduce((n, p) => n + +p.amount, 0),
          +b.amount,
        ) &&
        same(
          detail.reduce((n, p) => n + +p.qty, 0),
          +b.qty,
        )
      ) {
        for (const p of detail) {
          const line = cs.find((l) => l.line_id != null && id(l.line_id) === id(p.line_id));
          if (!line || p.amount == null) {
            matched = [];
            break;
          }
          matched.push({ line, qty: +p.qty, amount: +p.amount });
        }
      }
      if (!matched.length) {
        for (const line of cs) {
          const row = material.get(id(line.material_id));
          if (row) unknownRemainder.add(row);
        }
        flag('待分配', r.reconcile_no, '批次缺少可核对的逐材料数量或金额 · ' + c.contract_no, c.currency, b.amount);
        otherShare = true;
        continue;
      }
      for (const p of matched) {
        const m = material.get(id(p.line.material_id));
        if (!m || c.currency !== 'CNY' || r.currency !== 'CNY') {
          if (m) unknownRemainder.add(m);
          if (unresolvedHere.has(p.line) || m)
            flag('待分配', r.reconcile_no, '材料来源或人民币折算待核 · ' + c.contract_no, r.currency, p.amount);
          otherShare = true;
          continue;
        }
        const k = id(p.line.line_id || p.line.material_id);
        confirmedQty.set(k, (confirmedQty.get(k) || 0) + p.qty);
        m.confirmed_amount += p.amount;
        if (orderOnly) {
          const rate = r.tax_rate ?? p.line.vat_rate;
          if (rate == null) m.confirmed_net = null;
          else {
            if (m.confirmed_net != null) m.confirmed_net += p.amount / (1 + Number(rate) / 100);
            if (!lineRates.has(k)) lineRates.set(k, new Set());
            lineRates.get(k).add(+rate);
          }
        }
        credited.set(m, (credited.get(m) || 0) + p.amount);
        if (!m.statements.includes(r.reconcile_no)) m.statements.push(r.reconcile_no);
      }
    }
    if (!rs.length) {
      const possible = contracts.get(id(r.header_contract)) || [];
      for (const line of possible) {
        const row = material.get(id(line.material_id));
        if (row) unknownRemainder.add(row);
      }
      const c = possible[0];
      const goods = +r.total_amount - extras.reduce((s, e) => s + +e.amount, 0);
      flag(
        c?.type === 'PROCESS' ? '加工费' : '待分配',
        r.reconcile_no,
        '历史对账仅有单头，缺少发货明细',
        c?.currency || r.currency,
        goods,
      );
    }
    const batchContracts = rs.map(b => contracts.get(id(b.cid || r.header_contract)) || []);
    const allLinesBelong = rs.length > 0 && !otherShare && batchContracts.every(lines =>
      lines.length > 0 && lines.every(line => material.has(id(line.material_id))));
    const commonCustomer = batchContracts.length > 0 && batchContracts.every(lines => {
      const customers = lines.flatMap(line => [line.owner_customer, line.source_customer]).filter(Boolean);
      return customers.length > 0 && customers.every(customer => id(customer) === currentCustomer);
    });
    for (const e of extras) {
      if (e.style_no && e.style_no !== style) continue;
      const attributed = allLinesBelong || (orderOnly && coversStyle && commonCustomer && e.style_no === style);
      const pending = orderOnly && (!attributed || r.currency !== 'CNY');
      flag(pending ? '待分配' : +e.amount < 0 ? '扣款' : '费用', r.reconcile_no,
        e.expense_name + (pending ? '（归属或人民币折算待核）' : otherShare && !attributed ? '（跨款对账，归属待核）' : ''),
        r.currency, e.amount, attributed, r.tax_rate, e.id);
    }
    if (!credited.size) continue;
    eligibleRecs.add(id(r.id));
    const money = cash.get(id(r.id)) || 0;
    if (orderOnly && !cash.has(id(r.id))) for (const m of credited.keys()) m.paid_amount = null;
    const sourceTotal = [...credited.values()].reduce((n, v) => n + v, 0);
    const exact = !otherShare && !extras.length && same(sourceTotal, +r.total_amount);
    // 整张对账单按实付现金结清且无调整时，跨款批次也有确定的实付归属。
    const paidInFull = !extras.length && money > 0 && same(money, +r.total_amount) &&
      same(rs.reduce((n, b) => n + +b.amount, 0), money);
    if (paidInFull && !pendingPay.has(id(r.id))) {
      for (const [m, n] of credited) if (m.paid_amount !== null) m.paid_amount += n;
    } else if (
      !pendingPay.has(id(r.id)) &&
      exact &&
      ((money === 0 && r.status !== 'PAID') ||
        same(money, sourceTotal) ||
        (credited.size === 1 && money > 0 && money <= sourceTotal))
    ) {
      for (const [m, n] of credited)
        if (m.paid_amount !== null) m.paid_amount += credited.size === 1 ? money : money ? n : 0;
    } else if (money > 0 || r.status === 'PAID' || pendingPay.has(id(r.id))) {
      for (const m of credited.keys()) m.paid_amount = null;
      if (!pendingPay.has(id(r.id)))
        flag('实付待分配', r.reconcile_no, '需核对实际付款、冲抵及其逐料归属', r.currency, money || null);
    }
  }
  for (const p of unresolved)
    if (p.refs.some((r) => eligibleRecs.has(r)))
      flag('实付待分配', p.doc, '合并付款尚无逐对账单的实付划分', 'CNY', p.amount);
  const withOutstandingQuantity = new Set<MaterialCostRow>();
  for (const l of lines) {
    const m = material.get(id(l.material_id));
    if (m && +l.signed && (orderOnly || l.type !== 'PROCESS') && l.currency === 'CNY') {
      const used = confirmedQty.get(id(l.line_id || l.material_id)) ?? 0;
      if (orderOnly && l.qty == null && used > 0 && !same(m.contract_amount, m.confirmed_amount)) unknownRemainder.add(m);
      if (used < +l.qty) withOutstandingQuantity.add(m);
      const remaining = used === 0 ? +l.amount : Math.max(0, +l.qty - used) * +l.price;
      m.estimated_amount += remaining;
      if (orderOnly && remaining && m.remaining_net != null) {
        const rates = lineRates.get(id(l.line_id || l.material_id));
        const rate = l.vat_rate ?? (rates?.size === 1 ? [...rates][0] : null);
        m.remaining_net = rate == null ? null : m.remaining_net + remaining / (1 + Number(rate)/100);
      }
    }
  }
  if (orderOnly && contracts.size) {
    const shipments = await db.query(`SELECT s.contract_id, i.material_id line_id, SUM(IF(i.id IS NULL,s.qty,i.qty)) qty
      FROM contract_shipment s LEFT JOIN contract_shipment_item i ON i.shipment_id=s.id
      WHERE s.contract_id IN (?) AND (s.approval_status='APPROVED' OR s.reconcile_id IS NOT NULL)
      GROUP BY s.contract_id,i.material_id`, [contractIds]);
    const physical = new Map<string,number>(shipments.map((x: any) => [id(x.contract_id)+'/'+id(x.line_id), Number(x.qty)]));
    const prices = new Map<MaterialCostRow, Set<number>>();
    const foreign = new Set<MaterialCostRow>();
    const suppliers = new Map<MaterialCostRow, Set<string>>();
    for (const l of lines) {
      const m = material.get(id(l.material_id));
      if (!m) continue;
      const bucket = id(l.contract_id) + '/';
      const known = l.line_id ? physical.get(bucket + id(l.line_id)) : undefined;
      const unlabelled = contracts.get(id(l.contract_id))?.length === 1 ? physical.get(bucket) : undefined;
      const actual = known != null || unlabelled != null ? (known || 0) + (unlabelled || 0) : confirmedQty.get(id(l.line_id || l.material_id));
      if (actual != null) m.shipped_qty = Number(m.shipped_qty || 0) + Number(actual);
      if (+l.signed && l.currency !== 'CNY') foreign.add(m);
      if (+l.signed && l.supplier) {
        if (!suppliers.has(m)) suppliers.set(m, new Set());
        suppliers.get(m).add(l.supplier);
      }
      if (+l.signed && l.currency === 'CNY' && l.price != null) {
        if (!prices.has(m)) prices.set(m, new Set());
        prices.get(m).add(+l.price);
      }
    }
    for (const [m, p] of prices) m.contract_price = m.unit_price = p.size === 1 && !foreign.has(m) ? [...p][0] : null;
    for (const [m, names] of suppliers) if (names.size === 1) m.supplier = [...names][0];
  }
  const rows = [...material.values()];
  for (const m of rows) {
    m.contract_amount = round(m.contract_amount);
    m.confirmed_amount = round(m.confirmed_amount);
    m.estimated_amount = round(m.confirmed_amount + m.estimated_amount);
    if (m.paid_amount !== null) m.paid_amount = round(m.paid_amount);
    m.status = unknownRemainder.has(m)
      ? '归属待核'
      : m.statements.length
        ? withOutstandingQuantity.has(m)
          ? '部分对账'
          : '已对账'
        : signedRows.has(m)
          ? '已签待对账'
          : m.contracts.length
            ? '合同待签'
            : '尚未签约';
    if (unknownRemainder.has(m)) m.estimated_amount = null;
  }
  const shipped = orders.reduce((n, o) => n + +o.shipped, 0);
  const confirmed = round(rows.reduce((n, m) => n + m.confirmed_amount, 0));
  const estimated = incomplete ? null : round(rows.reduce((n, m) => n + m.estimated_amount, 0));
  return {
    style_no: style,
    order_count: orders.length,
    order_qty: orders.some(o => o.qty_total == null) ? null : orders.reduce((sum, o) => sum + Number(o.qty_total), 0),
    style_orders: Number(orders[0].style_orders),
    customer_id: orders[0].customer_id,
    shipped,
    rows,
    references,
    incomplete,
    confirmed,
    estimated,
    confirmed_per_piece: shipped ? round(confirmed / shipped) : null,
    estimated_per_piece: shipped && estimated !== null ? round(estimated / shipped) : null,
  };
}
