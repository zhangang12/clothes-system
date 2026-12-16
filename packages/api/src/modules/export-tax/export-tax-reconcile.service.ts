import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type {
  BankRefundStatementItem, ConfirmRefundMatchPayload, ReconcileDetailDeclaration, ReconcileDetailMatch,
  ReconcileDetailResponse, ReconcileInvoiceCheckStatus, ReconcileListResponse, ReconcileMatchStatus, ReconcileRow,
  ReconcileSuggestion, ReconcileSuggestionContract, ReconcileSummary, RefundFilingMatchMode,
  SettlementAllocationCandidate, SettlementCandidatesResponse, SettlementAllocationInput, TaxInvoiceLineItem,
} from '@i9/types';
import { currentCompanyId, withCompany } from '../../common/company-scope';
import { ChangeLogService } from '../../common/changelog/change-log.service';
import { SettlementService } from '../settlement/settlement.service';
import { checkRefundAccess, datexOrderPair, financePair } from '../settlement/settlement-access';
import { BankRefundStatement } from './bank-refund-statement.entity';
import { TaxRefundMatch } from './tax-refund-match.entity';
import {
  pairRefundFiling, parseRefundExportGrid, parseRefundPurchaseGrid, type PairedRefundFiling,
} from './tax-refund-filing-workbook';
import { randomUUID } from 'crypto';
import { cents, filingKey, filingSignature, readGroup, remainingFilingAmount, remarkKey } from './refund-filing-state';
import type { Cell } from './tax-workbook';

type TaxActor = Parameters<typeof datexOrderPair>[1];
const r2 = (n: number) => +Number(n).toFixed(2);
const qty = (n: number) => Number(n.toFixed(3));

function activeCompany() {
  const id = currentCompanyId();
  if (!id) throw new BadRequestException('请选择公司主体。');
  return id;
}
/** mysql2 对 JSON 列可能返回字符串，统一转对象。 */
function jsonValue<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === 'string') {
    try { return JSON.parse(value) as T; } catch { return fallback; }
  }
  return value as T;
}

// =============================================================================
// 三源聚合口径（§4.5(1)）
// =============================================================================

export interface DeclarationSource {
  declaration_no: string;
  contract_no: string;
  export_date: string | Date;
  source_values: Record<string, string> | string;
}
export interface InvoiceSource {
  id?: number | string;
  invoice_no: string;
  line_seq: number;
  contract_no: string | null;
  match_source?: string;
  seller_tax_no?: string | null;
  seller_name?: string;
  buyer_tax_no?: string | null;
  buyer_name?: string;
  issue_date?: string | Date;
  tax_category_code?: string | null;
  goods_name: string;
  goods_name_norm: string;
  unit?: string | null;
  quantity: number | string | null;
  unit_price?: number | string | null;
  amount: number | string;
  tax_rate?: number | string;
  tax_amount: number | string;
  total_amount: number | string;
  refundable_amount: number | string;
  invoice_status: string;
  is_positive: number | boolean;
  remark?: string | null;
  source_file?: string;
  imported_at?: string | Date;
}
export interface MatchSource {
  id: number;
  contract_no: string;
  bank_statement_id: number;
  matched_amount: number | string;
  invoice_tax_total: number | string;
  diff_amount: number | string;
  settlement_synced: number | boolean;
  sync_detail?: unknown;
  remark?: string | null;
  created_at?: string | Date;
}
function hasPendingFragments(match: MatchSource, history: MatchSource[]) {
  const group = readGroup(match);
  const siblings = history.filter(row => row.contract_no === match.contract_no && readGroup(row).key === group.key);
  return siblings.some(row => Number(row.id) !== Number(match.id) && !Number(row.settlement_synced))
    || siblings.reduce((n, row) => n + cents(row.matched_amount), 0) < group.target;
}

export interface BankSource {
  id: number;
  bank_serial_no: string;
  tx_date: string | Date;
  tx_time?: string | Date;
  credit_amount: number | string;
  allocated_amount: number | string;
  match_status: string;
}
export interface ReconcileSource {
  declarations: DeclarationSource[];
  invoices: InvoiceSource[];
  matches: MatchSource[];
  banks: BankSource[];
}

const day = (value: string | Date | null | undefined) => (value == null ? '' : String(value instanceof Date ? value.toISOString().slice(0, 10) : value).slice(0, 10));
const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** 归一化 bankStatementId / bankStatementIds：去重、整数校验并限制 1~10 笔。 */
export function normalizeBankStatementIds(input: { bankStatementId?: number; bankStatementIds?: number[] }): number[] {
  const raw = [
    ...(Array.isArray(input.bankStatementIds) ? input.bankStatementIds : []),
    ...(input.bankStatementId != null ? [input.bankStatementId] : []),
  ];
  const ids: number[] = [];
  for (const value of raw) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) throw new BadRequestException('银行退库流水ID无效。');
    if (!ids.includes(id)) ids.push(id);
  }
  if (!ids.length) throw new BadRequestException('请选择至少一笔银行退库流水。');
  if (ids.length > 10) throw new BadRequestException('单次最多合并选择 10 笔银行退库水单。');
  return ids;
}

/** 交易日期升序（同日期按 id），供 1:1 与子集和推荐按流水先后处理。 */
export function openBankList(banks: BankSource[]) {
  return banks
    .map(bank => ({
      id: Number(bank.id), bankSerialNo: bank.bank_serial_no, txDate: day(bank.tx_date),
      creditAmount: r2(num(bank.credit_amount)), allocatedAmount: r2(num(bank.allocated_amount)),
      remainingAmount: r2(num(bank.credit_amount) - num(bank.allocated_amount)),
    }))
    .filter(bank => bank.remainingAmount > 0.005)
    .sort((a, b) => (a.txDate === b.txDate ? a.id - b.id : a.txDate.localeCompare(b.txDate)));
}

export function buildReconcileRows(source: ReconcileSource): ReconcileRow[] {
  interface DeclAgg {
    count: number; declaredQty: number; declaredUsd: number; declaredRmb: number; exportDate: string | null;
    statuses: Set<string>; goods: Map<string, number>;
  }
  const declarations = new Map<string, DeclAgg>();
  for (const row of source.declarations) {
    const contractNo = String(row.contract_no ?? '').trim();
    if (!contractNo) continue;
    const values = jsonValue<Record<string, string>>(row.source_values, {});
    const agg = declarations.get(contractNo) ?? {
      count: 0, declaredQty: 0, declaredUsd: 0, declaredRmb: 0, exportDate: null, statuses: new Set<string>(), goods: new Map<string, number>(),
    };
    agg.count++;
    agg.declaredQty += num(values['成交数量']);
    agg.declaredUsd += num(values['美元离岸价']);
    agg.declaredRmb += num(values['人民币离岸价']);
    const exportDate = day(row.export_date);
    if (exportDate && (!agg.exportDate || exportDate < agg.exportDate)) agg.exportDate = exportDate;
    agg.statuses.add(String(values['数据类型'] ?? '').trim());
    const goodsName = String(values['海关商品名称'] ?? '').trim();
    if (goodsName) agg.goods.set(goodsName, (agg.goods.get(goodsName) ?? 0) + num(values['成交数量']));
    declarations.set(contractNo, agg);
  }
  interface InvAgg {
    lines: number; invoices: Set<string>; qty: number; totalAmount: number; refundable: number;
    sellers: Set<string>; goods: Map<string, number>; abnormal: number; minDate: string | null;
  }
  const invoices = new Map<string, InvAgg>();
  for (const row of source.invoices) {
    const contractNo = String(row.contract_no ?? '').trim();
    if (!contractNo) continue;
    const agg = invoices.get(contractNo) ?? {
      lines: 0, invoices: new Set<string>(), qty: 0, totalAmount: 0, refundable: 0,
      sellers: new Set<string>(), goods: new Map<string, number>(), abnormal: 0, minDate: null,
    };
    const positive = !!Number(row.is_positive);
    if (row.invoice_status === '正常' && positive) {
      agg.lines++;
      agg.invoices.add(row.invoice_no);
      agg.qty += num(row.quantity);
      agg.totalAmount += num(row.total_amount);
      agg.refundable += num(row.refundable_amount);
      if (row.seller_name) agg.sellers.add(row.seller_name);
      agg.goods.set(row.goods_name_norm, (agg.goods.get(row.goods_name_norm) ?? 0) + num(row.quantity));
    } else {
      agg.abnormal++;
    }
    invoices.set(contractNo, agg);
  }
  const matches = new Map<string, MatchSource[]>();
  for (const match of source.matches) {
    const contractNo = String(match.contract_no ?? '').trim();
    if (!contractNo) continue;
    const list = matches.get(contractNo) ?? [];
    list.push(match);
    matches.set(contractNo, list);
  }
  for (const list of matches.values()) list.sort((a, b) => Number(a.id) - Number(b.id));
  const bankById = new Map(source.banks.map(bank => [Number(bank.id), bank]));
  const contracts = new Set<string>([
    ...declarations.keys(), ...invoices.keys(), ...matches.keys(),
  ]);
  const rows: ReconcileRow[] = [];
  for (const contractNo of contracts) {
    const decl = declarations.get(contractNo);
    const inv = invoices.get(contractNo);
    const contractMatches = matches.get(contractNo) ?? [];
    const declaredQty = qty(decl?.declaredQty ?? 0);
    const invoicedQty = qty(inv?.qty ?? 0);
    const refundableTotal = r2(inv?.refundable ?? 0);
    const taxStatus: ReconcileRow['taxStatus'] = !decl
      ? '无报关单'
      : decl.statuses.size === 1
        ? (decl.statuses.has('已使用') ? '已使用' : decl.statuses.has('可使用') ? '可使用' : '部分已使用')
        : '部分已使用';
    const diffDetails: string[] = [];
    let invoiceCheckStatus: ReconcileInvoiceCheckStatus;
    if ((inv?.abnormal ?? 0) > 0) {
      invoiceCheckStatus = 'ABNORMAL_VOID';
    } else if (decl && !inv?.lines) {
      invoiceCheckStatus = 'MISSING_INVOICE';
    } else if (!decl && inv?.lines) {
      invoiceCheckStatus = 'MISSING_DECLARATION';
    } else if (!decl && !inv?.lines) {
      invoiceCheckStatus = 'MISSING_DECLARATION';
    } else {
      const declaredGoods = decl?.goods ?? new Map<string, number>();
      const invoicedGoods = inv?.goods ?? new Map<string, number>();
      if (Math.abs(declaredQty - invoicedQty) > 0.001) {
        diffDetails.push('合计件数：报关 ' + declaredQty + ' 件 vs 发票 ' + invoicedQty + ' 件');
      }
      for (const [goodsName, declared] of declaredGoods) {
        const invoiced = invoicedGoods.get(goodsName) ?? 0;
        if (Math.abs(declared - invoiced) > 0.001) {
          diffDetails.push(goodsName + '：报关 ' + qty(declared) + ' 件 vs 发票 ' + qty(invoiced) + ' 件');
        }
      }
      invoiceCheckStatus = diffDetails.length ? 'DIFF_WARN' : 'MATCHED';
    }
    const latestMatch = contractMatches.length ? contractMatches[contractMatches.length - 1] : null;
    const pendingSyncMatch = contractMatches.find(match => !Number(match.settlement_synced)) ?? null;
    const latestBank = latestMatch ? bankById.get(Number(latestMatch.bank_statement_id)) : undefined;
    const matchedAmount = r2(contractMatches.reduce((n, match) => n + num(match.matched_amount), 0));
    const groups = new Map<string, { target: number; amount: number }>();
    for (const match of contractMatches) {
      const { key, target } = readGroup(match);
      if (!key) continue;
      const group = groups.get(key) ?? { target: 0, amount: 0 };
      group.target = Math.max(group.target, target);
      group.amount += cents(match.matched_amount);
      groups.set(key, group);
    }
    const incomplete = [...groups.values()].some(group => group.target > group.amount);
    const settlementSynced = !incomplete && contractMatches.length > 0 && contractMatches.every(match => !!Number(match.settlement_synced));
    const reconcileStatus: ReconcileMatchStatus = contractMatches.length
      ? (incomplete ? 'INVOICED_WAIT_BANK' : settlementSynced ? 'CLOSED' : 'MATCHED_PENDING_SYNC')
      : refundableTotal > 0 ? 'INVOICED_WAIT_BANK' : 'WAIT_INVOICE';
    rows.push({
      contractNo,
      declarationCount: decl?.count ?? 0,
      declaredQty,
      declaredUsd: r2(decl?.declaredUsd ?? 0),
      declaredRmb: r2(decl?.declaredRmb ?? 0),
      exportDate: decl?.exportDate ?? null,
      taxStatus,
      invoiceLineCount: inv?.lines ?? 0,
      invoiceCount: inv?.invoices.size ?? 0,
      invoicedQty,
      invoicedTotalAmount: r2(inv?.totalAmount ?? 0),
      refundableTotal,
      sellerNames: [...(inv?.sellers ?? [])],
      abnormalInvoiceCount: inv?.abnormal ?? 0,
      invoiceCheckStatus,
      diffDetails,
      reconcileStatus,
      taxSyncReminder: !!decl && taxStatus !== '已使用' && contractMatches.length > 0,
      matchedAmount,
      matchedAt: latestMatch?.created_at ? new Date(latestMatch.created_at as any).toISOString() : null,
      bankSerialNo: latestBank?.bank_serial_no ?? null,
      settlementSynced,
      matchId: pendingSyncMatch ? Number(pendingSyncMatch.id) : (latestMatch ? Number(latestMatch.id) : null),
      suggestion: null,
    });
  }
  rows.sort((a, b) => {
    const left = a.exportDate ?? '';
    const right = b.exportDate ?? '';
    if (left !== right) return right.localeCompare(left);
    return a.contractNo.localeCompare(b.contractNo);
  });
  return rows;
}

