import { BadRequestException } from '@nestjs/common';
import { cents } from './domestic-invoice';

export type DomesticShare = { order_id: number; amount: number; offset_usd?: number };
type Receipt = {amount: number; offset_usd?:number; order_allocations?: DomesticShare[] | string};

// 人民币和美元由财务分别按订单分配。只在唯一订单时自动全额归属，历史多款绝不整票重复计入。
export function domesticShares(receipt: Receipt, orders: number[]): DomesticShare[] {
  const raw = receipt.order_allocations;
  const shares: DomesticShare[] = typeof raw === 'string' ? JSON.parse(raw) : raw ??
    (orders.length === 1 ? [{order_id: +orders[0], amount: +receipt.amount, offset_usd: +receipt.offset_usd || 0}] : []);
  if (!Array.isArray(shares) || shares.length !== orders.length || !shares.length ||
      shares.some(s => !s || !orders.includes(s.order_id) || !(s.amount >= 0) || !(Number(s.offset_usd ?? 0) >= 0)) ||
      new Set(shares.map(s=>s.order_id)).size !== orders.length)
    throw new BadRequestException('请逐款核对本票全部关联订单的收款分配，每个订单只填一次。');
  if (shares.some(s=>!cents(s.amount) && cents(s.offset_usd||0)))
    throw new BadRequestException('本次未收人民币的订单不能抵减美元。');
  if (shares.reduce((n,s)=>n+cents(s.amount),0) !== cents(receipt.amount) ||
      shares.reduce((n,s)=>n+cents(s.offset_usd||0),0) !== cents(receipt.offset_usd||0))
    throw new BadRequestException('各款人民币及抵减美元合计须分别等于本次收款及抵减金额。');
  return shares;
}
