import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { unlink } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { TAX_DECLARATION_COLUMNS, type TaxColumn, type TaxImportKind, type TaxSourceValues } from '@i9/types';
import { FileService } from '../../common/services/file.service';
import { invoicePython } from '../upload/invoice-ocr';

export type Cell = string | number | null;
export interface SourceRow { row: number; values: TaxSourceValues }
export interface TaxWorkbook {
  filename: string;
  fileDate: string | null;
  records: SourceRow[];
  duplicateRows: number;
}

/** 统一三源读取器的模式：auto 由 Python 侧按表头特征识别文件类型。 */
export type FilingKind = 'refund_purchase' | 'refund_export';
export type AnyTaxKind = TaxImportKind | FilingKind;
export type TaxExcelMode = AnyTaxKind | 'auto';
export interface ExcelWorkbook<K extends AnyTaxKind = TaxImportKind> {
  kind: K;
  sheet: string;
  filename: string;
  rows: Cell[][];
}

const day = /^\d{4}-\d{2}-\d{2}$/;
function validDay(value: string) {
  if (!day.test(value)) return false;
  const time = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(time.valueOf()) && time.toISOString().slice(0, 10) === value;
}
const numericColumns: TaxColumn[] = ['成交数量', '成交总价', '美元离岸价', '人民币离岸价', '法定出口数量', '第二单位出口数量'];

export function parseTaxGrid(rows: Cell[][], filename: string): TaxWorkbook {
  const headerAt = rows.slice(0, 12).findIndex(row => row.some(c => String(c ?? '').trim() === '出口货物报关单号'));
  if (headerAt < 0) throw new BadRequestException('未找到出口货物报关单号，请选择税务系统下载的出口报关单原表。');
  const header = rows[headerAt].map(v => String(v ?? '').trim());
  const indices = TAX_DECLARATION_COLUMNS.map(name => {
    const index = header.indexOf(name);
    if (index === -1) throw new BadRequestException('税务原表缺少「' + name + '」列。');
    if (index !== header.lastIndexOf(name)) throw new BadRequestException('税务原表有重复的「' + name + '」列。');
    return index;
  });
  const seen = new Map<string, SourceRow>();
  let duplicateRows = 0;
  rows.slice(headerAt + 1).forEach((cells, offset) => {
    const row = headerAt + offset + 2;
    const selected = indices.map(index => cells[index] ?? '');
    const fields = selected.map(v => String(v).trim());
    if (fields.every(v => !v)) return;
    const values = Object.fromEntries(TAX_DECLARATION_COLUMNS.map((key, i) => [key, fields[i]])) as TaxSourceValues;
    const invalid = (detail: string) => { throw new BadRequestException('第 ' + row + ' 行' + detail); };
    const no = values['出口货物报关单号'];
    if (typeof selected[0] !== 'string' || !/^\d{21}$/.test(no)) invalid('的出口货物报关单号应为税务原表中的 21 位文本（含商品项号）。');
    if (typeof selected[1] === 'number' && !Number.isSafeInteger(selected[1])) invalid('的出口合同号已丢失数字精度，请使用税务原表。');
    if (values['出口合同号'].length > 100 || fields.some(v => v.length > 1000)) invalid('的字段过长，请核对税务原表。');
    if (!validDay(values['出口日期'])) invalid('的出口日期无效。');
    for (const key of numericColumns) {
      if (values[key] && !/^-?\d+(?:\.\d+)?$/.test(values[key])) invalid('的「' + key + '」应为数字。');
    }
    const first = seen.get(no);
    if (!first) seen.set(no, { row, values });
    else if (TAX_DECLARATION_COLUMNS.every(key => first.values[key] === values[key])) duplicateRows++;
    else invalid('与第 ' + first.row + ' 行的报关单号相同、内容不同。请核对后重新导入。');
  });
  if (seen.size === 0) throw new BadRequestException('税务原表只有表头，没有报关明细。');
  if (seen.size + duplicateRows > 5000) throw new BadRequestException('单个文件最多支持 5,000 条明细，请分段下载。');
  const stamp = filename.match(/(\d{4})(\d{2})(\d{2})(?:\s*[（(]\d+[）)])?\.xlsx?$/i);
  const date = stamp ? stamp.slice(1, 4).join('-') : '';
  return { filename, fileDate: validDay(date) ? date : null, records: [...seen.values()], duplicateRows };
}