// =============================================================================
// 1 对 1 精确匹配 + 1 对多子集和推荐（§4.5(2)）
// =============================================================================

export interface OpenContract {
  contractNo: string;
  refundableTotal: number;
  exportDate: string | null;
}

interface BankCandidate {
  id: number; bankSerialNo: string; txDate: string; remainingAmount: number;
}

/**
 * 剪枝回溯子集和：金额转「分」避免浮点误差，按金额降序 + 后缀和剪枝，
 * 最多收集前 3 组解、单次搜索节点上限 50,000，保证单笔流水 <5ms。
 */
export function findSubsetSum(
  candidates: OpenContract[], targetAmount: number, options: { tolerance?: number; maxSolutions?: number; maxK?: number; nodeCap?: number } = {},
): OpenContract[][] {
  const tolerance = Math.round((options.tolerance ?? 0.01) * 100);
  const maxSolutions = options.maxSolutions ?? 3;
  const maxK = options.maxK ?? 6;
  const nodeCap = options.nodeCap ?? 50000;
  const target = Math.round(targetAmount * 100);
  const items = candidates
    .map(contract => ({ contract, cents: Math.round(contract.refundableTotal * 100) }))
    .sort((a, b) => b.cents - a.cents || a.contract.contractNo.localeCompare(b.contract.contractNo));
  const suffix = new Array<number>(items.length + 1).fill(0);
  for (let i = items.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + items[i].cents;
  const solutions: OpenContract[][] = [];
  const picked: typeof items = [];
  let nodes = 0;
  const walk = (start: number, sum: number) => {
    if (solutions.length >= maxSolutions || nodes >= nodeCap) return;
    if (picked.length >= 2 && Math.abs(sum - target) <= tolerance) {
      solutions.push(picked.map(item => item.contract));
      return;
    }
    if (picked.length >= maxK) return;
    const need = target - sum;
    if (need < -tolerance) return;
    if (need > suffix[start] + tolerance) return;
    for (let i = start; i < items.length; i++) {
      nodes++;
      if (nodes > nodeCap || solutions.length >= maxSolutions) return;
      picked.push(items[i]);
      walk(i + 1, sum + items[i].cents);
      picked.pop();
      if (solutions.length >= maxSolutions) return;
    }
  };
  walk(0, 0);
  return solutions;
}

const contractRef = (contract: OpenContract): ReconcileSuggestionContract => ({
  contractNo: contract.contractNo, refundableTotal: r2(contract.refundableTotal), exportDate: contract.exportDate ?? null,
});

/**
 * 返回 合同号 → 推荐退库流水；第一轮优先 1 对 1 精确匹配（EXACT_SINGLE / AMBIGUOUS_SINGLE），
 * 第二轮对未命中的流水做 1 对多合并退库子集和推荐（MERGE_SUBSET）。
 */
export function recommendRefundMatches(banks: BankSource[], contracts: OpenContract[]): Map<string, ReconcileSuggestion> {
  const suggestions = new Map<string, ReconcileSuggestion>();
  const openBanks = openBankList(banks);
  const openContracts = contracts.filter(contract => contract.refundableTotal > 0.005 && !suggestions.has(contract.contractNo));
  const usedBanks = new Set<number>();
  const bind = (bank: BankCandidate, type: ReconcileSuggestion['type'], chosen: OpenContract[]) => {
    const suggestion: ReconcileSuggestion = {
      type, bankStatementId: bank.id, bankSerialNo: bank.bankSerialNo, txDate: bank.txDate,
      creditAmount: r2(bank.remainingAmount + 0), remainingAmount: r2(bank.remainingAmount),
      contracts: chosen.map(contractRef),
    };
    for (const contract of chosen) if (!suggestions.has(contract.contractNo)) suggestions.set(contract.contractNo, suggestion);
  };
  // 第一轮：1 对 1 精确匹配（金额差 ≤0.01，且到账日不早于出口日）
  for (const bank of openBanks) {
    const candidates = openContracts.filter(contract =>
      !suggestions.has(contract.contractNo) &&
      Math.abs(contract.refundableTotal - bank.remainingAmount) <= 0.01 &&
      (!contract.exportDate || bank.txDate >= contract.exportDate));
    if (candidates.length === 1) {
      bind(bank, 'EXACT_SINGLE', candidates);
      usedBanks.add(bank.id);
    } else if (candidates.length > 1) {
      bind(bank, 'AMBIGUOUS_SINGLE', candidates);
      usedBanks.add(bank.id);
    }
  }
  // 第二轮：1 对多合并退库子集和（排除第一轮已命中流水与已推荐合同；候选池上限 30 票）
  for (const bank of openBanks) {
    if (usedBanks.has(bank.id)) continue;
    const candidates = openContracts
      .filter(contract => !suggestions.has(contract.contractNo) && (!contract.exportDate || bank.txDate >= contract.exportDate))
      .sort((a, b) => {
        const left = a.exportDate ?? '';
        const right = b.exportDate ?? '';
        return left === right ? a.contractNo.localeCompare(b.contractNo) : left.localeCompare(right);
      });
    // 超过 30 票不做指数搜索 → 交给合并核销弹窗手工勾选（MANUAL，不自动挂推荐）
    if (candidates.length > 30 || candidates.length < 2) continue;
    const pool = candidates;
    const [solution] = findSubsetSum(pool, bank.remainingAmount);
    if (solution) {
      bind(bank, 'MERGE_SUBSET', solution);
      usedBanks.add(bank.id);
    }
  }
  return suggestions;
}

// =============================================================================
// 退税申报表配水单：多笔银行退库水单合并核销（全整数分计算）
// =============================================================================

export interface FilingBankCandidate {
  id: number;
  txDate: string;
  remaining: number;
  bankSerialNo?: string;
  creditAmount?: number;
  allocatedAmount?: number;
  matchStatus?: string;
  counterpartyName?: string | null;
  remark?: string | null;
  exactMatch?: boolean;
}

export interface FilingBankRecommendation {
  ids: number[];
  mode: RefundFilingMatchMode;
  hint: string;
}

const yuan = (cents: number) => '¥' + (cents / 100).toFixed(2);
const serializeBank = (bank: FilingBankCandidate) =>
  `${bank.txDate} 流水 ${bank.bankSerialNo ?? '#' + bank.id}`;

/**
 * 退税申报表配水单自动推荐（全整数分，避免浮点误差）：
 *  Tier 1 单笔精确匹配；
 *  Tier 2 同日 2~5 笔子集和精确匹配；
 *  Tier 3 最近 25 笔跨日 2~4 笔唯一最优子集和匹配。
 * 返回的 ids 按瀑布流顺序（tx_date ASC, id ASC）排列。
 */
export function recommendRefundFilingBanks(banks: FilingBankCandidate[], totalAmount: number): FilingBankRecommendation {
  const total = Math.round(Number(totalAmount) * 100);
  if (!Number.isFinite(total) || total <= 0) {
    return { ids: [], mode: 'NONE', hint: '申报退税总额无效，无法推荐水单。' };
  }
  const open = banks
    .map(bank => ({ ...bank, id: Number(bank.id), txDate: String(bank.txDate ?? '').slice(0, 10), cents: Math.round(Number(bank.remaining) * 100) }))
    .filter(bank => bank.id > 0 && bank.cents > 0)
    // 最近优先：交易日期倒序、同日期 id 倒序（Tier1 取最近同额、最近 25 笔窗口都依赖此顺序）
    .sort((a, b) => (a.txDate === b.txDate ? b.id - a.id : b.txDate.localeCompare(a.txDate)));
  const byWaterfall = (a: { txDate: string; id: number }, b: { txDate: string; id: number }) =>
    a.txDate === b.txDate ? a.id - b.id : a.txDate.localeCompare(b.txDate);

  // Tier 1：单笔精确匹配（多笔同额时取最近一笔，提示里注明）
  const singleHits = open.filter(bank => bank.cents === total);
  if (singleHits.length) {
    const bank = singleHits[0];
    return {
      ids: [bank.id], mode: 'SINGLE',
      hint: `单笔精确匹配：${serializeBank(bank)}，可核销 ${yuan(total)}` + (singleHits.length > 1 ? `（另有 ${singleHits.length - 1} 笔同额水单未选）` : ''),
    };
  }

  // Tier 2：同日 2~5 笔子集和精确匹配（优先笔数最少、日期最近；跨日 Tier 3 才限制最近 25 笔）
  const groups = new Map<string, typeof open>();
  for (const bank of open) {
    const list = groups.get(bank.txDate) ?? [];
    list.push(bank);
    groups.set(bank.txDate, list);
  }
  const dates = [...groups.keys()].sort((a, b) => b.localeCompare(a));
  for (let k = 2; k <= 5; k++) {
    for (const date of dates) {
      const dayBanks = [...(groups.get(date) ?? [])].sort((a, b) => a.id - b.id);
      const combo = findCombinationExact(dayBanks.filter(b => b.cents < total), k, total);
      if (combo) {
        const ordered = [...combo].sort(byWaterfall);
        return {
          ids: ordered.map(bank => bank.id), mode: 'MULTI_SAME_DAY',
          hint: `同日 ${date} ${k} 笔水单合并精确匹配：${ordered.map(serializeBank).join(' + ')} = ${yuan(total)}`,
        };
      }
    }
  }

  // Tier 3：最近 25 笔跨日 2~4 笔唯一最优子集和匹配（最优=笔数最少；同笔数多组解则不自动推荐）
  const recent = open.slice(0, 25);
  const pool = [...recent].sort(byWaterfall);
  for (let k = 2; k <= 4; k++) {
    const solutions: Array<Array<(typeof pool)[number]>> = [];
    collectCombinationsExact(pool, k, total, 2, solutions);
    const crossDay = solutions.filter(solution => new Set(solution.map(bank => bank.txDate)).size >= 2);
    if (crossDay.length === 1) {
      const ordered = [...crossDay[0]].sort(byWaterfall);
      return {
        ids: ordered.map(bank => bank.id), mode: 'MULTI_SUBSET',
        hint: `跨日 ${k} 笔水单唯一最优匹配：${ordered.map(serializeBank).join(' + ')} = ${yuan(total)}`,
      };
    }
    if (crossDay.length > 1) {
      return { ids: [], mode: 'NONE', hint: `存在 ${crossDay.length} 组 ${k} 笔水单组合均可凑足 ${yuan(total)}，需人工核对后选择。` };
    }
  }
  return { ids: [], mode: 'NONE', hint: '未找到精确匹配的单笔或组合水单，请手工选择。' };
}

function findCombinationExact<T extends { cents: number }>(pool: T[], k: number, target: number): T[] | null {
  if (pool.length < k) return null;
  // 保存每个金额最靠后的两笔，左侧最多枚举三笔。索引严格递增，同一水单只能使用一次。
  const pairs = new Map<number, [number, number]>();
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const sum = pool[i].cents + pool[j].cents;
      if (sum <= target) pairs.set(sum, [i, j]);
    }
  }
  const picked: T[] = [];
  function walk(start: number, rest: number): T[] | null {
    if (picked.length === k - 2) {
      const pair = pairs.get(rest);
      return pair && pair[0] >= start ? [...picked, pool[pair[0]], pool[pair[1]]] : null;
    }
    for (let i = start; i <= pool.length - (k - picked.length); i++) {
      if (pool[i].cents >= rest) continue;
      picked.push(pool[i]);
      const found = walk(i + 1, rest - pool[i].cents);
      if (found) return found;
      picked.pop();
    }
    return null;
  }
  return walk(0, target);
}

