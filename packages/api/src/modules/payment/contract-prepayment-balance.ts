import { companySql, currentCompanyId } from '../../common/company-scope';
import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';

// MySQL DECIMAL(15,4). Keep four decimal places even when many contracts are added together.
function units(value: string | number | null): bigint {
  const [whole, fraction = ''] = String(value ?? 0).replace(/^-/, '').split('.');
  const scaled = BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0'));
  return String(value).startsWith('-') ? -scaled : scaled;
}
const money = (value: bigint) => Number(value) / 10000;
const positive = (value: bigint) => value > 0n ? value : 0n;
const distinct = (values: number[]) => [...new Set(values.filter(Boolean))];
function addAmount(map: Map<number, bigint>, id: number, amount: bigint) {
  map.set(id, (map.get(id) ?? 0n) + amount);
}
function byId<T extends { id: number }>(rows: T[]) {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const id = +row.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

interface Source {
  ids: number[];
  complete: boolean;
  goods: boolean;
  basis?: Map<number, bigint>;
  total?: bigint;
}
type RawAmount = string | number;
interface RequestRow {
  id: number; pr_no: string; contract_id: number; reconcile_id: number; amount: RawAmount;
  cash: RawAmount; prepay_offset: RawAmount; line_id: number; line_rec: number;
  line_amount: RawAmount; line_status: string; line_type: string;
}
export interface Issue {
  type: 'prepayment' | 'payment'; source_id: number; source_no: string;
  amount: number; contract_ids: number[];
}

export async function readContractPrepaymentBalances(
  db: EntityManager,
  factoryId: number,
  contractIds: number[],
  excludePrepaymentId?: number,
) {
  if (!Number.isSafeInteger(factoryId) || factoryId < 1 || !contractIds.length || contractIds.length > 200
      || contractIds.some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw new BadRequestException('请选择工厂及 1 至 200 份合同');
  }
  const ids = distinct(contractIds);
  const contracts: {id: number; contract_no: string; currency: string; total_amount: RawAmount; deposit_ratio: RawAmount}[] = await db.query(
    'SELECT id,contract_no,currency,total_amount,deposit_ratio FROM contract WHERE factory_id=? AND deleted=0 AND id IN (?)' + companySql(),
    [factoryId, ids],
  );
  if (contracts.length !== ids.length) throw new BadRequestException('所选合同不存在、已删除或不属于该工厂');

  const selected = new Set(ids);
  const prepaid = new Map<number, bigint>();
  const paid = new Map<number, bigint>();
  const issues = new Map<string, { issue: Issue; amount: bigint }>();
  const reasons = new Map<number, string>();
  const shared: {ids: number[]; amount: bigint}[] = [];
  let groupKnown = true;
  let unlinkedCashCount = 0;

  function unresolved(type: Issue['type'], sourceId: number, no: string, amount: bigint, affected: number[], complete: boolean) {
    if (!affected.some(id => selected.has(id))) return;
    const key = type + '-' + sourceId;
    const previous = issues.get(key);
    const unresolvedTotal = (previous?.amount ?? 0n) + amount;
    issues.set(key, { amount: unresolvedTotal, issue: {
      type, source_id: sourceId, source_no: no, amount: money(unresolvedTotal),
      contract_ids: distinct([...(previous?.issue.contract_ids ?? []), ...affected]),
    } });
    for (const id of affected) reasons.set(id, type === 'prepayment' ? '历史预付款待核实分摊' : '货款实付待核实归属');
    if (complete && affected.every(id => selected.has(id))) shared.push({ids: affected, amount});
    else groupKnown = false;
  }

  const excludeSql = excludePrepaymentId ? ' AND p.id<>?' : '';
  const prepayParams = excludePrepaymentId ? [factoryId, excludePrepaymentId, ids, ids] : [factoryId, ids, ids];
  const prepays: {id: number; contract_id: number; amount: RawAmount; link_id: number; allocated_amount: RawAmount}[] = await db.query(
    `SELECT p.id,p.contract_id,p.amount,l.contract_id link_id,l.allocated_amount FROM prepayment p
       LEFT JOIN prepayment_contract l ON l.prepayment_id=p.id WHERE p.factory_id=?${companySql('p')}${excludeSql}
       AND (p.contract_id IN (?) OR EXISTS (SELECT 1 FROM prepayment_contract x
         WHERE x.prepayment_id=p.id AND x.contract_id IN (?)))`, prepayParams);
  for (const rows of byId(prepays).values()) {
    const p = rows[0];
    const linked = distinct([+p.contract_id, ...rows.map(r => +r.link_id)]);
    const amount = units(p.amount);
    if (linked.length === 1) addAmount(prepaid, linked[0], amount);
    else if (rows.length === linked.length && rows.every(r => r.link_id && r.allocated_amount != null && units(r.allocated_amount) >= 0n)
        && rows.reduce((sum, r) => sum + units(r.allocated_amount), 0n) === amount) {
      for (const r of rows) addAmount(prepaid, +r.link_id, units(r.allocated_amount));
    } else unresolved('prepayment', +p.id, '预付款 #' + p.id, amount, linked, true);
  }

  // A cash record and paid_total describe the same transfer. Legacy PAID requests can predate both.
  const requests: RequestRow[] = await db.query(
    `SELECT h.*,l.id line_id,l.reconcile_id line_rec,l.amount line_amount,l.line_status,l.line_type
       FROM (SELECT p.id,p.pr_no,p.contract_id,p.reconcile_id,p.amount,p.prepay_offset,
         COALESCE((SELECT SUM(t.amount) FROM payment_record t WHERE t.pr_id=p.id),NULLIF(p.paid_total,0),
           CASE WHEN p.approval_status='PAID' THEN COALESCE(p.actual_pay,p.amount-p.prepay_offset) ELSE 0 END) cash
         FROM payment_request p WHERE p.factory_id=?${companySql('p')} AND p.deleted=0 AND p.type='CONTRACT') h
       LEFT JOIN payment_request_line l ON l.pr_id=h.id AND l.deleted=0 AND l.line_status<>'REJECTED'
         AND (l.added_after_approval=0 OR l.line_status='APPROVED') WHERE h.cash>0`, [factoryId]);
  const recIds = distinct(requests.flatMap(p => [+p.line_rec, +p.reconcile_id]));
  const sources = await reconciliationSources(db, factoryId, recIds);
  const unknown: Source = {ids: [], complete: false, goods: true};
  const expense: Source = {ids: [], complete: true, goods: false};
  for (const rows of byId(requests).values()) {
    const p = rows[0];
    const cash = units(p.cash);
    const lines = rows.map(r => {
      const rid = +(r.line_id ? r.line_rec : r.reconcile_id);
      const directId = +p.contract_id;
      let source: Source;
      if (rid) source = sources.get(rid) ?? unknown;
      else if (r.line_type === 'EXPENSE') source = expense;
      else if (directId) source = {ids: [directId], complete: true, goods: true};
      else if (p.reconcile_id && rows.length === 1) source = sources.get(+p.reconcile_id) ?? unknown;
      else source = unknown;
      return {source, amount: units(r.line_id ? r.line_amount : p.amount), approved: r.line_status === 'APPROVED'};
    });
    const affected = distinct(lines.flatMap(l => l.source.ids));
    if (!affected.length) {
      if (lines.some(l => l.source.goods)) unlinkedCashCount++;
      continue;
    }

    const entirelyGoods = lines.every(l => l.source.complete && l.source.goods);
    if (affected.length === 1 && entirelyGoods) {
      addAmount(paid, affected[0], cash);
      continue;
    }
    const missing = lines.some(l => l.source.goods && !l.source.ids.length);
    if (missing) unlinkedCashCount++;
    const fullyPaidLines = units(p.prepay_offset) === 0n && cash === units(p.amount)
      && lines.every(l => l.approved) && lines.reduce((s, l) => s + l.amount, 0n) === cash;
    // Single-source requests (including pre-line headers) may pay a multi-contract reconciliation in full.
    const oneRec = lines.length === 1 || (p.line_rec && rows.every(r => +r.line_rec === +p.line_rec));
    if (!fullyPaidLines && !oneRec) {
      unresolved('payment', +p.id, p.pr_no, cash, affected, entirelyGoods);
      continue;
    }
    const portions = !fullyPaidLines && oneRec ? [{source: lines[0].source, amount: cash}] : lines;
    for (const {source, amount} of portions) {
      if (!source.goods || !amount) continue;
      if (source.complete && source.ids.length === 1) addAmount(paid, source.ids[0], amount);
      else if (source.basis && source.total === amount) {
        for (const [id, part] of source.basis) addAmount(paid, id, part);
      } else unresolved('payment', +p.id, p.pr_no, amount, source.ids, source.complete);
    }
  }

  // A paid legacy document can reference an owned contract while its own company is still disputed.
  // Never expose its amount in a company's ledger or present the missing amount as available to pay again.
  if (currentCompanyId()) {
    const disputed: { id: number }[] = await db.query(
      `WITH selected AS (SELECT id, company_id FROM contract WHERE id IN (?)),
        rec_links AS (
          SELECT r.id AS rid, c.id AS cid FROM selected c JOIN reconciliation r ON r.contract_id = c.id
          UNION
          SELECT l.reconcile_id, c.id FROM selected c JOIN reconciliation_shipment l ON l.contract_id = c.id
          UNION
          SELECT l.reconcile_id, c.id FROM selected c JOIN contract_shipment b ON b.contract_id = c.id
            JOIN reconciliation_shipment l ON l.shipment_id = b.id
        ), payment_links AS (
          SELECT p.id AS pid, c.id AS cid, 0 AS disputed_rec FROM selected c JOIN payment_request p ON p.contract_id = c.id
          UNION
          SELECT p.id, r.cid, NOT (h.company_id <=> c.company_id)
            FROM rec_links r JOIN selected c ON c.id=r.cid JOIN reconciliation h ON h.id=r.rid
            JOIN payment_request p ON p.reconcile_id = r.rid
          UNION
          SELECT l.pr_id, r.cid, NOT (h.company_id <=> c.company_id)
            FROM rec_links r JOIN selected c ON c.id=r.cid JOIN reconciliation h ON h.id=r.rid
            JOIN payment_request_line l ON l.reconcile_id = r.rid
            WHERE l.deleted=0 AND l.line_status <> 'REJECTED'
        )
        SELECT c.id FROM selected c JOIN prepayment p ON p.contract_id = c.id
          WHERE NOT (p.company_id <=> c.company_id)
        UNION SELECT c.id FROM selected c JOIN prepayment_contract l ON l.contract_id=c.id
          JOIN prepayment p ON p.id=l.prepayment_id WHERE NOT (p.company_id <=> c.company_id)
        UNION SELECT c.id FROM selected c JOIN payment_links l ON l.cid=c.id
          JOIN payment_request p ON p.id=l.pid WHERE p.deleted=0 AND (l.disputed_rec OR NOT (p.company_id <=> c.company_id))
          AND (p.approval_status='PAID' OR p.paid_total>0 OR EXISTS (SELECT 1 FROM payment_record t WHERE t.pr_id=p.id))`,
      [ids],
    );
    for (const row of disputed) reasons.set(+row.id, '关联的历史款项所属公司待核实');
    if (disputed.length) groupKnown = false;
  }

  const byContract = new Map(contracts.map(c => [+c.id, c]));
  const remaining = new Map<number, bigint>();
  const result = ids.map(id => {
    const c = byContract.get(id);
    const face = units(c.total_amount), advance = prepaid.get(id) ?? 0n, cash = paid.get(id) ?? 0n;
    const available = positive(face - advance - cash);
    remaining.set(id, available);
    if (c.currency !== 'CNY') {
      reasons.set(id, '合同币种不是人民币，须单独核对');
      groupKnown = false;
    }
    return {contract_id: id, contract_no: c.contract_no, currency: c.currency, contract_amount: money(face),
      deposit_ratio: Number(c.deposit_ratio) || 0,
      prepaid_amount: money(advance), cash_paid_amount: money(cash),
      remaining: reasons.has(id) ? null : money(available), reason: reasons.get(id) ?? null};
  });

  // Only pool amounts within connected sets of shared documents. A surplus in one set cannot cover an unrelated contract.
  const groups = new Map(ids.map(id => [id, id]));
  for (const entry of shared) {
    const connected = new Set(entry.ids.map(id => groups.get(id)));
    for (const [id, group] of groups) if (connected.has(group)) groups.set(id, groups.get(entry.ids[0]));
  }
  const groupAmounts = new Map<number, bigint>();
  for (const [id, amount] of remaining) addAmount(groupAmounts, groups.get(id), amount);
  for (const entry of shared) addAmount(groupAmounts, groups.get(entry.ids[0]), -entry.amount);
  const groupAmount = [...groupAmounts.values()].reduce((sum, amount) => sum + positive(amount), 0n);
  return {contracts: result, group_remaining: groupKnown ? money(groupAmount) : null,
    issues: [...issues.values()].map(entry => entry.issue), unlinked_cash_count: unlinkedCashCount};
}

async function reconciliationSources(db: EntityManager, factoryId: number, ids: number[]) {
  const sources = new Map<number, Source>();
  if (!ids.length) return sources;
  const rows: {id: number; type: string; currency: string; total_amount: RawAmount; contract_id: number;
    line_id: number; batch_contract: number; parent_id: number; raw_batch: number; amount: RawAmount}[] = await db.query(
    `SELECT r.id,r.type,r.currency,r.total_amount,h.id contract_id,l.id line_id,c.id batch_contract,l.amount,
       COALESCE(s.contract_id,l.contract_id) raw_batch,
       CASE WHEN c.type='SUPPLEMENT' THEN c.parent_id END parent_id
       FROM reconciliation r LEFT JOIN reconciliation_shipment l ON l.reconcile_id=r.id
       LEFT JOIN contract_shipment s ON s.id=l.shipment_id
       LEFT JOIN contract c ON c.id=COALESCE(s.contract_id,l.contract_id) AND c.factory_id=?${companySql('c')}
       LEFT JOIN contract h ON h.id=r.contract_id AND h.factory_id=?${companySql('h')}
       WHERE (r.factory_id=? OR r.factory_id IS NULL) AND r.id IN (?)${companySql('r')}`, [factoryId, factoryId, factoryId, ids]);
  for (const batch of byId(rows).values()) {
    const r = batch[0];
    const goods = r.type === 'CONTRACT';
    const shares = new Map<number, bigint>();
    let complete = r.currency === 'CNY';
    const hasOtherBatchContract = batch.some(line => line.raw_batch && +line.raw_batch !== +r.contract_id && +line.parent_id !== +r.contract_id);
    for (const line of batch) {
      // A supplement explicitly reconciled into its parent belongs to that parent's account.
      const fallbackHeader = !line.raw_batch && !hasOtherBatchContract ? +r.contract_id : 0;
      const id = (line.parent_id && +line.parent_id === +r.contract_id) ? +r.contract_id : (+line.batch_contract || fallbackHeader);
      if (!id) complete = false;
      if (id) addAmount(shares, id, units(line.amount));
    }
    const total = units(r.total_amount);
    const exact = complete && batch.every(l => l.line_id && units(l.amount) >= 0n)
      && [...shares.values()].reduce((sum, amount) => sum + amount, 0n) === total;
    sources.set(+r.id, {ids: goods ? [...shares.keys()] : [], complete, goods, basis: exact ? shares : undefined, total});
  }
  return sources;
}
