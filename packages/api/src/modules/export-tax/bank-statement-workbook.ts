import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { BankRefundPreview, BankRefundPreviewRow } from '@i9/types';
import type { Cell } from './tax-workbook';

// =============================================================================
// 银行对账单解析（2026-12-09 出口退税三源自动对账 §4.4）
// 多银行表头别名 → 千分位金额 → 交易时间拆分 → 电子退库精准识别 →
// 公司主体防串单 → 流水号/稳定指纹兜底（重复导入幂等）。
// =============================================================================

export const BANK_HEADER_SCAN = 30;
const MAX_LENGTH = {
  serial: 100, summary: 100, counterpartyName: 200, counterpartyAccount: 100, counterpartyBank: 200, remark: 500,
} as const;

const HEADER_ALIASES = {
  txTime: ['交易时间', '交易日期', '记账日期', '入账日期'],
  credit: ['贷方发生额', '收入金额', '转入金额', '贷方金额', '收入'],
  debit: ['借方发生额', '支出金额', '转出金额', '借方金额', '支出'],
  serial: ['流水号', '交易流水号', '银行流水号', '核心流水号', '银行交易流水号'],
  counterpartyName: ['对方户名', '交易对手名称', '对方名称', '收/付款人名称'],
  counterpartyAccount: ['对方账号', '交易对手账号', '对方账户'],
  counterpartyBank: ['对方银行', '对方开户行', '对方行名'],
  summary: ['摘要', '交易摘要', '业务类型'],
  remark: ['备注信息', '备注', '附言', '用途', '附言/用途'],
} as const;
type Field = keyof typeof HEADER_ALIASES;

const text = (v: unknown) => (v == null ? '' : String(v).trim());
const normHeader = (v: unknown) => text(v).replace(/[\s\u3000\xa0\ufeff]+/g, '').replace(/[（(][^）)]*[）)]$/, '');
const r2 = (n: number) => +Number(n).toFixed(2);