function collectCombinationsExact<T extends { cents: number }>(
  pool: T[], k: number, target: number, limit: number, out: T[][],
): void {
  if (out.length >= limit + 1) return;
  const picked: T[] = [];
  const walk = (start: number, sum: number) => {
    if (out.length > limit) return;
    if (picked.length === k) {
      if (sum === target) out.push([...picked]);
      return;
    }
    if (pool.length - start < k - picked.length) return;
    for (let i = start; i < pool.length; i++) {
      picked.push(pool[i]);
      walk(i + 1, sum + pool[i].cents);
      picked.pop();
      if (out.length > limit) return;
    }
  };
  walk(0, 0);
}

/** 按瀑布流（tx_date ASC, id ASC）把各票申报退税额顺次分摊到所选水单，返回整数分计划。 */
export interface BankWaterfallInput { id: number; txDate: string; remaining: number; }
export interface ContractWaterfallInput { contractNo: string; matchedAmount: number; }
export interface BankRefundFragment { contractNo: string; bankId: number; amountCents: number; }
export interface BankRefundPlan {
  fragments: BankRefundFragment[];
  bankUsedCents: Map<number, number>;
  unusedBankIds: number[];
}

export function planBankRefundFragments(
  banks: BankWaterfallInput[], items: ContractWaterfallInput[],
): BankRefundPlan {
  const orderedBanks = banks
    .map(bank => ({ ...bank, id: Number(bank.id), txDate: String(bank.txDate ?? '').slice(0, 10), remainingCents: Math.round(Number(bank.remaining) * 100) }))
    .sort((a, b) => (a.txDate === b.txDate ? a.id - b.id : a.txDate.localeCompare(b.txDate)));
  const leftByBank = new Map(orderedBanks.map(bank => [bank.id, bank.remainingCents]));
  const usedByBank = new Map<number, number>(orderedBanks.map(bank => [bank.id, 0]));
  const fragments: BankRefundFragment[] = [];
  for (const item of items) {
    let left = Math.round(Number(item.matchedAmount) * 100);
    for (const bank of orderedBanks) {
      if (left <= 0) break;
      const available = leftByBank.get(bank.id) ?? 0;
      if (available <= 0) continue;
      const take = Math.min(left, available);
      if (take <= 0) continue;
      fragments.push({ contractNo: item.contractNo, bankId: bank.id, amountCents: take });
      leftByBank.set(bank.id, available - take);
      usedByBank.set(bank.id, (usedByBank.get(bank.id) ?? 0) + take);
      left -= take;
    }
  }
  return {
    fragments,
    bankUsedCents: usedByBank,
    unusedBankIds: orderedBanks.filter(bank => (usedByBank.get(bank.id) ?? 0) === 0).map(bank => bank.id),
  };
}

export interface SplitAllocationInput {
  settlementId: number;
  amount: number;
  complete?: boolean;
}

/**
 * 把「合同级结算单回写分摊」拆到各水单分片：每个分片的分摊合计必须精确等于该分片金额，
 * 且同一结算单的退税记录只会在最后一个分片标记 complete，避免中途被置 RECEIVED 后无法继续入账。
 */
export function splitAllocationsByFragment(
  items: Array<{ contractNo: string; matchedAmount: number; settlementAllocations?: SplitAllocationInput[] }>,
  fragments: BankRefundFragment[],
): Map<number, SplitAllocationInput[]> {
  interface QueueItem {
    settlementId: number; remainingCents: number; complete: boolean; contractNo: string;
  }
  const queues = new Map<string, QueueItem[]>();
  for (const item of items) {
    const list: QueueItem[] = [];
    for (const allocation of item.settlementAllocations ?? []) {
      const cents = Math.round(Number(allocation.amount) * 100);
      if (cents > 0) list.push({ settlementId: Number(allocation.settlementId), remainingCents: cents, complete: allocation.complete !== false, contractNo: item.contractNo });
    }
    if (list.length) queues.set(item.contractNo, list);
  }
  interface Chunk { settlementId: number; cents: number; complete: boolean; }
  const chunksByFragment = new Map<number, Chunk[]>();
  for (let index = 0; index < fragments.length; index++) {
    const fragment = fragments[index];
    const queue = queues.get(fragment.contractNo);
    if (!queue?.length) continue;
    let need = fragment.amountCents;
    const chunks: Chunk[] = [];
    let cursor = 0;
    while (need > 0) {
      while (cursor < queue.length && queue[cursor].remainingCents <= 0) cursor++;
      if (cursor >= queue.length) {
        throw new BadRequestException('合同 ' + fragment.contractNo + ' 的结算单分摊合计小于核销金额，请核对分摊。');
      }
      const entry = queue[cursor];
      const take = Math.min(need, entry.remainingCents);
      chunks.push({ settlementId: entry.settlementId, cents: take, complete: false });
      entry.remainingCents -= take;
      need -= take;
    }
    chunksByFragment.set(index, chunks);
  }
  // 同一结算单：按分片执行顺序，只有最后一笔分片携带原始 complete 标记
  const lastChunk = new Map<number, { fragmentIndex: number; chunkIndex: number; complete: boolean }>();
  for (let index = 0; index < fragments.length; index++) {
    const chunks = chunksByFragment.get(index) ?? [];
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
      const chunk = chunks[chunkIndex];
      const queue = queues.get(fragments[index].contractNo) ?? [];
      const source = queue.find(entry => entry.settlementId === chunk.settlementId && entry.complete !== undefined);
      const complete = source ? source.complete : true;
      const previous = lastChunk.get(chunk.settlementId);
      if (previous) previous.complete = false;
      lastChunk.set(chunk.settlementId, { fragmentIndex: index, chunkIndex, complete });
    }
  }
  for (const [settlementId, last] of lastChunk) {
    const chunks = chunksByFragment.get(last.fragmentIndex) ?? [];
    if (chunks[last.chunkIndex]) chunks[last.chunkIndex].complete = last.complete;
  }
  const result = new Map<number, SplitAllocationInput[]>();
  for (const [index, chunks] of chunksByFragment) {
    if (!chunks.length) continue;
    result.set(index, chunks.map(chunk => ({
      settlementId: chunk.settlementId, amount: chunk.cents / 100, complete: chunk.complete,
    })));
  }
  return result;
}

