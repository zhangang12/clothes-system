import { DataSource } from 'typeorm';
import { companySql } from '../../common/company-scope';

export async function paymentSources(db: Pick<DataSource, 'query'>, ids: number[]) {
  if (!ids.length) return [];
  const headers = await db.query(
    `SELECT r.id,r.reconcile_no,r.type,r.sub_type,r.style_no,r.total_amount,r.currency,r.invoice_no,r.invoice_amount,r.invoice_parts,r.invoice_group,DATE_FORMAT(r.invoice_date,'%Y-%m-%d') invoice_date,r.tax_rate,r.has_invoice,f.name supplier,c.contract_no
    FROM reconciliation r LEFT JOIN contract c ON c.id=r.contract_id${companySql('c')}
    LEFT JOIN factory f ON f.id=r.factory_id WHERE r.id IN (?) AND r.deleted=0${companySql('r')} ORDER BY r.id`,
    [ids]
  );
  const allowed = headers.map((h: any) => h.id);
  if (!allowed.length) return [];
  const batches = await db.query(
    `SELECT rs.id,rs.reconcile_id,rs.shipment_id,IF(c.id IS NULL,NULL,s.ship_no) ship_no,c.id verified_contract,rs.qty,rs.amount,rs.snapshot_unit_price price,rs.item_name,
    COALESCE(NULLIF(rs.style_no,''),NULLIF(o.style_no,''),NULLIF(c.style_nos,''),r.style_no) style_no,c.contract_no
    FROM reconciliation_shipment rs JOIN reconciliation r ON r.id=rs.reconcile_id
    LEFT JOIN contract_shipment s ON s.id=rs.shipment_id
    LEFT JOIN contract c ON c.id=COALESCE(s.contract_id,rs.contract_id,r.contract_id)${companySql('c')}
    LEFT JOIN order_main o ON o.id=c.order_id${companySql('o')}
    WHERE rs.reconcile_id IN (?) ORDER BY rs.id`,
    [allowed]
  );
  const shipIds = batches.filter((b: any) => b.verified_contract && b.shipment_id).map((b: any) => b.shipment_id);
  const items = shipIds.length
    ? await db.query(
        `SELECT i.shipment_id,i.item_name,i.qty,i.unit_price price,i.amount,cm.color,cm.qty ordered,cm.style_no
    FROM contract_shipment_item i JOIN contract_shipment s ON s.id=i.shipment_id JOIN contract c ON c.id=s.contract_id${companySql('c')}
    LEFT JOIN contract_material cm ON cm.id=i.material_id AND cm.contract_id=c.id WHERE i.shipment_id IN (?) ORDER BY i.id`,
        [shipIds]
      )
    : [];
  const extras = await db.query(
    'SELECT reconcile_id,expense_name item_name,style_no,amount,qty,unit_price price FROM reconciliation_expense_item WHERE reconcile_id IN (?) ORDER BY id',
    [allowed]
  );
  const laborIds = headers.filter((r: any) => r.type === 'LABOR').map((r: any) => r.id);
  const labor = laborIds.length
    ? await db.query(
        'SELECT reconcile_id,style_no,piece_count qty,labor_unit_price price,labor_amount amount,sample_no FROM reconciliation_labor_item WHERE reconcile_id IN (?) ORDER BY id',
        [laborIds]
      )
    : [];
  const printedInvoices = new Set<string>();
  const groups = headers.map((h: any) => {
    const rows: any[] = [];
    const push = (source: any) => {
      const taxRate = h.sub_type === 'CASH_NO_INVOICE' ? 0 : h.tax_rate == null ? null : Number(h.tax_rate);
      rows.push({
        ...source,
        extax: source.amount == null || taxRate == null ? null : Number(source.amount) / (1 + taxRate / 100),
      });
    };
    for (const b of batches.filter((x: any) => String(x.reconcile_id) === String(h.id))) {
      const detail = items.filter((x: any) => String(x.shipment_id) === String(b.shipment_id));
      const exact =
        detail.length > 0 &&
        batches.filter((x: any) => String(x.shipment_id) === String(b.shipment_id)).length === 1 &&
        detail.every((x: any) => x.amount != null) &&
        ['qty', 'amount'].every(
          (key) => Math.abs(detail.reduce((s: number, x: any) => s + Number(x[key]), 0) - Number(b[key])) < 0.0001
        );
      if (exact)
        for (const item of detail)
          push({ ...item, style_no: item.style_no || b.style_no, contract_no: b.contract_no, ship_no: b.ship_no });
      else push({ ...b, remark: detail.length ? '批次与明细不完全吻合，按对账快照列示' : '按对账批次快照列示' });
    }
    for (const item of labor.filter((x: any) => String(x.reconcile_id) === String(h.id)))
      push({ ...item, item_name: '样衣加工费', remark: item.sample_no || '工时对账明细' });
    for (const e of extras.filter((x: any) => String(x.reconcile_id) === String(h.id)))
      push({ ...e, style_no: e.style_no || h.style_no, remark: Number(e.amount) < 0 ? '扣款' : '费用' });
    const remainder = Number(h.total_amount) - rows.reduce((s, x) => s + Number(x.amount || 0), 0);
    if (Math.abs(remainder) >= 0.0001)
      push({
        item_name: '缺少逐行依据 · 待核',
        style_no: h.style_no,
        amount: remainder,
        remark: '来源总额与已列明细的差额',
      });
    const shared = h.invoice_group && h.invoice_no;
    const repeated_invoice = shared && printedInvoices.has(h.invoice_group);
    if (shared) printedInvoices.add(h.invoice_group);
    const net = rows.every((row) => row.extax != null) ? rows.reduce((s, row) => s + row.extax, 0) : null;
    return { ...h, rows, net, repeated_invoice };
  });
  return groups;
}
