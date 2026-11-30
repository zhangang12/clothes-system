import { RECONCILE_SUBTYPE_LABEL } from '@i9/types';
import { EntityManager } from 'typeorm';
import { canRead, DocRef, DocumentKind, InternalUser } from './company-document';
import { canViewAmounts } from './company-document-context';

type Field = { label: string; sql: string; money?: true; names?: Record<string,string> };
type Fact = { label: string; value: string };
const field = (label: string, column: string, names?: Record<string,string>): Field => ({ label,sql:'d.' + column,names });
const day = (label: string, column: string): Field => ({ label,sql:`DATE_FORMAT(d.${column},'%Y-%m-%d')` });
const money = (label: string, sql: string): Field => ({label,sql,money:true});
const numbers = new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:4});
const payable = 'COALESCE(d.actual_pay,d.amount-COALESCE(d.prepay_offset,0))';

const fields: Record<DocumentKind,Field[]> = {
  sample_garment: [
    field('样衣类别','categories'),field('尺码','sample_size'),field('样衣数量','sample_qty'),
    field('制版师','patternmaker_name'),field('原单制单人员','maker'),day('寄样日期','ship_sample_date'),
    field('寄料单号','material_ship_no'),field('回寄单号','return_no'),
  ],
  quotation: [
    field('关联样衣号','sample_no'),field('报价数量','quote_qty'),field('业务员','salesperson'),
    field('报价币种','currency'),field('价格条款','price_terms'),field('贸易国家','trade_country'),
  ],
  order_main: [
    field('款名','style_name'),field('订单数量','qty_total'),day('交货日期','delivery_date'),
    field('业务员','salesperson'),field('外部单号','external_no'),
  ],
  contract: [
    field('合同类型','type',{MATERIAL:'材料合同',PROCESS:'加工合同',SUPPLEMENT:'补料合同'}),
    field('盖章方式','stamp_mode',{ESEAL:'电子盖章',PAPER:'纸质盖章'}),day('盖章日期','stamped_at'),
    field('签订地点','sign_place'),day('交货期限','delivery_deadline'),day('账期截止日','due_date'),
  ],
  reconciliation: [
    field('对账类型','type',{CONTRACT:'合同对账',NO_CONTRACT:'无合同对账',LABOR:'打样工时对账'}),
    field('费用类别','sub_type',RECONCILE_SUBTYPE_LABEL),field('对账期间','period'),field('发票号码','invoice_no'),
    money('发票金额','d.invoice_amount'),day('确认日期','confirmed_at'),
  ],
  prepayment: [
    money('已冲抵金额','d.used_amount'),money('预付余额','d.balance'),field('发票号码','invoice_no'),
    day('分摊确认日期','allocated_at'),
  ],
  payment_request: [
    field('申请类型','type',{CONTRACT:'合同付款',NO_CONTRACT:'无合同付款'}),
    money('预付款冲抵','d.prepay_offset'),money('应付总额',payable),
    field('申请单发票号','invoice_no'),day('付款到期日','due_date'),day('水单上传日期','slip_uploaded_at'),
  ],
  settlement: [
    field('款名','style_name'),field('订单数量','order_qty'),field('已发货数量','shipped_qty'),
    money('实际收汇','d.receipt_usd'),field('退税状态','refund_status',{ESTIMATED:'预估',RECEIVED:'已到账'}),
    day('结算确认日期','confirmed_at'),
  ],
  export_invoice: [
    {label:'发票款项行数',sql:'(SELECT COUNT(*) FROM export_invoice_item i WHERE i.invoice_id=d.id)'},
    money('累计收汇','(SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id=d.id)'),
    {label:'最近收汇日期',sql:"(SELECT DATE_FORMAT(MAX(r.receipt_date),'%Y-%m-%d') FROM invoice_receipt r WHERE r.invoice_id=d.id)"},
  ],
  customs_doc: [
    field('总件数','total_qty'),
    {label:'关联订单数',sql:'(SELECT COUNT(*) FROM customs_doc_order l WHERE l.doc_id=d.id)'},
  ],
};

function asFact(field: Field, value: unknown, currency: string | null): Fact[] {
  if (value == null || String(value).trim() === '') return [];
  let display = String(value).trim();
  if (field.money) display = [currency,numbers.format(Number(value))].filter(Boolean).join(' ');
  else if (field.names) display = field.names[display] || display;
  return [{label:field.label,value:display}];
}

// 只读取当前原单中业务可核实的字段。客户名称在清单查询处已按授权处理；银行账号、快照原文均不进入字段返回值。
export async function readDocumentFacts(manager: EntityManager, ref: DocRef, actor: InternalUser, currency: string | null): Promise<Fact[]> {
  const showMoney = canViewAmounts(actor);
  const allowed = fields[ref.kind].filter(f => showMoney || !f.money);
  if (ref.kind === 'payment_request') {
    if (showMoney) {
      // 与历史合同余额同口径：有付款流水优先使用流水，已付清的早期单据才回退到单头。
      allowed.push(money('累计已付金额',`COALESCE((SELECT SUM(t.amount) FROM payment_record t WHERE t.pr_id=d.id),
        NULLIF(d.paid_total,0),IF(d.approval_status='PAID',${payable},0))`));
    }
    allowed.push(
      {label:'最近付款日期',sql:"(SELECT DATE_FORMAT(MAX(t.pay_date),'%Y-%m-%d') FROM payment_record t WHERE t.pr_id=d.id)"},
      {label:'付款明细发票号',sql:`(SELECT GROUP_CONCAT(DISTINCT NULLIF(l.invoice_no,'') ORDER BY l.invoice_no SEPARATOR '、')
        FROM payment_request_line l WHERE l.pr_id=d.id AND l.deleted=0 AND l.line_status<>'REJECTED')`},
    );
    if (canRead('reconciliation',actor)) {
      allowed.push({label:'对账单发票号',sql:`(SELECT GROUP_CONCAT(DISTINCT NULLIF(r.invoice_no,'') ORDER BY r.invoice_no SEPARATOR '、')
        FROM reconciliation r WHERE r.deleted=0 AND (r.id=d.reconcile_id OR r.id IN
          (SELECT l.reconcile_id FROM payment_request_line l WHERE l.pr_id=d.id AND l.deleted=0 AND l.line_status<>'REJECTED')))`});
    }
  }
  // 结算单头为折算人民币，实际收汇保留原单币种。
  const columns = allowed.map((f,i) => f.sql + ' f' + i);
  if (ref.kind === 'settlement') columns.push('d.currency receiptCurrency');
  const [row] = await manager.query(`SELECT ${columns.join(',')} FROM ${ref.kind} d WHERE d.id=?`,[ref.id]);
  return row ? allowed.flatMap((f,i) => asFact(f,row['f'+i],ref.kind === 'settlement' ? row.receiptCurrency : currency)) : [];
}