/** 把发票应退税额按分片金额比例拆分（floor 分配、尾差归最后一片），Σ 与合同应退税额一致。 */
export function apportionInvoiceTax(invoiceTaxTotal: number, fragmentCents: number[]): number[] {
  const totalCents = Math.round(Number(invoiceTaxTotal) * 100);
  const sumCents = fragmentCents.reduce((n, c) => n + c, 0);
  if (!fragmentCents.length) return [];
  if (sumCents <= 0) return fragmentCents.map((_, index) => (index === fragmentCents.length - 1 ? totalCents : 0));
  let allocated = 0;
  return fragmentCents.map((cents, index) => {
    if (index === fragmentCents.length - 1) return totalCents - allocated;
    const share = Math.floor(totalCents * cents / sumCents);
    allocated += share;
    return share;
  });
}

/** 把推荐挂到对账行上，并把有精确/合并推荐的未核销行标为 READY_TO_MATCH。 */
export function annotateReconcileSuggestions(rows: ReconcileRow[], banks: BankSource[]): ReconcileRow[] {
  const open = rows
    .filter(row => !row.matchId && row.refundableTotal > 0)
    .map(row => ({ contractNo: row.contractNo, refundableTotal: row.refundableTotal, exportDate: row.exportDate }));
  if (!open.length) return rows;
  const suggestions = recommendRefundMatches(banks, open);
  return rows.map(row => {
    const suggestion = suggestions.get(row.contractNo) ?? null;
    if (suggestion && row.reconcileStatus === 'INVOICED_WAIT_BANK') {
      return { ...row, suggestion, reconcileStatus: 'READY_TO_MATCH' as ReconcileMatchStatus };
    }
    return suggestion ? { ...row, suggestion } : row;
  });
}

export function buildReconcileSummary(source: ReconcileSource, rows: ReconcileRow[]): ReconcileSummary {
  const openBanks = openBankList(source.banks);
  return {
    pendingRefundTotal: r2(rows.filter(row => row.matchedAmount <= 0.005 && row.refundableTotal > 0)
      .reduce((n, row) => n + row.refundableTotal, 0)),
    readyCount: rows.filter(row => !!row.suggestion && !row.matchId).length,
    unmatchedInvoiceLines: source.invoices.filter(row => ['UNMATCHED', 'MULTI'].includes(String(row.match_source ?? 'UNMATCHED'))).length,
    openBankCount: openBanks.length,
    openBankTotal: r2(openBanks.reduce((n, bank) => n + bank.remainingAmount, 0)),
  };
}

// =============================================================================
// 一票多单结算分摊（§4.5(3)）：按货值占比 + 尾差归最后一项
// =============================================================================

export interface CandidateInput {
  settlementId: number;
  settlementNo: string;
  orderId: number | null;
  orderNo: string | null;
  styleNo: string | null;
  orderAmount: number;
  refundStatus: string;
  taxRefund: number;
  actualRefund: number;
  profitReviewedAt: string | null;
  /** 同订单多张结算单时按张数均分后的分摊权重（缺省=orderAmount） */
  shareBase?: number;
}

export function allocateSettlementCandidates(items: CandidateInput[], amount: number): SettlementAllocationCandidate[] {
  if (!items.length) return [];
  const totalBase = items.reduce((n, item) => n + (item.shareBase ?? item.orderAmount), 0);
  let allocated = 0;
  return items.map((item, index) => {
    const base = item.shareBase ?? item.orderAmount;
    const raw = totalBase > 0 ? amount * base / totalBase : amount / items.length;
    const remaining=Math.max(0,r2(amount-allocated));
    const defaultAmount = index === items.length - 1 ? remaining : Math.min(remaining,r2(raw));
    allocated = r2(allocated + defaultAmount);
    return {
      settlementId: item.settlementId, settlementNo: item.settlementNo, orderId: item.orderId,
      orderNo: item.orderNo, styleNo: item.styleNo, orderAmount: r2(item.orderAmount),
      defaultAmount, refundStatus: item.refundStatus, taxRefund: r2(item.taxRefund),
      actualRefund: r2(item.actualRefund), profitReviewedAt: item.profitReviewedAt,
      writable: !['RECEIVED', 'NOT_APPLICABLE'].includes(item.refundStatus),
    };
  });
}

// =============================================================================
// 服务：三源对账查询 / 明细 / 结算候选 / 确认核销 / 补回写 / 安全撤销（§4.5）
// =============================================================================

const MATCH_STATUSES: ReconcileMatchStatus[] = ['CLOSED', 'MATCHED_PENDING_SYNC', 'READY_TO_MATCH', 'INVOICED_WAIT_BANK', 'WAIT_INVOICE'];
const CHECK_STATUSES: ReconcileInvoiceCheckStatus[] = ['MATCHED', 'DIFF_WARN', 'ABNORMAL_VOID', 'MISSING_INVOICE', 'MISSING_DECLARATION'];

function splitValues(raw: unknown): string[] {
  return String(raw ?? '').split(',').map(value => value.trim()).filter(Boolean);
}

@Injectable()
export class ExportTaxReconcileService {
  constructor(
    private readonly db: DataSource,
    private readonly settlements: SettlementService,
    private readonly changeLog: ChangeLogService,
  ) {}

  private async loadSource(manager?: EntityManager): Promise<ReconcileSource> {
    const db = manager ?? this.db;
    const companyId = activeCompany();
    // 原始 SQL 里 DATE/DATETIME 统一 DATE_FORMAT 成字符串，避免 mysql2 按连接时区转 Date 造成日期漂移
    const declarations: DeclarationSource[] = await db.query(
      `SELECT declaration_no,contract_no,DATE_FORMAT(export_date,'%Y-%m-%d') AS export_date,source_values
       FROM export_tax_declaration WHERE company_id=?`, [companyId]);
    const invoices: InvoiceSource[] = await db.query(
      `SELECT id,invoice_no,line_seq,contract_no,match_source,seller_tax_no,seller_name,buyer_tax_no,buyer_name,
        DATE_FORMAT(issue_date,'%Y-%m-%d') AS issue_date,tax_category_code,goods_name,goods_name_norm,unit,
        quantity,unit_price,amount,tax_rate,tax_amount,total_amount,refundable_amount,invoice_status,is_positive,
        remark,source_file,DATE_FORMAT(imported_at,'%Y-%m-%d %H:%i:%s') AS imported_at
       FROM export_tax_invoice_line WHERE company_id=?`, [companyId]);
    const matches: MatchSource[] = await db.query(
      `SELECT id,contract_no,bank_statement_id,matched_amount,invoice_tax_total,diff_amount,settlement_synced,
        sync_detail,remark,DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s') AS created_at
       FROM export_tax_refund_match WHERE company_id=? ORDER BY id`, [companyId]);
    const banks: BankSource[] = await db.query(
      `SELECT id,bank_serial_no,DATE_FORMAT(tx_date,'%Y-%m-%d') AS tx_date,
        DATE_FORMAT(tx_time,'%Y-%m-%d %H:%i:%s') AS tx_time,credit_amount,allocated_amount,match_status
       FROM bank_refund_statement WHERE company_id=? ORDER BY id`, [companyId]);
    return { declarations, invoices, matches, banks };
  }

  private async analyze() {
    const source = await this.loadSource();
    return { source, rows: annotateReconcileSuggestions(buildReconcileRows(source), source.banks) };
  }

  async list(query: {
    keyword?: string; status?: string; checkStatus?: string; hasSuggestion?: string; page?: number; size?: number;
  }): Promise<ReconcileListResponse> {
    const { source, rows } = await this.analyze();
    const keyword = String(query.keyword ?? '').trim();
    let filtered = rows;
    if (keyword) {
      const declarationHit = new Set(source.declarations
        .filter(row => String(row.declaration_no).includes(keyword))
        .map(row => String(row.contract_no)));
      filtered = filtered.filter(row => row.contractNo.includes(keyword) || declarationHit.has(row.contractNo));
    }
    const statuses = splitValues(query.status);
    for (const status of statuses) {
      if (!MATCH_STATUSES.includes(status as ReconcileMatchStatus)) throw new BadRequestException('status 取值无效：' + status);
    }
    if (statuses.length) filtered = filtered.filter(row => statuses.includes(row.reconcileStatus));
    const checks = splitValues(query.checkStatus);
    for (const check of checks) {
      if (!CHECK_STATUSES.includes(check as ReconcileInvoiceCheckStatus)) throw new BadRequestException('checkStatus 取值无效：' + check);
    }
    if (checks.length) filtered = filtered.filter(row => checks.includes(row.invoiceCheckStatus));
    if (['1', 'true', 'yes'].includes(String(query.hasSuggestion ?? '').toLowerCase())) {
      filtered = filtered.filter(row => !!row.suggestion);
    }
    const page = Math.max(1, Math.floor(Number(query.page) || 1));
    const size = Math.min(100, Math.max(1, Math.floor(Number(query.size) || 20)));
    return {
      items: filtered.slice((page - 1) * size, page * size),
      total: filtered.length,
      page,
      size,
      summary: buildReconcileSummary(source, rows),
    };
  }

  private invoiceItem(row: InvoiceSource): TaxInvoiceLineItem {
    return {
      id: Number(row.id ?? 0),
      invoiceNo: row.invoice_no, lineSeq: Number(row.line_seq),
      sellerTaxNo: row.seller_tax_no ?? null, sellerName: row.seller_name ?? '',
      buyerTaxNo: row.buyer_tax_no ?? null, buyerName: row.buyer_name ?? '',
      issueDate: day(row.issue_date), taxCategoryCode: row.tax_category_code ?? null,
      goodsName: row.goods_name, goodsNameNorm: row.goods_name_norm,
      unit: row.unit ?? null, quantity: row.quantity == null ? null : num(row.quantity),
      unitPrice: row.unit_price == null ? null : num(row.unit_price),
      amount: num(row.amount), taxRate: num(row.tax_rate),
      taxAmount: num(row.tax_amount), totalAmount: num(row.total_amount),
      refundableAmount: num(row.refundable_amount),
      invoiceStatus: row.invoice_status, isPositive: Number(row.is_positive),
      remark: row.remark ?? null, contractNo: row.contract_no ?? null, matchSource: (row.match_source ?? 'UNMATCHED') as any,
      sourceFile: row.source_file ?? '',
      importedAt: row.imported_at ? new Date(row.imported_at as any).toISOString() : undefined,
    } as TaxInvoiceLineItem;
  }

