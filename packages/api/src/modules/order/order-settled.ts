import { invoiceCollection } from '@i9/types';
import {offsetSql} from '../invoice/domestic-offset';
import { confirmedFeeSql } from '../invoice/receipt-fees';
import { companySql, currentCompanyId } from '../../common/company-scope';
import { financePair } from '../settlement/settlement-access';

/**
 * #76 订单「已结清」（qiao 第 7 步：「收款齐全，核算成本后此订单完结」；方案 F，老板 10-07 开工）。
 *
 * 口径：挂在这张订单上的出口发票（未删）**张张收齐**（累计收汇加已确认的本公司扣费 ≥ 发票金额 −0.01），且这张订单的结算单（未删）
 * **全部已确认**；两样都至少要有一张。满足就打上 settled_at（已打过的保留原时间），不满足就清掉——
 * 删一笔收汇、红冲重开结算单、新建一张草稿结算单，都会让它回到「未结清」。
 * 不动 order_main.status：「已完成」仍是工厂对账确认后打上的那个意思。
 *
 * 用原生 SQL、只依赖 query()：发票、结算两个模块在各自事务里调，传 EntityManager；事务外传 DataSource。
 */
export interface QueryRunnerLike { query(sql: string, params?: any[]): Promise<any> }

export interface SettledState { orderId: number; settled: boolean }

