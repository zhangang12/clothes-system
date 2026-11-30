import { UserRole } from '@i9/types';
import { canRead, DocumentKind, InternalUser } from './company-document';

const factory = ' LEFT JOIN factory f ON f.id=d.factory_id';
const order = ' LEFT JOIN order_main o ON o.id=d.order_id AND o.deleted=0';
const customerJoin = (alias: string, id: string) => ' LEFT JOIN customer ' + alias + ' ON ' + alias + '.id=' + id;
const nonBlank = (value: string) => "NULLIF(TRIM(" + value + "),'')";

// 预付和付款申请没有自己的币种字段。只有全部已登记来源都能提供相同币种时，才可给金额标注币种。
function consistentCurrency(sources: [string,string][]) {
  const unit = 'COALESCE(' + sources.map(([,currency]) => currency).join(',') + ')';
  const checked = sources.map(([id,currency]) => `(${id} IS NULL OR ${currency}=${unit})`);
  return `CASE WHEN ${checked.join(' AND ')} THEN ${unit} END`;
}

function groupedCurrency(lines: string) {
  return ` LEFT JOIN (
    SELECT docId,CASE WHEN COUNT(unit)=COUNT(*) AND COUNT(DISTINCT unit)=1 THEN MIN(unit) END currency
    FROM (${lines}) linked GROUP BY docId
  ) units ON units.docId=d.id`;
}

function matchedReconciliation(rec: string, contract: string) {
  return `(CASE WHEN ${rec}.contract_id IS NULL OR ${contract}.currency=${rec}.currency THEN ${rec}.currency END)`;
}

const prepaymentCurrencies = groupedCurrency(`SELECT l.prepayment_id docId,c.currency unit
  FROM prepayment_contract l LEFT JOIN contract c ON c.id=l.contract_id AND c.deleted=0`);
const paymentCurrencies = groupedCurrency(`SELECT l.pr_id docId,${matchedReconciliation('r','c')} unit
  FROM payment_request_line l LEFT JOIN reconciliation r ON r.id=l.reconcile_id AND r.deleted=0
  LEFT JOIN contract c ON c.id=r.contract_id AND c.deleted=0
  WHERE l.deleted=0 AND l.line_status<>'REJECTED' AND (l.line_type<>'CONTRACT' OR l.reconcile_id IS NOT NULL)`);

// 金额为报价人民币合计和折算后的结算金额时，币种也是人民币。
export function canViewAmounts(actor: InternalUser) {
  return ![UserRole.PATTERNMAKER, UserRole.SAMPLE_MAKER].includes(actor.role);
}