  private bankItem(bank: BankSource | undefined): BankRefundStatementItem {
    const txTime = bank?.tx_time == null ? '' : String(bank.tx_time instanceof Date ? bank.tx_time.toISOString().slice(0, 19).replace('T', ' ') : bank.tx_time).slice(0, 19);
    return {
      id: bank ? Number(bank.id) : 0,
      bankSerialNo: bank?.bank_serial_no ?? '',
      txTime, txDate: bank ? day(bank.tx_date) : '',
      summary: null, creditAmount: bank ? r2(num(bank.credit_amount)) : 0,
      counterpartyName: null, counterpartyAccount: null, counterpartyBank: null, remark: null,
      allocatedAmount: bank ? r2(num(bank.allocated_amount)) : 0,
      matchStatus: (bank?.match_status ?? 'UNMATCHED') as BankRefundStatementItem['matchStatus'],
      sourceFile: '',
    } as BankRefundStatementItem;
  }

  async detail(contractNoRaw: string, actor?: TaxActor): Promise<ReconcileDetailResponse> {
    const contractNo = String(contractNoRaw ?? '').trim();
    if (!contractNo || contractNo.length > 100) throw new BadRequestException('请提供出口合同号。');
    const { source, rows } = await this.analyze();
    const declarations: ReconcileDetailDeclaration[] = source.declarations
      .filter(row => String(row.contract_no) === contractNo)
      .map(row => {
        const values = jsonValue<Record<string, string>>(row.source_values, {});
        return {
          declarationNo: row.declaration_no, contractNo: row.contract_no, exportDate: day(row.export_date),
          goodsName: String(values['海关商品名称'] ?? ''), quantity: num(values['成交数量']),
          usdAmount: num(values['美元离岸价']), rmbAmount: num(values['人民币离岸价']),
          taxState: String(values['数据类型'] ?? ''), sourceValues: values,
        };
      });
    const invoices = source.invoices.filter(row => String(row.contract_no) === contractNo).map(row => this.invoiceItem(row));
    const matches: ReconcileDetailMatch[] = source.matches
      .filter(row => String(row.contract_no) === contractNo)
      .map(row => {
        const bank = source.banks.find(item => Number(item.id) === Number(row.bank_statement_id));
        return {
          matchId: Number(row.id), bank: this.bankItem(bank),
          matchedAmount: r2(num(row.matched_amount)),
          invoiceTaxTotal: r2(num(row.invoice_tax_total)),
          diffAmount: r2(num(row.diff_amount)),
          settlementSynced: !!Number(row.settlement_synced),
          pendingFragments: hasPendingFragments(row, source.matches),
          syncDetail: readGroup(row).entries.map(entry => ({
            settlementId: Number(entry.settlement_id ?? entry.settlementId),
            settlementNo: entry.settlement_no ?? entry.settlementNo,
            amount: num(entry.amount), orderId: entry.order_id ?? entry.orderId,
            requestKey: entry.request_key ?? entry.requestKey,
          })),
          remark: row.remark ?? null,
          createdAt: row.created_at ? new Date(row.created_at as any).toISOString() : undefined,
        };
      });
    if (!declarations.length && !invoices.length && !matches.length) {
      throw new NotFoundException('未找到出口合同号 ' + contractNo + ' 的三源数据。');
    }
    const reconcileRow = rows.find(row => row.contractNo === contractNo);
    const amount = reconcileRow ? (reconcileRow.matchedAmount > 0 ? reconcileRow.matchedAmount : reconcileRow.refundableTotal) : 0;
    const candidates = amount > 0 ? await this.settlementCandidates(contractNo, amount, actor) : null;
    return {
      contractNo,
      declarations,
      invoices,
      matches,
      invoiceCheckStatus: reconcileRow?.invoiceCheckStatus
        ?? (declarations.length && invoices.length ? 'MATCHED' : declarations.length ? 'MISSING_INVOICE' : 'MISSING_DECLARATION'),
      diffDetails: reconcileRow?.diffDetails ?? [],
      settlementCandidates: candidates?.items ?? [],
      totals: {
        declaredQty: reconcileRow?.declaredQty ?? 0,
        declaredUsd: reconcileRow?.declaredUsd ?? 0,
        declaredRmb: reconcileRow?.declaredRmb ?? 0,
        invoicedQty: reconcileRow?.invoicedQty ?? 0,
        invoicedTotalAmount: reconcileRow?.invoicedTotalAmount ?? 0,
        refundableTotal: reconcileRow?.refundableTotal ?? 0,
        matchedAmount: reconcileRow?.matchedAmount ?? 0,
        diffAmount: r2((reconcileRow?.matchedAmount ?? 0) - (reconcileRow?.refundableTotal ?? 0)),
      },
      suggestion: reconcileRow?.suggestion ?? null,
    };
  }

  /** 某合同号下可回写结算单 + 按货值占比的默认分摊（尾差归最后一项，Σ = amount）。 */
  async settlementCandidates(contractNoRaw: string, amountRaw: number, actor?: TaxActor): Promise<SettlementCandidatesResponse> {
    const contractNo = String(contractNoRaw ?? '').trim();
    const amount = r2(Number(amountRaw));
    if (!contractNo || contractNo.length > 100) throw new BadRequestException('请提供出口合同号。');
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('本次核销金额应大于 0。');
    if (amount > 99999999999.99) throw new BadRequestException('本次核销金额超出允许范围。');
    const companyId = activeCompany();
    const empty: SettlementCandidatesResponse = { contractNo, amount, totalOrderAmount: 0, hasSettlement: false, items: [] };
    const [invoice] = await this.db.query(
      'SELECT id FROM export_invoice WHERE invoice_no=? AND deleted=0 AND company_id <=> ?', [contractNo, companyId]);
    if (!invoice) return empty;
    const orderRows: Array<{ order_id: number | string; order_amount: number | string }> = await this.db.query(
      `SELECT order_id,SUM(amount) AS order_amount FROM export_invoice_item
       WHERE invoice_id=? GROUP BY order_id ORDER BY MIN(id)`, [invoice.id]);
    // 未关联的款不能把份额全部压到已关联款，先保留核销，不自动回写。
    if(orderRows.some(r=>!+r.order_id))return empty;
    const orderIds = orderRows.map(row => Number(row.order_id));
    if (!orderIds.length) return empty;
    const totalOrderAmount = r2(orderRows.reduce((n, row) => n + num(row.order_amount), 0));
    const settlements: Array<Record<string, any>> = await this.db.query(
      `SELECT id,settlement_no,order_id,refund_status,tax_refund,settlement_scope,cost_company_id,
        DATE_FORMAT(profit_reviewed_at,'%Y-%m-%d %H:%i:%s') AS profit_reviewed_at
       FROM settlement WHERE company_id <=> ? AND deleted=0 AND order_id IN (?) ORDER BY id`, [companyId, orderIds]);
    if (!settlements.length) return { ...empty, totalOrderAmount };
    const orders: Array<{ id: number | string; order_no: string; style_no: string | null }> = await this.db.query(
      'SELECT id,order_no,style_no FROM order_main WHERE id IN (?) AND deleted=0 AND company_id <=> ?', [orderIds,companyId]);
    const orderById = new Map(orders.map(order => [Number(order.id), order]));
    const foreign = orderIds.filter(id => !orderById.has(id));
    if (foreign.length) {
      // 一票多款只在整票归属可核实时分摊，不将无法读取的滔远订单份额转入其他款。
      const pair = actor && await datexOrderPair(this.db, actor);
      if (!pair || pair.exportId !== companyId || settlements.some(s => foreign.includes(+s.order_id)
        && (s.settlement_scope !== 'CROSS_COMPANY' || +s.cost_company_id !== pair.costId))) {
        return { ...empty, totalOrderAmount };
      }
      const linked = await this.db.query(`SELECT o.id,o.order_no,o.style_no FROM order_main o
        WHERE o.id IN (?) AND o.company_id=? AND o.deleted=0 AND EXISTS(
          SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
          WHERE e.id=? AND e.company_id=? AND e.deleted=0 AND i.order_id=o.id)`,
      [foreign, pair.costId, invoice.id, companyId]);
      for (const order of linked) orderById.set(+order.id, order);
    }
    const amountByOrder = new Map(orderRows.map(row => [Number(row.order_id), num(row.order_amount)]));
    const countByOrder = new Map<number, number>();
    for (const row of settlements) {
      const orderId = Number(row.order_id);
      countByOrder.set(orderId, (countByOrder.get(orderId) ?? 0) + 1);
    }
    if (orderIds.some(id=>!countByOrder.has(id)||!orderById.has(id)))
      return {...empty,totalOrderAmount};
    settlements.sort((a,b)=>orderIds.indexOf(+a.order_id)-orderIds.indexOf(+b.order_id));
    const inputs: CandidateInput[] = settlements.map(row => {
      const orderId = Number(row.order_id);
      const orderAmount = amountByOrder.get(orderId) ?? 0;
      const refundStatus = String(row.refund_status ?? 'ESTIMATED');
      const taxRefund = num(row.tax_refund);
      return {
        settlementId: Number(row.id), settlementNo: row.settlement_no, orderId,
        orderNo: orderById.get(orderId)?.order_no ?? null,
        styleNo: orderById.get(orderId)?.style_no ?? null,
        orderAmount, refundStatus, taxRefund,
        actualRefund: ['PARTIAL', 'RECEIVED'].includes(refundStatus) ? taxRefund : 0,
        profitReviewedAt: row.profit_reviewed_at ? new Date(row.profit_reviewed_at).toISOString() : null,
        shareBase: orderAmount / (countByOrder.get(orderId) ?? 1),
      };
    });
    return { contractNo, amount, totalOrderAmount, hasSettlement: true, items: allocateSettlementCandidates(inputs, amount) };
  }

  /** 合同号 → 该出口合同对应出口发票上的订单集合（防把无关结算单回写进来）。 */
  private async contractOrders(manager: EntityManager, contracts: string[]): Promise<Map<string, Set<number>>> {
    const companyId = activeCompany();
    const rows: Array<{ contract_no: string; order_id: number | string }> = contracts.length ? await manager.query(
      `SELECT e.invoice_no AS contract_no, i.order_id FROM export_invoice e
       JOIN export_invoice_item i ON i.invoice_id=e.id
       WHERE e.company_id <=> ? AND e.deleted=0 AND e.invoice_no IN (?) AND i.order_id IS NOT NULL`,
      [companyId, contracts]) : [];
    const map = new Map<string, Set<number>>();
    for (const row of rows) {
      const key = String(row.contract_no);
      const set = map.get(key) ?? new Set<number>();
      set.add(Number(row.order_id));
      map.set(key, set);
    }
    return map;
  }

