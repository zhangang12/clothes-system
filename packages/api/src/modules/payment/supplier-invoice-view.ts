import { companySql } from '../../common/company-scope';
import { DataSource } from 'typeorm';
import { attachmentUrls, PurchaseInvoicePart } from '@i9/types';

interface InvoiceSource {
  pid: number;
  rid: number;
  reconcile_no: string;
  total_amount: string;
  currency: string;
  invoice_no: string | null;
  invoice_group: string | null;
  invoice_amount: number | null;
  invoice_parts?: PurchaseInvoicePart[];
  invoice_url: string | null;
  owner_id: number | null;
  owner_name?: string | null;
}

export async function attachSupplierInvoices(ds: DataSource, requests: any[]): Promise<void> {
  if (!requests.length) return;
  const ids = requests.map((p) => +p.id);
  const sourceRows: InvoiceSource[] = await ds.query(
    `SELECT ref.pid, r.id rid, r.reconcile_no, r.total_amount, r.currency, r.invoice_no, r.invoice_group,
            r.invoice_url, r.invoice_amount, r.invoice_parts, r.created_by owner_id
       FROM (SELECT id pid, reconcile_id rid FROM payment_request WHERE id IN (?) AND reconcile_id IS NOT NULL
             UNION SELECT pr_id pid, reconcile_id rid FROM payment_request_line
             WHERE pr_id IN (?) AND deleted = 0 AND line_status <> 'REJECTED' AND reconcile_id IS NOT NULL) ref
       JOIN reconciliation r ON r.id = ref.rid AND r.deleted = 0${companySql('r')}
       ORDER BY ref.pid, r.id`,
    [ids, ids],
  );
  const owners = [...new Set(sourceRows.map((r) => Number(r.owner_id)).filter(Boolean))];
  const users: { id: number; name: string }[] = owners.length
    ? await ds.query(
        "SELECT id, COALESCE(NULLIF(real_name,''),username) name FROM sys_user WHERE id IN (?)",
        [owners],
      )
    : [];
  const names = new Map(users.map((u) => [+u.id, u.name]));
  const byRequest = new Map<number, InvoiceSource[]>();
  for (const row of sourceRows) {
    const k = +row.pid;
    if (!byRequest.has(k)) byRequest.set(k, []);
    row.owner_name = names.get(+row.owner_id) ?? null;
    byRequest.get(k)!.push(row);
  }
  for (const request of requests) {
    const rows = byRequest.get(+request.id) ?? [];
    const groups = new Map<
      string,
      { invoice_no: string | null; invoice_amount: number | null; files: string[]; sources: InvoiceSource[] }
    >();
    const users = new Map<number, string>();
    const fileSet = new Set<string>();
    for (const row of rows) {
      if (row.owner_name) users.set(+row.owner_id, row.owner_name);
      const { invoice_parts: split, ...source } = row;
      const parts = split?.length ? split : [source];
      for (const part of parts) {
        const no = part.invoice_no?.trim() || null;
        const key = row.invoice_group ? 'group:' + row.invoice_group : no ? 'number:' + no : 'source:' + row.rid;
        if (!groups.has(key)) groups.set(key, {
          invoice_no: no, invoice_amount: row.invoice_group ? null : part.invoice_amount, files: [], sources: [],
        });
        const group = groups.get(key)!;
        group.sources.push({ ...source, invoice_no: no, invoice_amount: part.invoice_amount, invoice_url: part.invoice_url || null });
        for (const url of attachmentUrls(part.invoice_url)) {
          fileSet.add(url);
          if (!group.files.includes(url)) group.files.push(url);
        }
      }
    }
    request.supplier_invoices = [...groups.values()];
    request.supplier_file_count = fileSet.size;
    request.supplier_invoice_status = fileSet.size
      ? ([...groups.values()].some(group => group.invoice_no && !group.files.length) ? '部分原件待补' : '有原件')
      : rows.some((r) => r.invoice_no?.trim())
        ? '仅登记票号'
        : !rows.length && request.type === 'NO_CONTRACT'
          ? '不适用'
          : !rows.length && request.contract_id
            ? '直挂合同'
            : '尚未登记';
    request.related_business_names = [...users.values()];
  }
}