export function reviewContext(kind: DocumentKind, actor: InternalUser, visible: number[] | null) {
  const ids = visible?.map(Number).filter(Number.isSafeInteger).join(',') || '0';
  function customerName(id: string, name: string) {
    // 无客户编号的旧快照无法核验授权，只有拥有全部客户权限的账号可见。
    return visible === null ? name : `CASE WHEN ${id} IN (${ids}) THEN ${name} END`;
  }
  const context = {
    joins: '', party: 'NULL', partyLabel: "'往来单位'", style: 'NULL', po: 'NULL', currency: 'NULL',
    date: 'd.created_at', dateLabel: "'建单日期'", filter: '1=1',
  };
  function date(field: string, label: string) {
    context.date = `COALESCE(d.${field},d.created_at)`;
    context.dateLabel = `IF(d.${field} IS NULL,'建单日期','${label}')`;
  }
  const canSeeOrder = canRead('order_main',actor);
  if (['sample_garment','quotation','order_main'].includes(kind)) {
    context.joins = customerJoin('cm','d.customer_id') + customerJoin('cb','d.buyer_id');
    const middleman = customerName('d.customer_id', `COALESCE(${nonBlank('d.middleman_name')},cm.name)`);
    const buyer = customerName('d.buyer_id', `COALESCE(${nonBlank('d.buyer_name')},cb.name)`);
    context.party = `NULLIF(CONCAT_WS(' / ',${middleman},${buyer}),'')`;
    context.partyLabel = "'中间商 / 买家'";
    context.style = 'd.style_no';
    if (kind === 'quotation') {
      context.currency = "'CNY'";
      date('inquiry_date','询价日期');
      if (visible !== null) context.filter = `(d.customer_id IS NULL OR d.customer_id IN (${ids})) AND (d.buyer_id IS NULL OR d.buyer_id IN (${ids}))`;
    } else {
      date('make_date','制单日期');
      if (kind === 'order_main') {
        context.joins += factory;
        context.party = `NULLIF(CONCAT_WS(' / ',${middleman},${buyer},CONCAT('生产工厂 ',f.name)),'')`;
        context.partyLabel = "IF(f.name IS NULL,'中间商 / 买家','往来单位')";
        context.po = 'd.customer_po';
        context.currency = 'd.currency';
      }
      if (kind === 'sample_garment' && actor.role === UserRole.PATTERNMAKER) {
        context.filter = '(d.patternmaker_id IS NULL OR d.patternmaker_id=' + Number(actor.id) + ')';
      }
    }
  } else if (['contract','reconciliation','prepayment','payment_request'].includes(kind)) {
    context.joins = factory;
    context.party = 'f.name';
    context.partyLabel = "'工厂'";
    if (kind === 'contract') {
      context.style = 'd.style_nos';
      if (canSeeOrder) {
        context.joins += order;
        context.po = 'o.customer_po';
        context.style = `COALESCE(${nonBlank(context.style)},o.style_no)`;
      }
      context.currency = 'd.currency';
      date('sign_date','签订日期');
    } else if (kind === 'reconciliation') {
      context.party = 'COALESCE(f.name,d.patternmaker_name)';
      context.partyLabel = "IF(f.name IS NULL AND d.patternmaker_name IS NOT NULL,'制版师','工厂')";
      context.style = 'd.style_no';
      context.currency = 'd.currency';
    } else {
      context.style = kind === 'prepayment' ? 'd.style_no' : 'd.related_style_no';
      if (kind === 'prepayment') date('pay_date','付款日期');
      else date('submitted_at','申请日期');
      if (canViewAmounts(actor)) {
        context.joins += ' LEFT JOIN contract c ON c.id=d.contract_id AND c.deleted=0';
        const sources: [string,string][] = [['d.contract_id','c.currency'],['units.docId','units.currency']];
        if (kind === 'prepayment') {
          context.joins += prepaymentCurrencies;
        } else {
          context.joins += ` LEFT JOIN reconciliation r ON r.id=d.reconcile_id AND r.deleted=0
            LEFT JOIN contract rc ON rc.id=r.contract_id AND rc.deleted=0` + paymentCurrencies;
          sources.push(['d.reconcile_id',matchedReconciliation('r','rc')]);
        }
        context.currency = consistentCurrency(sources);
      }
    }
  } else if (kind === 'settlement') {
    context.joins = order + customerJoin('cm','o.customer_id');
    context.party = customerName('o.customer_id', `COALESCE(${nonBlank('d.customer_name')},${nonBlank('o.middleman_name')},cm.name)`);
    context.partyLabel = "'客户'";
    context.style = 'd.style_no';
    context.po = canSeeOrder ? 'o.customer_po' : 'NULL';
    context.currency = "'CNY'";
  } else {
    context.joins = customerJoin('cm','d.customer_id');
    context.partyLabel = "'客户'";
    if (kind === 'export_invoice') {
      context.party = customerName('d.customer_id',`COALESCE(${nonBlank('d.customer_name')},cm.name)`);
      context.currency = 'd.currency';
      date('invoice_date','开票日期');
      context.joins += ` LEFT JOIN (
        SELECT i.invoice_id,GROUP_CONCAT(DISTINCT NULLIF(i.style_no,'') ORDER BY i.style_no SEPARATOR '、') styles
          ${canSeeOrder ? ",GROUP_CONCAT(DISTINCT NULLIF(o.customer_po,'') ORDER BY o.customer_po SEPARATOR '、') pos" : ''}
        FROM export_invoice_item i ${canSeeOrder ? 'LEFT JOIN order_main o ON o.id=i.order_id AND o.deleted=0' : ''} GROUP BY i.invoice_id
      ) il ON il.invoice_id=d.id`;
      context.style = 'il.styles';
      context.po = canSeeOrder ? 'il.pos' : 'NULL';
    } else {
      context.party = customerName('d.customer_id','cm.name');
      context.po = 'd.po_nos';
      if (canSeeOrder) {
        context.joins += ` LEFT JOIN (SELECT l.doc_id,GROUP_CONCAT(DISTINCT NULLIF(o.style_no,'') ORDER BY o.style_no SEPARATOR '、') styles
          FROM customs_doc_order l JOIN order_main o ON o.id=l.order_id AND o.deleted=0 GROUP BY l.doc_id) cl ON cl.doc_id=d.id`;
        context.style = 'cl.styles';
      }
    }
  }
  return context;
}