  private async matchedInvoiceTax(manager: EntityManager, contractNo: string): Promise<number> {
    const [row] = await manager.query(
      `SELECT COALESCE(SUM(refundable_amount),0) AS total FROM export_tax_invoice_line
       WHERE company_id=? AND contract_no=? AND invoice_status='正常' AND is_positive=1`,
      [activeCompany(), contractNo]);
    return r2(num(row?.total));
  }

  /**
   * 事务内写入结算单回写：校验分摊合计/结算单归属/订单属于本出口合同，
   * 再逐张复用 SettlementService.recordRefundEntryInTx（request_key 唯一、bank_ref 带 [合同号] 防 409）。
   */
  private async recordAllocations(
    manager: EntityManager,
    matchId: number,
    contractNo: string,
    matchedAmount: number,
    allocations: SettlementAllocationInput[],
    bank: { bank_serial_no: string; tx_date: string | Date },
    allowedOrders: Set<number> | undefined,
    userId: number,
  ) {
    const total = r2(allocations.reduce((n, item) => n + num(item.amount), 0));
    if (cents(total) !== cents(matchedAmount)) {
      throw new BadRequestException('结算单分摊合计 ¥' + total.toFixed(2) + ' 与本票核销额 ¥' + r2(matchedAmount).toFixed(2) + ' 不一致。');
    }
    const ids = allocations.map(item => Number(item.settlementId));
    if (new Set(ids).size !== ids.length) throw new BadRequestException('结算单分摊行重复。');
    for (const item of allocations) if (!(num(item.amount) > 0)) throw new BadRequestException('结算单分摊金额应大于 0。');
    const companyId = activeCompany();
    // 防误写无关结算单：必须能由「出口合同号 → 出口发票订单」推导出允许的订单集合
    if (!allowedOrders || !allowedOrders.size) {
      throw new BadRequestException('未找到出口合同号 ' + contractNo + ' 对应的出口发票订单，无法回写结算单，请先核对出口发票。');
    }
    const rows: Array<Record<string, any>> = await manager.query(
      `SELECT id,settlement_no,order_id,refund_status,settlement_scope,cost_company_id,
         EXISTS(SELECT 1 FROM order_main o WHERE o.id=settlement.order_id AND o.deleted=0
                  AND o.company_id=settlement.company_id) AS local_order
       FROM settlement WHERE id IN (?) AND company_id <=> ? AND deleted=0 FOR UPDATE`, [ids, companyId]);
    if (rows.length !== ids.length) throw new BadRequestException('部分结算单不存在或不属于当前公司主体。');
    for (const row of rows) {
      if (!allowedOrders.has(Number(row.order_id))) {
        throw new BadRequestException('结算单 ' + row.settlement_no + ' 关联订单不属于出口合同号 ' + contractNo + ' 的出口发票，不能回写。');
      }
    }
    const foreign = rows.filter(row => Number(row.local_order) === 0);
    if (foreign.length) {
      const [exportId, costId] = financePair(await manager.query('SELECT id,name FROM company_profile WHERE deleted=0'));
      if (exportId !== companyId || foreign.some(s => s.settlement_scope !== 'CROSS_COMPANY' || +s.cost_company_id !== costId)) {
        throw new BadRequestException('请核对出口发票、原订单和跨公司结算单的主体。');
      }
      // 真正写入前仍由 recordRefundEntryInTx 校验双主体授权。仅允许本票明确关联的滔远原订单。
      const linked = await manager.query(`SELECT o.id FROM order_main o
        WHERE o.company_id=? AND o.deleted=0 AND o.id IN (?) AND EXISTS(
          SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
          WHERE i.order_id=o.id AND e.company_id=? AND e.deleted=0 AND e.invoice_no=?) FOR SHARE`,
      [costId, foreign.map(row => +row.order_id), companyId, contractNo]);
      if (foreign.some(row => !linked.some(order => +order.id === +row.order_id))) {
        throw new BadRequestException('结算单的原订单与出口发票关联不一致，请刷新核对。');
      }
    }
    const byId = new Map(rows.map(row => [Number(row.id), row]));
    const receivedDate = day(bank.tx_date);
    const bankRef = (String(bank.bank_serial_no) + ' [' + contractNo + ']').slice(0, 100);
    const detail: Array<Record<string, unknown>> = [];
    for (const item of allocations) {
      const row = byId.get(Number(item.settlementId)) as Record<string, any>;
      const requestKey = ('tax-match-' + matchId + '-' + item.settlementId).slice(0, 64);
      await this.settlements.recordRefundEntryInTx(manager, Number(item.settlementId), {
        request_key: requestKey, mode: 'ACTUAL', amount: r2(num(item.amount)),
        received_date: receivedDate, bank_ref: bankRef, complete: item.complete ?? true,
      }, userId);
      detail.push({
        settlement_id: Number(item.settlementId), settlement_no: row.settlement_no,
        order_id: Number(row.order_id), amount: r2(num(item.amount)), request_key: requestKey,
      });
    }
    return detail;
  }

