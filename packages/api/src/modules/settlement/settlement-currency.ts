import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { currentCompanyId } from '../../common/company-scope';

// 同款 PO 可以有不同报价币种。结算以本公司的有效出口发票为准，内销人民币另按实收计入。
export function invoiceCurrency(rows: { currency?: string | null }[]) {
  const codes = [...new Set(rows.map(r => r.currency?.trim().toUpperCase()).filter(Boolean))].sort();
  return {
    invoice_currency: codes.length === 1 ? codes[0] : null,
    currency_issue: codes.length > 1 ? `本订单的出口发票涉及 ${codes.join('、')}，不能合计为一张结算单。请按币种核对。` : null,
  };
}

export async function orderInvoiceCurrency(db: Pick<EntityManager, 'query'>, orderId: number) {
  const company = currentCompanyId();
  if (!company) return invoiceCurrency([]);
  return invoiceCurrency(await db.query(
    `SELECT DISTINCT e.currency FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
      WHERE e.company_id=? AND e.deleted=0 AND i.order_id=?`, [company, orderId]));
}

// 已有结算金额不能因订单改价或后续开票而换币种。
export function checkInvoiceCurrency(source: ReturnType<typeof invoiceCurrency>, currency?: string) {
  if (source.currency_issue) throw new BadRequestException(source.currency_issue);
  if (currency && source.invoice_currency && currency !== source.invoice_currency)
    throw new BadRequestException(`出口发票币种为 ${source.invoice_currency}，与结算币种 ${currency} 不同，请先核对。`);
}