export async function recomputeOrderSettled(db: QueryRunnerLike, orderIds: Array<number | string | null | undefined>): Promise<SettledState[]> {
  const ids = [...new Set(orderIds.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))];
  if (!ids.length) return [];
  // 仅由达泰出口发票上直接挂接的滔远原订单参与回写。不能用款号、客户等文本扩展范围。
  const company = currentCompanyId();
  const [exportId, costId] = company ? financePair(await db.query('SELECT id,name FROM company_profile WHERE deleted=0') ?? []) : [];
  const paired = company === exportId && Number.isSafeInteger(costId) && costId > 0;
  const linkedCompany = (alias: string) => paired
    ? `(${alias}.company_id=e.company_id OR ${alias}.company_id=${costId})`
    : `${alias}.company_id=e.company_id`;
  const incorrectScope = paired
    ? " OR (so.company_id<>e.company_id AND (st.settlement_scope<>'CROSS_COMPANY' OR NOT(st.cost_company_id <=> so.company_id)))"
    : '';
  // 同一票所有款的结算都确认后才能完结。一款重开时，重新检查同票其它款。
  const peers:any[] = await db.query(`SELECT DISTINCT sib.order_id,o.company_id FROM export_invoice_item src
     JOIN export_invoice e ON e.id=src.invoice_id AND e.deleted=0${companySql('e')}
     JOIN export_invoice_item sib ON sib.invoice_id=e.id
     JOIN order_main o ON o.id=sib.order_id AND ${linkedCompany('o')} AND o.deleted=0
     WHERE src.order_id IN (?)`,[ids]) ?? [];
  const foreignIds = new Set(peers.filter(r => paired && +r.company_id === costId).map(r => +r.order_id));
  const domesticPeers:any[]=await db.query(`SELECT DISTINCT sib.order_id FROM domestic_invoice_order src
    JOIN domestic_invoice b ON b.id=src.invoice_id${companySql('b')}
    JOIN domestic_invoice_order sib ON sib.invoice_id=b.id
    JOIN order_main o ON o.id=sib.order_id AND o.company_id=b.company_id AND o.deleted=0
    WHERE src.order_id IN (?)`,[ids])??[];
  for(const peer of [...peers,...domesticPeers])if(+peer.order_id>0&&!ids.includes(+peer.order_id))ids.push(+peer.order_id);
  const ph = ids.map(() => '?').join(',');
  const invRows: any[] = (await db.query(
    `SELECT i.order_id, e.id AS invoice_id, e.total_amount,
            COALESCE((SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id = e.id), 0) AS received,
            ${confirmedFeeSql} AS confirmed_fee,${offsetSql} AS domestic_offset,
            EXISTS(SELECT 1 FROM export_invoice_item sib
              LEFT JOIN order_main so ON so.id=sib.order_id AND so.deleted=0 AND ${linkedCompany('so')}
              WHERE sib.invoice_id=e.id AND (so.id IS NULL
                OR EXISTS(SELECT 1 FROM export_invoice_item other_item
                  JOIN export_invoice other_inv ON other_inv.id=other_item.invoice_id AND other_inv.deleted=0
                  WHERE other_item.order_id=so.id AND NOT(other_inv.company_id <=> e.company_id))
                OR EXISTS(SELECT 1 FROM settlement other_st WHERE other_st.order_id=so.id AND other_st.deleted=0
                  AND NOT(other_st.company_id <=> e.company_id))
                OR EXISTS(SELECT 1 FROM domestic_invoice_order old_item JOIN domestic_invoice old_inv ON old_inv.id=old_item.invoice_id
                  WHERE old_item.order_id=so.id AND NOT(old_inv.company_id <=> e.company_id))
                OR NOT EXISTS(SELECT 1 FROM settlement st WHERE st.company_id=e.company_id AND st.order_id=so.id AND st.deleted=0)
                OR EXISTS(SELECT 1 FROM settlement st WHERE st.company_id=e.company_id AND st.order_id=so.id AND st.deleted=0 AND (st.status<>'CONFIRMED' OR st.needs_recalc=1${incorrectScope}))
              )) AS pending_style
       FROM export_invoice_item i
       JOIN export_invoice e ON e.id = i.invoice_id AND e.deleted = 0${companySql('e')}
      WHERE i.order_id IN (${ph})`, ids)) ?? [];
  const stRows: any[] = (await db.query(
    `SELECT order_id, COUNT(*) AS n, SUM(status = 'CONFIRMED' AND needs_recalc=0) AS confirmed
       FROM settlement WHERE deleted = 0${companySql()} AND order_id IN (${ph}) GROUP BY order_id`, ids)) ?? [];

  const domestic:any[] = await db.query(`SELECT l.order_id,b.id,b.amount,
     EXISTS(SELECT 1 FROM domestic_invoice_order sib
       LEFT JOIN order_main so ON so.id=sib.order_id AND so.company_id=b.company_id AND so.deleted=0
       WHERE sib.invoice_id=b.id AND (so.id IS NULL
          OR NOT EXISTS(SELECT 1 FROM settlement st WHERE st.company_id=b.company_id AND st.order_id=so.id AND st.deleted=0)
          OR EXISTS(SELECT 1 FROM settlement st WHERE st.company_id=b.company_id AND st.order_id=so.id AND st.deleted=0
             AND (st.status<>'CONFIRMED' OR st.needs_recalc=1)))) AS pending_style,
     COALESCE((SELECT SUM(dr.amount) FROM domestic_receipt dr WHERE dr.invoice_id=b.id AND dr.company_id=b.company_id AND dr.voided_at IS NULL),0) AS paid
     FROM domestic_invoice_order l JOIN domestic_invoice b ON b.id=l.invoice_id${companySql('b')}
     WHERE l.order_id IN (?)`,[ids]) ?? [];
  const out: SettledState[] = ids.map((id) => {
    const invs = invRows.filter((r) => Number(r.order_id) === id);
    const local=domestic.filter(r=>+r.order_id===id);
    const invoiceOk = (invs.length > 0||local.length>0) && local.every(r=>!+r.pending_style && +r.paid===+r.amount)
      && invs.every(r=>!+r.pending_style&&invoiceCollection(+r.total_amount,+r.received,+r.confirmed_fee||0,+r.domestic_offset||0).settled);
    const st = stRows.find((r) => Number(r.order_id) === id);
    const settleOk = !!st && Number(st.n) > 0 && Number(st.confirmed) === Number(st.n);
    return { orderId: id, settled: invoiceOk && settleOk };
  });
  const local = out.filter(s => !foreignIds.has(s.orderId));
  const on = local.filter((s) => s.settled).map((s) => s.orderId);
  const off = local.filter((s) => !s.settled).map((s) => s.orderId);
  if (on.length) {
    await db.query(`UPDATE order_main SET settled_at = NOW() WHERE settled_at IS NULL${companySql()} AND id IN (${on.map(() => '?').join(',')})`, on);
  }
  if (off.length) {
    await db.query(`UPDATE order_main SET settled_at = NULL WHERE settled_at IS NOT NULL${companySql()} AND id IN (${off.map(() => '?').join(',')})`, off);
  }
  for (const settled of [true, false]) {
    const selected = out.filter(s => s.settled === settled && foreignIds.has(s.orderId)).map(s => s.orderId);
    if (!selected.length) continue;
    await db.query(`UPDATE order_main o SET settled_at = ${settled ? 'NOW()' : 'NULL'}
      WHERE o.company_id=? AND o.deleted=0 AND o.id IN (?) AND o.settled_at IS ${settled ? '' : 'NOT '}NULL
        AND EXISTS(SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
          WHERE i.order_id=o.id AND e.deleted=0 AND e.company_id=?)`, [costId, selected, exportId]);
  }
  return out;
}

/** 某张出口发票涉及的订单（款项行上挂的） */
export async function ordersOfInvoice(db: QueryRunnerLike, invoiceId: number): Promise<number[]> {
  const rows: any[] = (await db.query(
    'SELECT DISTINCT order_id FROM export_invoice_item WHERE invoice_id = ? AND order_id IS NOT NULL', [invoiceId])) ?? [];
  return rows.map((r) => Number(r.order_id)).filter((x) => x > 0);
}