  /** 确认单票或 1 对多合并核销（可按 1~10 笔银行退库水单合并核销，可选同事务回写结算单）。 */
  async match(dto: ConfirmRefundMatchPayload, userId: number) {
    const companyId = activeCompany();
    const bankIds = normalizeBankStatementIds(dto);
    const key = remarkKey(dto.remark);
    if (dto.filingSignature || dto.remark?.startsWith('退税申报表自动核销') || dto.items?.some(i => i.declaredAmount != null)) {
      if (!key || !dto.filingSignature || dto.filingSignature !== filingSignature(companyId, key, dto.items)) {
        throw new BadRequestException('申报表核销信息无效，请重新上传两张申报表并确认。');
      }
    }
    // B084：事务持有 FOR UPDATE 行锁期间不得再借连接池写 change_log（changeLog.record 自带连接），
    // 统一收集到事务提交之后再写；事务回滚时也不会留下与数据不符的日志。
    const pendingLogs: Array<{ matchId: number; text: string }> = [];
    const result = await this.db.transaction('READ COMMITTED', async manager => {
      // 同公司不同水单可能同时核销同一批次。先锁稳定存在的公司行，再读取已提交的全部分片。
      if (key) await manager.query('SELECT id FROM company_profile WHERE id=? FOR UPDATE', [companyId]);
      // 按 id ASC 顺序加行锁，避免多请求并发时交叉锁表死锁
      const banks: Array<Record<string, any>> = await manager.query(
        `SELECT id,bank_serial_no,DATE_FORMAT(tx_date,'%Y-%m-%d') AS tx_date,credit_amount,allocated_amount,match_status
         FROM bank_refund_statement WHERE id IN (?) AND company_id=? ORDER BY id ASC FOR UPDATE`,
        [bankIds, companyId]);
      if (banks.length !== bankIds.length) {
        throw new NotFoundException('部分银行退库流水不存在或不属于当前公司，请刷新后核对。');
      }
      const bankById = new Map(banks.map(bank => [Number(bank.id), bank]));
      const items = (dto.items ?? []).map(item => ({ ...item }));
      if (!items.length) throw new BadRequestException('请选择要核销的出口合同号。');
      if (items.length > 100) throw new BadRequestException('单次最多核销 100 个出口合同号。');
      const contracts = items.map(item => String(item.contractNo ?? '').trim());
      for (const item of items) {
        const contractNo = String(item.contractNo ?? '').trim();
        if (!contractNo || contractNo.length > 100) throw new BadRequestException('出口合同号无效。');
        if (!(num(item.matchedAmount) > 0)) throw new BadRequestException('核销金额应大于 0。');
      }
      if (new Set(contracts.map(c => c.toUpperCase())).size !== contracts.length) throw new BadRequestException('出口合同号重复。');
      const history = key ? await this.filingHistory(manager, contracts) : [];
      if (key) {
        for (const item of items) {
          const remaining = remainingFilingAmount(key, item, history);
          if (cents(remaining) !== cents(item.matchedAmount)) {
            throw new ConflictException(item.contractNo + ' 本批可核销余额已变更为 ¥' + remaining.toFixed(2) + '，请重新预览。');
          }
          if (history.some(row => row.contract_no === item.contractNo && readGroup(row).key === key && !Number(row.settlement_synced))) {
            item.settlementAllocations = undefined; // 原分片尚未回写时，统一走补回写
          }
        }
      }
      const total = r2(items.reduce((n, item) => n + num(item.matchedAmount), 0));
      const available = r2(banks.reduce((n, bank) => n + num(bank.credit_amount) - num(bank.allocated_amount), 0));
      if (total > available + 0.005) {
        throw new BadRequestException('核销金额合计 ¥' + total.toFixed(2) + ' 超过所选水单可核销余额合计 ¥' + available.toFixed(2) + '。');
      }
      // 分摊结构先行校验，避免事务内插入部分核销记录后才发现分摊不合法
      for (const item of items) {
        const allocations = item.settlementAllocations ?? [];
        if (!allocations.length) continue;
        const contractNo = String(item.contractNo).trim();
        const ids = allocations.map(allocation => Number(allocation.settlementId));
        if (new Set(ids).size !== ids.length) throw new BadRequestException('结算单分摊行重复。');
        for (const allocation of allocations) if (!(num(allocation.amount) > 0)) throw new BadRequestException('结算单分摊金额应大于 0。');
        const allocatedTotal = r2(allocations.reduce((n, allocation) => n + num(allocation.amount), 0));
        const matchedAmount = r2(num(item.matchedAmount));
        if (cents(allocatedTotal) !== cents(matchedAmount)) {
          throw new BadRequestException('结算单分摊合计 ¥' + allocatedTotal.toFixed(2) + ' 与合同 ' + contractNo + ' 核销额 ¥' + matchedAmount.toFixed(2) + ' 不一致。');
        }
      }
      // 瀑布流（tx_date ASC, id ASC）顺次冲抵各票合同；有多余未消耗水单直接拦截
      const planBanks: BankWaterfallInput[] = banks.map(bank => ({
        id: Number(bank.id), txDate: day(bank.tx_date),
        remaining: r2(num(bank.credit_amount) - num(bank.allocated_amount)),
      }));
      const plan = planBankRefundFragments(planBanks, items.map(item => ({
        contractNo: String(item.contractNo).trim(), matchedAmount: r2(num(item.matchedAmount)),
      })));
      if (plan.unusedBankIds.length) {
        const serials = plan.unusedBankIds
          .map(id => String(bankById.get(id)?.bank_serial_no ?? id))
          .join('、');
        throw new BadRequestException('所选水单中存在未被消耗的多余水单（' + serials + '），请剔除后再核销。');
      }
      const contractsByBank = new Map<number, string[]>();
      for (const fragment of plan.fragments) {
        const list = contractsByBank.get(fragment.bankId) ?? [];
        if (!list.includes(fragment.contractNo)) list.push(fragment.contractNo);
        contractsByBank.set(fragment.bankId, list);
      }
      for (const [bankId, plannedContracts] of contractsByBank) {
        const duplicated: Array<{ contract_no: string }> = await manager.query(
          'SELECT contract_no FROM export_tax_refund_match WHERE company_id=? AND bank_statement_id=? AND contract_no IN (?)',
          [companyId, bankId, plannedContracts]);
        if (duplicated.length) {
          throw new ConflictException('合同号 ' + duplicated.map(row => row.contract_no).join('、') + ' 与该笔流水已核销，请刷新后核对。');
        }
      }
      const orderMap = await this.contractOrders(manager, contracts);
      const allocationsByFragment = splitAllocationsByFragment(
        items.map(item => ({
          contractNo: String(item.contractNo).trim(),
          matchedAmount: r2(num(item.matchedAmount)),
          settlementAllocations: item.settlementAllocations,
        })),
        plan.fragments,
      );
      const fragmentIndicesByContract = new Map<string, number[]>();
      plan.fragments.forEach((fragment, index) => {
        const list = fragmentIndicesByContract.get(fragment.contractNo) ?? [];
        list.push(index);
        fragmentIndicesByContract.set(fragment.contractNo, list);
      });
      const invoiceTaxByContract = new Map<string, number>();
      for (const contractNo of contracts) {
        const prior = history.filter(row => row.contract_no === contractNo && readGroup(row).key === key)
          .reduce((sum, row) => sum + cents(row.invoice_tax_total), 0);
        const tax = await this.matchedInvoiceTax(manager, contractNo);
        invoiceTaxByContract.set(contractNo, Math.max(0, cents(tax) - prior) / 100);
      }
      const invoiceShareByFragment = new Map<number, number>();
      for (const [contractNo, indices] of fragmentIndicesByContract) {
        const shares = apportionInvoiceTax(
          invoiceTaxByContract.get(contractNo) ?? 0,
          indices.map(index => plan.fragments[index].amountCents),
        );
        indices.forEach((fragmentIndex, i) => invoiceShareByFragment.set(fragmentIndex, shares[i] ?? 0));
      }
      const groups = new Map(items.map(item => {
        const no = item.contractNo.trim();
        const split = fragmentIndicesByContract.get(no)!.length > 1;
        return [no, key || split ? { key: key || randomUUID(), target: cents(item.declaredAmount ?? item.matchedAmount) } : null] as const;
      }));
      const matchIds: number[] = [];
      const syncDetails: Array<{ matchId: number; synced: boolean }> = [];
      for (let fragmentIndex = 0; fragmentIndex < plan.fragments.length; fragmentIndex++) {
        const fragment = plan.fragments[fragmentIndex];
        const bank = bankById.get(fragment.bankId) as { id: number; bank_serial_no: string; tx_date: string | Date } & Record<string, any>;
        const contractNo = fragment.contractNo;
        const matchedAmount = r2(fragment.amountCents / 100);
        const invoiceTaxTotal = r2((invoiceShareByFragment.get(fragmentIndex) ?? 0) / 100);
        const match = manager.create(TaxRefundMatch, {
          company_id: companyId, contract_no: contractNo, bank_statement_id: Number(bank.id),
          matched_amount: matchedAmount, invoice_tax_total: invoiceTaxTotal,
          diff_amount: r2(matchedAmount - invoiceTaxTotal), settlement_synced: 0,
          sync_detail: groups.get(contractNo) ?? null, remark: dto.remark ?? null, created_by: userId,
        });
        const saved = await manager.save(TaxRefundMatch, match);
        const matchId = Number(saved.id);
        matchIds.push(matchId);
        const allocations = allocationsByFragment.get(fragmentIndex);
        if (allocations?.length) {
          const detail = await this.recordAllocations(
            manager, matchId, contractNo, matchedAmount, allocations, bank,
            orderMap.get(contractNo), userId);
          saved.settlement_synced = 1;
          saved.sync_detail = groups.get(contractNo) ? { ...groups.get(contractNo), entries: detail } : detail;
          await manager.save(TaxRefundMatch, saved);
          syncDetails.push({ matchId, synced: true });
        } else {
          syncDetails.push({ matchId, synced: false });
        }
        pendingLogs.push({
          matchId,
          text: '银行流水 ' + bank.bank_serial_no + ' 核销合同 ' + contractNo + ' ¥' + matchedAmount.toFixed(2),
        });
      }
      const statuses: string[] = [];
      for (const bank of banks) {
        const used = (plan.bankUsedCents.get(Number(bank.id)) ?? 0) / 100;
        const allocated = r2(num(bank.allocated_amount) + used);
        const matchStatus = r2(num(bank.credit_amount) - allocated) <= 0.005 ? 'MATCHED' : 'PARTIAL';
        statuses.push(matchStatus);
        await manager.query('UPDATE bank_refund_statement SET allocated_amount=?, match_status=? WHERE id=? AND company_id=?',
          [allocated, matchStatus, bank.id, companyId]);
      }
      return {
        matchIds,
        settlementSynced: syncDetails.length > 0 && syncDetails.every(item => item.synced),
        bankMatchStatus: statuses.every(status => status === 'MATCHED') ? 'MATCHED' : 'PARTIAL',
      };
    });
    for (const log of pendingLogs) {
      await this.changeLog.record('EXPORT_TAX', log.matchId, [{ field: 'REFUND_MATCH', new: log.text }], userId);
    }
    return result;
  }

  /**
   * 退税申报表配对预览：解析《进货明细申报表》+《出口明细申报表》，按「关联号」关联并汇总各出口合同号退税额，
   * 自动匹配本公司未核销的银行退库流水，并预查每个出口合同号在系统内的结算单候选（单结算单自动带出默认回写分摊）。
   */
  private filingHistory(db: DataSource | EntityManager, contracts: string[]): Promise<MatchSource[]> {
    if (!contracts.length) return Promise.resolve([]);
    return db.query(
      'SELECT id, contract_no, bank_statement_id, matched_amount, invoice_tax_total, settlement_synced, sync_detail, remark FROM export_tax_refund_match WHERE company_id=? AND contract_no IN (?)',
      [activeCompany(), contracts]);
  }

  async previewRefundFiling(
    purchaseInput: { rows: Cell[][]; filename: string },
    exportInput: { rows: Cell[][]; filename: string },
    actor?: TaxActor,
  ) {
    const companyId = activeCompany();
    const [profile] = await this.db.query('SELECT name,tax_no FROM company_profile WHERE id=? AND deleted=0', [companyId]);
    const purchase = parseRefundPurchaseGrid(purchaseInput.rows, purchaseInput.filename);
    const exportDoc = parseRefundExportGrid(exportInput.rows, exportInput.filename);
    const paired: PairedRefundFiling = pairRefundFiling(purchase, exportDoc, {
      name: profile?.name ?? null,
      taxNo: profile?.tax_no ?? null,
    });

    const key = filingKey(paired.meta.period, paired.meta.batch);
    const history = await this.filingHistory(this.db, paired.contracts.map(c => c.contractNo));
    const outstanding = paired.contracts.map(c => ({
      ...c, declaredAmount: c.matchedAmount, matchedAmount: remainingFilingAmount(key, c, history),
    }));
    const pending = outstanding.reduce((sum, c) => sum + cents(c.matchedAmount), 0) / 100;
    const bankRows: Array<{
      id: number; tx_date: string; bank_serial_no: string; credit_amount: string; allocated_amount: string;
      match_status: string; counterparty_name: string | null; remark: string | null;
    }> = await this.db.query(
      `SELECT id, DATE_FORMAT(tx_date,'%Y-%m-%d') AS tx_date, bank_serial_no, credit_amount, allocated_amount,
              match_status, counterparty_name, remark
         FROM bank_refund_statement
        WHERE company_id = ? AND (credit_amount - allocated_amount) > 0.005
        ORDER BY tx_date DESC, id DESC`,
      [companyId],
    );

    const bankCandidates = bankRows.map(b => {
      const creditAmount = r2(num(b.credit_amount));
      const allocatedAmount = r2(num(b.allocated_amount));
      const remaining = r2(creditAmount - allocatedAmount);
      const exactMatch = cents(remaining) === cents(pending);
      return {
        id: Number(b.id),
        txDate: b.tx_date,
        bankSerialNo: b.bank_serial_no,
        creditAmount,
        allocatedAmount,
        remaining,
        matchStatus: b.match_status,
        counterpartyName: b.counterparty_name,
        remark: b.remark,
        exactMatch,
      };
    });

    // 多笔水单合并推荐：Tier1 单笔精确 → Tier2 同日 2~5 笔 → Tier3 最近 25 笔跨日 2~4 笔唯一最优子集
    const recommendation: FilingBankRecommendation = pending
      ? recommendRefundFilingBanks(bankCandidates, pending)
      : { mode: 'NONE', ids: [], hint: '本批申报已全部核销。' };
    const recommendedBankIds = recommendation.ids;
    const recommendedBankSet = new Set(recommendedBankIds);
    const recommendedBank = recommendation.mode === 'SINGLE'
      ? bankCandidates.find(b => recommendedBankSet.has(b.id)) ?? null
      : null;

    const matchedBankIdsByContract = new Map<string, number[]>();
    for (const row of history) {
      const list = matchedBankIdsByContract.get(row.contract_no) ?? [];
      list.push(Number(row.bank_statement_id));
      matchedBankIdsByContract.set(row.contract_no, list);
    }

    // 查每个合同号的出口发票 & 结算单候选（复用现有 settlementCandidates 按货值占比自动分摊）
    const contracts = await Promise.all(outstanding.map(async c => {
      const cand = c.matchedAmount > 0
        ? await this.settlementCandidates(c.contractNo, c.declaredAmount, actor)
        : { hasSettlement: false, items: [] };
      // 先按申报原额计算每单应分摊额，再扣掉各单存续的分片，避免撤销后按剩余总额二次按比例分配。
      const booked = new Map<number, number>();
      const previous = history.filter(row => row.contract_no === c.contractNo && readGroup(row).key === key);
      for (const row of previous) {
        for (const entry of readGroup(row).entries) {
          const id = Number(entry.settlement_id);
          booked.set(id, (booked.get(id) ?? 0) + cents(entry.amount));
        }
      }
      const settlements = cand.items.map(it => ({
        ...it, defaultAmount: (cents(it.defaultAmount) - (booked.get(Number(it.settlementId)) ?? 0)) / 100,
      }));
      const due = settlements.filter(it => it.defaultAmount > 0);
      const unlocked = previous.every(row => Number(row.settlement_synced))
        && due.every(it => !it.profitReviewedAt && it.writable)
        && due.reduce((sum, it) => sum + cents(it.defaultAmount), 0) === cents(c.matchedAmount);
      const defaultAllocations = unlocked
        ? due.map(it => ({ settlementId: Number(it.settlementId), amount: it.defaultAmount, complete: true }))
        : [];
      const matchedBankIds = matchedBankIdsByContract.get(c.contractNo) ?? [];
      return {
        ...c,
        alreadyMatched: !c.matchedAmount,
        matchedBankIds,
        hasSettlement: cand.hasSettlement,
        settlementCount: settlements.length,
        settlements,
        defaultAllocations,
      };
    }));

    return {
      meta: paired.meta,
      filingSignature: filingSignature(companyId, key, outstanding),
      pendingAmount: pending,
      purchaseFilename: paired.purchaseFilename,
      exportFilename: paired.exportFilename,
      totalAmount: paired.totalAmount,
      lineCount: paired.lineCount,
      contractCount: contracts.length,
      recommendedBank,
      recommendedBankStatementIds: recommendedBankIds,
      matchMode: recommendation.mode,
      matchHint: recommendation.hint,
      bankCandidates,
      contracts,
    };
  }

