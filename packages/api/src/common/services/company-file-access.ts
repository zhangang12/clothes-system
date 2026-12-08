import type { EntityManager } from 'typeorm';

export function companyFile(path: string) {
  const exp = /^private\/export-invoices\/(\d+)\/[a-f0-9-]{36}\.(?:jpe?g|png|webp|pdf|xlsx?)$/i.exec(path);
  if (exp) return { type: 'export' as const, company: Number(exp[1]), factory: null };
  const check = /^private\/check-documents\/(\d+)\/[a-f0-9-]{36}\.(?:jpe?g|png|webp|pdf|xlsx?)$/i.exec(path);
  if (check) return { type: 'check' as const, company: Number(check[1]), factory: null };
  const supplier = /^private\/supplier-invoices\/(\d+)\/(\d+)\/[a-f0-9-]{36}\.(?:jpg|png|webp|pdf)$/i.exec(path);
  return supplier ? { type: 'supplier' as const, company: Number(supplier[1]), factory: Number(supplier[2]) } : null;
}

export function storedCompanyFile(url: string) {
  const prefix = '/api/v1/uploads/file?p=';
  if (!url?.startsWith(prefix)) return null;
  try {
    const path = decodeURIComponent(url.slice(prefix.length));
    return prefix + encodeURIComponent(path) === url && companyFile(path) ? path : null;
  } catch {
    return null;
  }
}

export async function checkDocumentCompany(db: Pick<EntityManager,'query'>, url: string) {
  const [doc] = await db.query('SELECT e.company_id FROM invoice_check_document d JOIN export_invoice e ON e.id=d.invoice_id AND e.deleted=0 WHERE d.file_url=? LIMIT 1',[url]);
  return doc?.company_id == null ? null : String(doc.company_id);
}

// 下载路径永久稳定。更正过的附件随当前引用单据授权，旧路径里的公司号只用于从未更正的附件。
export async function fileGrant(manager: EntityManager, path: string, company: number | string, lock = false): Promise<string | null> {
  const file = companyFile(path);
  const companyId = Number(company);
  if (!file || !Number.isSafeInteger(companyId) || companyId <= 0) return null;
  const url = '/api/v1/uploads/file?p=' + encodeURIComponent(path);
  if (file.type === 'check') {
    const owner = await checkDocumentCompany(manager,url);
    return owner === String(companyId) ? 'doc' + owner : null;
  }
  const reference = file.type === 'export'
    ? 'SELECT id FROM export_invoice WHERE deleted=0 AND company_id=? AND source_url=?'
    : 'SELECT id FROM reconciliation WHERE deleted=0 AND company_id=? AND FIND_IN_SET(?,invoice_url)>0';
  const readLock = lock ? ' FOR SHARE' : '';
  const [row] = await manager.query(
    `SELECT revision, EXISTS(${reference}${readLock}) AS entitled FROM company_file_transfer WHERE relative_path=?${readLock}`,
    [companyId, url, path.toLowerCase()]);
  if (!row) return file.company === companyId ? '0' : null;
  return Number(row.entitled) ? String(row.revision) : null;
}
