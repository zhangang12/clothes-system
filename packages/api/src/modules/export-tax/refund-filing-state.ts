import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHmac, randomBytes } from 'crypto';

// 预览只签发本公司、本批次的合同原额及尚可核销额。旧版备注仍可用于识别历史申报记录。
const secret = process.env.JWT_SECRET || randomBytes(32);
export const cents = (amount: unknown) => Math.round(Number(amount) * 100);
export function filingKey(period?: string | null, batch?: string | null) {
  const date = period?.trim().match(/^(\d{4})[年.\/-]?(\d{1,2})月?$/);
  if (!date || +date[2] < 1 || +date[2] > 12 || !batch?.trim()) return '';
  return date[1] + date[2].padStart(2, '0') + '/' + batch.trim().toUpperCase().replace(/^0+(?=\d)/, '');
}
export function remarkKey(remark?: string | null) {
  const m = remark?.match(/^退税申报表自动核销（(.+?)\s+批次(.+)）$/);
  return m ? filingKey(m[1], m[2]) : '';
}
type Target = { contractNo: string; matchedAmount: number; declaredAmount?: number };
export function filingSignature(company: number, key: string, items: Target[]) {
  const amounts = items.filter(item => item.matchedAmount > 0).map(item =>
    [item.contractNo.trim(), cents(item.declaredAmount), cents(item.matchedAmount)]);
  return createHmac('sha256', secret).update(JSON.stringify(['refund', company, key, amounts])).digest('hex');
}

export interface RefundGroup { key: string; target: number; entries: any[] }
export function readGroup(row: any): RefundGroup {
  const raw = typeof row.sync_detail === 'string' ? JSON.parse(row.sync_detail) : row.sync_detail;
  return {
    key: raw?.key || remarkKey(row.remark),
    target: Number(raw?.target || 0),
    entries: Array.isArray(raw) ? raw : raw?.entries ?? [],
  };
}

export function remainingFilingAmount(key: string, item: Target, history: any[]) {
  if (!key) throw new BadRequestException('无法识别申报年月或批次，请核对申报表后重新上传。');
  const declared = cents(item.declaredAmount ?? item.matchedAmount);
  let used = 0;
  for (const row of history) {
    if (String(row.contract_no).trim().toUpperCase() !== item.contractNo.trim().toUpperCase()) continue;
    const group = readGroup(row);
    if (group.key !== key) continue;
    if (group.target && group.target !== declared) throw new ConflictException(item.contractNo + ' 本批申报金额有变动，请先核对原核销记录。');
    used += cents(row.matched_amount);
  }
  if (used > declared) throw new ConflictException(item.contractNo + ' 本批已核销金额超过申报金额，请先核对。');
  return (declared - used) / 100;
}