export function parseMoney(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const raw = String(v).trim();
  if (!raw) return null;
  const s = raw.replace(/[¥￥,，\s]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 交易时间：无时分秒补 00:00:00；返回规范化时间与交易日期。 */
export function parseTxTime(v: unknown): { txTime: string; txDate: string } | null {
  const raw = text(v);
  const m = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return null;
  const txDate = m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
  const time = new Date(txDate + 'T00:00:00Z');
  if (Number.isNaN(time.valueOf()) || time.toISOString().slice(0, 10) !== txDate) return null;
  const hh = (m[4] ?? '00').padStart(2, '0');
  const mm = (m[5] ?? '00').padStart(2, '0');
  const ss = (m[6] ?? '00').padStart(2, '0');
  if (+hh > 23 || +mm > 59 || +ss > 59) return null;
  return { txTime: txDate + ' ' + hh + ':' + mm + ':' + ss, txDate };
}

/** 解析后的银行流水行（含非退库行，退回预览前再筛）。 */
export interface BankParsedRow {
  row: number;
  txTime: string;
  txDate: string;
  summary: string | null;
  creditAmount: number | null;
  debitAmount: number | null;
  serialNo: string;
  counterpartyName: string | null;
  counterpartyAccount: string | null;
  counterpartyBank: string | null;
  remark: string | null;
  sourceValues: Record<string, string>;
}

export interface BankGrid {
  filename: string;
  /** 除表头/空行/合计行以外的全部数据行 */
  rows: BankParsedRow[];
}

const FOOTER = /^(合计|小计|总计)/;

function locateHeader(rows: Cell[][]): { headerAt: number; index: Partial<Record<Field, number>> } {
  for (let at = 0; at < Math.min(rows.length, BANK_HEADER_SCAN); at++) {
    const header = rows[at].map(v => text(v));
    const normed = rows[at].map(v => normHeader(v));
    const index: Partial<Record<Field, number>> = {};
    for (const field of Object.keys(HEADER_ALIASES) as Field[]) {
      const position = header.findIndex((name, i) =>
        (name && HEADER_ALIASES[field].includes(name as never))
        || (normed[i] && HEADER_ALIASES[field].includes(normed[i] as never)));
      if (position >= 0) index[field] = position;
    }
    if (index.txTime !== undefined && index.credit !== undefined) return { headerAt: at, index };
  }
  throw new BadRequestException('未找到银行对账单表头（需同时包含交易时间与贷方发生额），请选择银行导出的对账流水原文件。');
}

/** 无流水号时用行内容生成稳定指纹，保证重复导入幂等。 */
export function fallbackBankSerialNo(row: Pick<BankParsedRow, 'txTime' | 'creditAmount' | 'counterpartyAccount' | 'remark'>): string {
  const credit = row.creditAmount == null ? '' : Number(row.creditAmount).toFixed(2);
  const seed = [row.txTime, credit, row.counterpartyAccount ?? '', row.remark ?? ''].join('|');
  return 'FP-' + createHash('sha256').update(seed).digest('hex').slice(0, 32);
}

export function parseBankGrid(rows: Cell[][], filename: string): BankGrid {
  const { headerAt, index } = locateHeader(rows);
  const header = rows[headerAt].map(v => text(v));
  const columnCount = header.length;
  const sourceHeaders: Array<{ name: string; at: number }> = [];
  for (let at = 0; at < columnCount; at++) {
    const name = header[at];
    if (!name || sourceHeaders.some(h => h.name === name)) continue;
    sourceHeaders.push({ name, at });
  }
  const parsed: BankParsedRow[] = [];
  rows.slice(headerAt + 1).forEach((cells, offset) => {
    const row = headerAt + offset + 2;
    if (cells.every(cell => !text(cell))) return;
    const cellAt = (field: Field) => (index[field] === undefined ? null : cells[index[field] as number] ?? null);
    const firstCell = text(cells.find(cell => text(cell)) ?? '');
    if (FOOTER.test(firstCell)) return; // 银行原表的「合计 / 小计 / 总计」行
    const invalid = (detail: string) => { throw new BadRequestException('第 ' + row + ' 行' + detail); };
    const time = parseTxTime(cellAt('txTime'));
    if (!time) invalid('的交易时间无效。');
    const creditRaw = cellAt('credit');
    const creditAmount = parseMoney(creditRaw);
    if (creditRaw != null && text(creditRaw) !== '' && creditAmount == null) invalid('的「贷方发生额」应为数字。');
    const debitRaw = cellAt('debit');
    const debitAmount = parseMoney(debitRaw);
    if (debitRaw != null && text(debitRaw) !== '' && debitAmount == null) invalid('的「借方发生额」应为数字。');
    // 借贷两列都空：不是一笔资金流水（部分银行导出会夹余额行/分隔行），跳过而不算退库
    if (creditAmount == null && debitAmount == null) return;
    const summary = text(cellAt('summary')) || null;
    const counterpartyName = text(cellAt('counterpartyName')) || null;
    const counterpartyAccount = text(cellAt('counterpartyAccount')) || null;
    const counterpartyBank = text(cellAt('counterpartyBank')) || null;
    const remark = text(cellAt('remark')) || null;
    for (const [value, limit, label] of [
      [summary, MAX_LENGTH.summary, '摘要'], [counterpartyName, MAX_LENGTH.counterpartyName, '对方户名'],
      [counterpartyAccount, MAX_LENGTH.counterpartyAccount, '对方账号'], [counterpartyBank, MAX_LENGTH.counterpartyBank, '对方银行'],
      [remark, MAX_LENGTH.remark, '备注'],
    ] as Array<[string | null, number, string]>) {
      if (value && value.length > limit) invalid('的「' + label + '」过长。');
    }
    const rawSerial = text(cellAt('serial')).slice(0, MAX_LENGTH.serial);
    const bankSerialNo = rawSerial || fallbackBankSerialNo({ txTime: time.txTime, creditAmount, counterpartyAccount, remark });
    const sourceValues: Record<string, string> = {};
    for (const { name, at } of sourceHeaders) sourceValues[name] = text(cells[at]);
    parsed.push({
      row, txTime: time.txTime, txDate: time.txDate, summary, creditAmount, debitAmount,
      serialNo: bankSerialNo, counterpartyName, counterpartyAccount, counterpartyBank, remark, sourceValues,
    });
  });
  return { filename, rows: parsed };
}

/** 电子退库精准识别：贷方到账，且备注/摘要含退库退税关键词，或对方为待报解预算/国库且开户行为人民银行。 */
export function isRefundRow(row: BankParsedRow): boolean {
  if (row.creditAmount == null || !(row.creditAmount > 0)) return false;
  const scope = (row.remark ?? '') + ' ' + (row.summary ?? '');
  if (/电子退库|出口退税|退库|退税/.test(scope)) return true;
  return /待报解预算|国库|税务/.test(row.counterpartyName ?? '') && /中国人民银行|人民银行/.test(row.counterpartyBank ?? '');
}

/** 退库备注里的纳税人信息（用于公司主体防串单）。 */
export function refundTaxpayer(row: BankParsedRow): { name: string | null; taxNo: string | null } {
  const scope = (row.remark ?? '') + ' ' + (row.summary ?? '');
  const name = scope.match(/纳税人名称=([^\]]+)/);
  const taxNo = scope.match(/纳税人编码=([0-9A-Za-z]+)/);
  return { name: name?.[1]?.trim() || null, taxNo: taxNo?.[1]?.trim() || null };
}

export interface BankImportContext {
  companyId: number;
  company: { name: string; taxNo: string | null };
  /** 已入库流水（只需唯一键） */
  existing: Array<{ bank_serial_no: string }>;
}

export interface BankPlanRecord extends BankRefundPreviewRow {
  companyId: number;
}

export interface BankImportPlan extends BankRefundPreview {
  companyId: number;
  records: BankPlanRecord[];
}

const foldName = (value: string | null | undefined) => String(value ?? '').replace(/[（）()\s]/g, '').trim();
const foldTaxNo = (value: string | null | undefined) => String(value ?? '').replace(/\s/g, '').toUpperCase();

export function planBankImport(grid: BankGrid, ctx: BankImportContext): BankImportPlan {
  const existingSerials = new Set(ctx.existing.map(line => String(line.bank_serial_no)));
  const counts = { scanned: grid.rows.length, refund: 0, add: 0, duplicate: 0, skippedNonRefund: 0 };
  const rows: BankRefundPreviewRow[] = [];
  const records: BankPlanRecord[] = [];
  const fingerprint = createHash('sha256');
  fingerprint.update(JSON.stringify([ctx.companyId, grid.filename]));
  for (const parsed of grid.rows) {
    if (!isRefundRow(parsed)) {
      counts.skippedNonRefund++;
      continue;
    }
    counts.refund++;
    // 公司主体防串单：备注带纳税人名称/编码时必须与当前公司一致
    const taxpayer = refundTaxpayer(parsed);
    if (taxpayer.name || taxpayer.taxNo) {
      const nameOk = !!taxpayer.name && !!ctx.company.name && foldName(taxpayer.name) === foldName(ctx.company.name);
      const taxOk = !!taxpayer.taxNo && !!ctx.company.taxNo && foldTaxNo(taxpayer.taxNo) === foldTaxNo(ctx.company.taxNo);
      if (!nameOk && !taxOk) {
        throw new BadRequestException(
          '该银行退库流水归属「' + (taxpayer.name ?? taxpayer.taxNo) + '」，与当前所选公司主体不一致，请切换公司后再导入。',
        );
      }
    }
    if (existingSerials.has(parsed.serialNo)) {
      counts.duplicate++;
      continue;
    }
    counts.add++;
    const preview: BankPlanRecord = {
      companyId: ctx.companyId,
      row: parsed.row, bankSerialNo: parsed.serialNo, txTime: parsed.txTime, txDate: parsed.txDate,
      summary: parsed.summary, creditAmount: r2(parsed.creditAmount as number),
      counterpartyName: parsed.counterpartyName, counterpartyAccount: parsed.counterpartyAccount,
      counterpartyBank: parsed.counterpartyBank, remark: parsed.remark, sourceValues: parsed.sourceValues,
    };
    rows.push(preview);
    records.push(preview);
    fingerprint.update(JSON.stringify([preview.bankSerialNo, preview.txTime, preview.creditAmount]));
  }
  return { kind: 'bank', filename: grid.filename, token: fingerprint.digest('hex'), rows, counts, companyId: ctx.companyId, records };
}