const run = promisify(execFile);

/** multer 原始文件名在部分代理/浏览器下按 latin1 传输，中文名需要还原（与既有导入保持一致）。 */
export function workbookFilename(originalname: string): string {
  let filename = basename(originalname.replace(/\\/g, '/'));
  if (!/[^\u0000-\u00ff]/.test(filename)) {
    const utf8 = Buffer.from(filename, 'latin1').toString('utf8');
    if (!utf8.includes('\uFFFD')) filename = utf8;
  }
  if (filename.length > 255) throw new BadRequestException('文件名超过 255 个字符。');
  return filename;
}

/**
 * 用统一的 Python 解析器读取各类税务原表（mode=auto 时自动识别报关单/全量发票/银行流水）。
 * 解析器负责 Sheet 自动定位、行/列上限与 ZIP 解压上限；本函数负责文件类型、临时文件清理与错误透传。
 */
export async function readExcelRows(
  file: Express.Multer.File | undefined,
  files: FileService,
  mode: TaxExcelMode = 'auto',
): Promise<ExcelWorkbook<AnyTaxKind>> {
  const declaration = mode === 'declaration';
  const pick = declaration ? '请选择税务系统下载的 Excel 文件。' : '请选择要导入的 Excel 原文件。';
  const typeError = declaration ? '请选择税务系统下载的 .xls 或 .xlsx 原文件。' : '请选择 .xls 或 .xlsx 原文件。';
  if (!file?.path) throw new BadRequestException(pick);
  try {
    const type = extname(file.path).toLowerCase();
    if (!['.xls', '.xlsx'].includes(type) || type !== files.detectExt(file.path)) throw new BadRequestException(typeError);
    const filename = workbookFilename(file.originalname);
    let result: { error?: string; kind?: AnyTaxKind; sheet?: string; rows?: Cell[][] };
    try {
      const { stdout } = await run(invoicePython(), [join(__dirname, '../upload/tax-declaration.py'), file.path, mode], {
        timeout: 60000, maxBuffer: 64 * 1024 * 1024,
      });
      result = JSON.parse(stdout);
    } catch {
      throw new ServiceUnavailableException(declaration ? '报关单读取失败，请稍后重试。' : '税务原表读取失败，请稍后重试。');
    }
    if (result.error) throw new BadRequestException(result.error);
    if (!result.rows || !result.kind) throw new ServiceUnavailableException(declaration ? '报关单读取失败，请稍后重试。' : '税务原表读取失败，请稍后重试。');
    if (mode !== 'auto' && result.kind !== mode) throw new BadRequestException('文件类型与导入入口不一致，请重新选择文件或使用统一导入。');
    return { kind: result.kind, sheet: result.sheet ?? '', filename, rows: result.rows };
  } finally {
    await unlink(file.path).catch(() => undefined);
  }
}

export async function readFilingWorkbook(
  file: Express.Multer.File | undefined,
  files: FileService,
): Promise<ExcelWorkbook<FilingKind>> {
  const book = await readExcelRows(file, files, 'auto');
  if (book.kind !== 'refund_purchase' && book.kind !== 'refund_export') {
    throw new BadRequestException('请上传电子税务局导出的《外贸企业出口退税进货明细申报表》和《外贸企业出口退税出口明细申报表》。');
  }
  return book as ExcelWorkbook<FilingKind>;
}

export async function readTaxWorkbook(file: Express.Multer.File | undefined, files: FileService) {
  const book = await readExcelRows(file, files, 'declaration');
  return parseTaxGrid(book.rows, book.filename);
}
