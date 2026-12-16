import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { balanceSql } from '../invoice/domestic-offset';
import type { Settlement } from './settlement.entity';
import { currentCompanyId } from '../../common/company-scope';
import { checkInvoiceCurrency, invoiceCurrency } from './settlement-currency';

type Reader=Pick<EntityManager,'query'>;
// 只判断本单的客户和当前主体，不查询另一公司的业务数据。
export async function checkRia(db:Reader,orderId:number,scope:string,costId?:number|null) {
  const company=currentCompanyId();
  if(!company)return;
  const [row]=await db.query(`SELECT p.name AS exporter,
       cost.name AS cost_name
    FROM order_main o JOIN company_profile p ON p.id=o.company_id
    LEFT JOIN company_profile cost ON cost.id=? AND cost.deleted=0
    LEFT JOIN customer c ON c.id=o.customer_id AND c.deleted=0
    WHERE o.id=? AND o.company_id=? AND o.deleted=0 AND
      (UPPER(CONCAT_WS(' ',o.middleman_name,o.buyer_name,c.name,c.legal_name)) REGEXP '(^|[^A-Z])RIACHUELO([^A-Z]|$)'
      OR EXISTS(SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id AND e.company_id=o.company_id
        WHERE i.order_id=o.id AND e.deleted=0 AND UPPER(e.customer_name) REGEXP '(^|[^A-Z])RIACHUELO([^A-Z]|$)'))`,[costId||null,orderId,company]);
  if(row&&(scope!=='CROSS_COMPANY'||row.exporter!=='南京达泰服装有限公司'||row.cost_name!=='江苏滔远体育户外用品有限公司'))
    throw new BadRequestException('RIACHUELO 请在南京达泰选择跨公司合并，成本主体选江苏滔远。原单归属有误时请先核对公司主体。');
}

// 财务可以先保存草稿，缺少凭证时不允许将草稿确认为已结算。
export async function checkSettlementEvidence(db:Reader,s:Settlement) {
  if(!s.company_id||!currentCompanyId())return;
  await checkRia(db,s.order_id,s.settlement_scope,s.cost_company_id);
  if(+s.needs_recalc || !(+s.goods_amount_tax>0) || +s.unpaid_count>0)
    throw new BadRequestException('请先补齐已付款成本并重新同步，核清未付对账单后再确认。');
  const docs=await db.query(`SELECT e.invoice_no,e.currency,${balanceSql} remaining,
    EXISTS(SELECT 1 FROM invoice_receipt r WHERE r.invoice_id=e.id AND
      (r.receipt_date IS NULL OR COALESCE(r.exchange_rate,0)<=0 OR
       (e.currency<>'CNY' AND (r.conversion_date IS NULL OR COALESCE(r.conversion_rate,0)<=0 OR
        COALESCE(r.conversion_amount,0)<r.amount OR r.available_cny IS NULL)))) missing
    FROM export_invoice e WHERE e.company_id=? AND e.deleted=0
    AND EXISTS(SELECT 1 FROM export_invoice_item i WHERE i.invoice_id=e.id AND i.order_id=?)`,[s.company_id,s.order_id]);
  if (s.settlement_scope === 'CROSS_COMPANY') checkInvoiceCurrency(invoiceCurrency(docs), s.currency);
  const issue=docs.find(d=>+d.remaining>0.01||+d.missing);
  if(issue)throw new BadRequestException(issue.invoice_no+' 请先核清应收余额，补齐银行收款、结汇日期、金额、汇率和实际可用人民币。');
}