  /** 事后一键补回写结算单（核销时未建结算单 / 未同步）。 */
  async syncSettlement(matchId: number, dto: { settlementAllocations: SettlementAllocationInput[] }, userId: number) {
    const companyId = activeCompany();
    const result = await this.db.transaction('READ COMMITTED', async manager => {
      await manager.query('SELECT id FROM company_profile WHERE id=? FOR UPDATE', [companyId]);
      const [match] = await manager.query(
        'SELECT * FROM export_tax_refund_match WHERE id=? AND company_id=? FOR UPDATE', [matchId, companyId]);
      if (!match) throw new NotFoundException('未找到该核销记录。');
      if (Number(match.settlement_synced)) throw new BadRequestException('该核销记录已回写结算单，请勿重复操作。');
      const [bank] = await manager.query(
        `SELECT id,bank_serial_no,DATE_FORMAT(tx_date,'%Y-%m-%d') AS tx_date FROM bank_refund_statement
         WHERE id=? AND company_id=?`, [match.bank_statement_id, companyId]);
      if (!bank) throw new NotFoundException('未找到该核销记录关联的银行退库流水。');
      const group = readGroup(match);
      const pending = hasPendingFragments(match, await this.filingHistory(manager, [match.contract_no]));
      const allocations = (dto.settlementAllocations ?? []).map(row => ({
        ...row, complete: !pending && row.complete !== false,
      }));
      if (!allocations.length) throw new BadRequestException('请提供结算单分摊。');
      const orderMap = await this.contractOrders(manager, [String(match.contract_no)]);
      const detail = await this.recordAllocations(
        manager, Number(match.id), String(match.contract_no), r2(num(match.matched_amount)),
        allocations, bank, orderMap.get(String(match.contract_no)), userId);
      await manager.query('UPDATE export_tax_refund_match SET settlement_synced=1, sync_detail=? WHERE id=? AND company_id=?',
        [JSON.stringify(group.target ? { ...group, entries: detail } : detail), match.id, companyId]);
      return { matchId: Number(match.id), settlementSynced: true, syncDetail: detail, bankMatchStatus: null };
    });
    // B084：提交后再写审计日志，避免事务持锁期间二次借连接池
    const synced = (result as { syncDetail: Array<{ settlement_no?: string }> }).syncDetail;
    await this.changeLog.record('EXPORT_TAX', matchId, [{
      field: 'SETTLEMENT_SYNCED',
      new: '补回写结算单 ' + synced.map((row) => row.settlement_no).join('、'),
    }], userId);
    return result;
  }

  /**
   * 旧票的特殊回退。达泰水单曾整笔写入滔远原单的单主体草稿。
   * 仅接受系统原核销留下的单条凭证，不能凭传入的结算单号或相同款号跨公司撤销。
   */
  private async legacyRefundOwner(manager: EntityManager, match: MatchSource, bank: Record<string, any>, userId: number) {
    const [exportId, costId] = financePair(await manager.query('SELECT id,name FROM company_profile WHERE deleted=0'));
    const entries = readGroup(match).entries;
    const entry = entries[0];
    const invalid = () => new BadRequestException('原核销、银行流水与结算单不一致，请核对原退税凭证。');
    if (exportId !== activeCompany() || entries.length !== 1 || !entry?.order_id
      || entry.request_key !== `tax-match-${match.id}-${entry.settlement_id}`
      || cents(match.matched_amount) <= 0 || cents(entry.amount) !== cents(match.matched_amount)
      || cents(bank.allocated_amount) < cents(match.matched_amount)) throw invalid();
    await checkRefundAccess(manager, userId, exportId, costId);
    const [original] = await manager.query(`SELECT s.id,s.status,s.profit_reviewed_at
      FROM settlement s
      JOIN order_main o ON o.id=s.order_id AND o.company_id=s.company_id AND o.deleted=0
      JOIN settlement_refund_entry f ON f.settlement_id=s.id AND f.mode='ACTUAL'
      JOIN export_invoice_item i ON i.order_id=o.id
      JOIN export_invoice e ON e.id=i.invoice_id AND e.company_id=s.company_id AND e.deleted=0
      WHERE s.id=? AND s.company_id=? AND s.deleted=0 AND s.settlement_scope='SINGLE' AND s.cost_company_id IS NULL
        AND s.order_id=? AND s.settlement_no=? AND e.invoice_no=? AND s.tax_refund=f.amount
        AND f.request_key=? AND f.bank_ref=? AND f.amount=?
        AND NOT EXISTS(SELECT 1 FROM settlement_refund_entry other WHERE other.settlement_id=s.id AND other.id<>f.id)
      FOR UPDATE`, [entry.settlement_id, costId, entry.order_id, entry.settlement_no, match.contract_no,
      entry.request_key, (bank.bank_serial_no + ' [' + match.contract_no + ']').slice(0, 100), match.matched_amount]);
    if (!original) throw invalid();
    if (original.status !== 'DRAFT' || original.profit_reviewed_at) {
      throw new BadRequestException('滔远原结算单已确认或已核定最终净利，请先红冲重开。');
    }
    return costId;
  }

  /** 安全撤销核销：已核定最终净利的结算单拦截；回退 settlement_refund_entry 与流水余额。 */
  async remove(matchId: number, userId: number) {
    const companyId = activeCompany();
    // B084：事务内只收集待写日志，提交成功后再落 change_log
    const reverted: Array<{ settlementId: number; requestKey: string }> = [];
    let removedContract = '';
    let removedAmount = 0;
    const result = await this.db.transaction('READ COMMITTED', async manager => {
      await manager.query('SELECT id FROM company_profile WHERE id=? FOR UPDATE', [companyId]);
      const [match] = await manager.query(
        'SELECT * FROM export_tax_refund_match WHERE id=? AND company_id=? FOR UPDATE', [matchId, companyId]);
      if (!match) throw new NotFoundException('未找到该核销记录。');
      const [bank] = await manager.query(
        `SELECT id,bank_serial_no,credit_amount,allocated_amount FROM bank_refund_statement
         WHERE id=? AND company_id=? FOR UPDATE`, [match.bank_statement_id, companyId]);
      if (!bank) throw new NotFoundException('未找到该核销记录关联的银行退库流水。');
      const detail = readGroup(match).entries;
      if (Number(match.settlement_synced) && !detail.length) {
        throw new BadRequestException('未找到原退税回写明细，请核对结算单。');
      }
      if (Number(match.settlement_synced) && detail.length) {
        const ids = detail.map(row => Number(row.settlement_id));
        const rows: Array<Record<string, any>> = await manager.query(
          'SELECT id,settlement_no,profit_reviewed_at FROM settlement WHERE id IN (?) AND company_id <=> ?', [ids, companyId]);
        const reviewed = rows.find(row => row.profit_reviewed_at);
        if (reviewed) {
          throw new BadRequestException('结算单 ' + reviewed.settlement_no + ' 已核定最终净利，请先红冲重开后再撤销核销。');
        }
        const owner = rows.length === ids.length ? companyId : await this.legacyRefundOwner(manager, match, bank, userId);
        for (const row of detail) {
          const settlementId = Number(row.settlement_id);
          const requestKey = String(row.request_key ?? ('tax-match-' + match.id + '-' + settlementId)).slice(0, 64);
          await withCompany(owner, () => this.settlements.reverseRefundEntryInTx(manager, settlementId, requestKey, userId));
          reverted.push({ settlementId, requestKey });
        }
      }
      await manager.query('DELETE FROM export_tax_refund_match WHERE id=? AND company_id=?', [match.id, companyId]);
      const allocated = r2(Math.max(0, num(bank.allocated_amount) - num(match.matched_amount)));
      const matchStatus = allocated <= 0.005 ? 'UNMATCHED' : 'PARTIAL';
      await manager.query('UPDATE bank_refund_statement SET allocated_amount=?, match_status=? WHERE id=? AND company_id=?',
        [allocated, matchStatus, bank.id, companyId]);
      removedContract = String(match.contract_no);
      removedAmount = r2(num(match.matched_amount));
      return { removed: true, bankMatchStatus: matchStatus };
    });
    await this.changeLog.record('EXPORT_TAX', matchId, [{
      field: 'REFUND_UNMATCH',
      new: '撤销核销 合同 ' + removedContract + ' ¥' + removedAmount.toFixed(2),
    }], userId);
    for (const item of reverted) {
      await this.changeLog.record('SETTLEMENT', item.settlementId, [{
        field: 'REFUND_REVERSED', new: '撤销退税到账 ' + item.requestKey,
      }], userId);
    }
    return result;
  }
}
