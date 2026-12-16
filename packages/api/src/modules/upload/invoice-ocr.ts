import { execFile } from 'child_process';
import { promisify } from 'util';
import { join } from 'path';
import { existsSync } from 'fs';

export interface Candidate {
  number: string;
  score: number;
  box: number[];
}
export interface Result {
  candidates: Candidate[];
  automatic?: boolean;
  message?: string;
}
interface ImportResult {
  invoice_no?: string;
  invoice_date?: string;
  etd?: string;
  currency?: string;
  deposit_rate?: number | null;
  customer_name?: string;
  remark?: string;
  items?: { order_no: string; po_no?: string; bds_order_no?: string; style_no: string; quantity?: number | null;
    unit_price?: number | null; freight?: number | null; amount: number | null }[];
  warnings?: string[];
  error?: string;
}
const run = promisify(execFile);
export function invoicePython(): string {
  const bundled = join(__dirname, '../../../../../.venv-invoice-ocr/bin/python');
  return process.env.INVOICE_OCR_PYTHON || (existsSync(bundled) ? bundled : 'python3');
}
let running = false;
async function readLocal<T>(script: string, file: string, unavailable: T, busy: T): Promise<T> {
  if (running) return busy;
  running = true;
  try {
    const { stdout } = await run(invoicePython(), [join(__dirname, script), file], {
      timeout: script === 'invoice-number.py' ? 45000 : 100000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
    });
    return JSON.parse(stdout.trim().split('\n').pop());
  } catch {
    return unavailable;
  } finally {
    running = false;
  }
}
export function readCustomerPo(file: string) {
  return readLocal<{lines?: unknown[]; error?: string}>('customer-po.py',file,
    {error:'原件识别未完成，请检查文件或选择手动选列。'},{error:'正在识别其他文件，请稍后重试。'});
}

export function readInvoiceNumber(file: string): Promise<Result> {
  return readLocal(
    'invoice-number.py',
    file,
    { candidates: [], message: '原件已保存，本次未能识别，请核对后手填或重新选择图片' },
    { candidates: [], message: '识别服务正在处理另一张票，请重试或手填票号' },
  );
}
export function readExportInvoice(file: string): Promise<ImportResult> {
  return readLocal(
    'export-invoice.py',
    file,
    { error: '原件已上传，未能在限定时间内识别。请按原件填写或重试。' },
    { error: '原件已上传，识别服务正在使用，请稍后重试或按原件填写。' },
  );
}

export function readPaymentReceipt(file: string): Promise<{ amount?: number; message?: string }> {
  return readLocal('payment-receipt.py', file,
    { message: '回单已上传，未能识别付款金额，请按原件填写。' },
    { message: '回单已上传，识别服务正忙，请按原件填写或稍后重传。' });
}

// #214 付款水单 OCR：流水号 / 交易日期 / 金额。字段识别不到返回 null（绝不编造），
// 只有超时/服务忙等基础设施原因才带 message 让前端提示人工填写。
export interface BankSlipOcrResult {
  bankSerialNo: string | null;
  txDate: string | null;
  amount: string | null;
  message?: string;
}
export function readBankSlip(file: string): Promise<BankSlipOcrResult> {
  return readLocal<BankSlipOcrResult>('bank-slip-ocr.py', file,
    { bankSerialNo: null, txDate: null, amount: null, message: '水单已上传，未能识别流水号/日期/金额，请按原件填写。' },
    { bankSerialNo: null, txDate: null, amount: null, message: '水单已上传，识别服务正忙，请按原件填写或稍后重试。' });
}
