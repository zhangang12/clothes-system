import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { DataSource, QueryRunner } from 'typeorm';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { PortalService } from '../src/modules/portal/portal.service';
import { Contract } from '../src/modules/contract/contract.entity';
import { ContractPortalLog } from '../src/modules/contract/contract-portal-log.entity';
import { Reconciliation } from '../src/modules/reconciliation/reconciliation.entity';
import { withCompany } from '../src/common/company-scope';
import { FileService } from '../src/common/services/file.service';
import { attachSupplierInvoices } from '../src/modules/payment/supplier-invoice-view';

describe('#201 供应商在已开票的原对账单补传（MySQL 回滚事务）', () => {
  const db = new DataSource({
    type: 'mysql', host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 3306),
    username: process.env.DB_USER ?? 'i9test', password: process.env.DB_PASS ?? 'i9test123',
    database: process.env.DB_NAME ?? 'i9_test', entities: [Contract, ContractPortalLog, Reconciliation],
  });
  const code = () => randomUUID().slice(0, 18);
  let tx: QueryRunner, dir: string, files: FileService, portal: PortalService;
  let company: number, factory: number;
  const insert = async (sql: string, params: unknown[]) => Number((await tx.query(sql, params)).insertId);
  const attachment = (invoice_url: string) => ({ invoice_no: 'INV-201', invoice_url });
  const contract = () => insert("INSERT INTO contract(contract_no,company_id,factory_id,type,total_amount,created_by,portal_status) VALUES (?,?,?,'MATERIAL',100,1,'COMPLETED')", [code(), company, factory]);
  const rec = (cid: number, group: string | null = null) => insert("INSERT INTO reconciliation(reconcile_no,type,contract_id,company_id,factory_id,total_amount,created_by,status,invoice_no,invoice_group) VALUES (?,'CONTRACT',?,?,?,100,1,'CONFIRMED','INV-201',?)", [code(), cid, company, factory, group]);
  function upload() {
    const name = randomUUID() + '.png';
    const path = join(dir, name);
    writeFileSync(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64'));
    return files.storeSupplierInvoice({ path, filename: name } as Express.Multer.File, company, factory);
  }

  async function makePortal(transaction: DataSource['transaction']) {
    const module = await Test.createTestingModule({ providers: [
      PortalService, { provide: DataSource, useValue: { transaction } },
      { provide: FileService, useValue: files },
    ] }).useMocker(() => ({})).compile();
    return module.get(PortalService);
  }

  beforeAll(async () => { await db.initialize(); });
  beforeEach(async () => {
    tx = db.createQueryRunner();
    await tx.connect();
    await tx.startTransaction();
    dir = mkdtempSync(join(tmpdir(), 'i9-invoice-201-'));
    files = new FileService(new ConfigService({ UPLOAD_ROOT: dir }), db);
    portal = await makePortal(tx.manager.transaction.bind(tx.manager));
    company = await insert('INSERT INTO company_profile(name) VALUES (?)', [code()]);
    factory = await insert('INSERT INTO factory(factory_no,name) VALUES (?,?)', [code(), code()]);
  });
  afterEach(async () => { if (tx.isTransactionActive) await tx.rollbackTransaction(); await tx.release(); rmSync(dir, { recursive: true, force: true }); });
  afterAll(async () => { if (db.isInitialized) await db.destroy(); });

  it.each([false, true])('已完成合同和合并开票（合并 %s）补传只改原件，重试幂等，付款能按顺序取得全部文件', async merge => {
    const cid = await contract(), group = merge ? code() : null;
    const source = await rec(cid, group);
    const target = merge ? await rec(await contract(), group) : source;
    const pid = await insert("INSERT INTO payment_request(pr_no,type,company_id,factory_id,reconcile_id,amount,paid_total,approval_status,created_by) VALUES (?,'CONTRACT',?,?,?,?,20,'APPROVED',1)", [code(), company, factory, merge ? null : source, merge ? 200 : 100]);
    if (merge) for (const [index, rid] of [source, target].entries()) {
      await insert("INSERT INTO payment_request_line(pr_id,line_no,line_type,reconcile_id,amount,created_by,line_status) VALUES (?,?,'RECONCILE',?,100,1,'APPROVED')", [pid, index + 1, rid]);
    }
    const payment = () => tx.query('SELECT id,amount,paid_total,approval_status FROM payment_request WHERE factory_id=? ORDER BY id', [factory]);
    const originalPayment = await payment();
    const urls = Array.from({ length: merge ? 6 : 1 }, () => upload());
    const url = urls.join(',');
    if (merge) expect(url.length).toBeGreaterThan(500);
    await portal.supplementInvoice(cid, source, 'supplier-test', factory, attachment(url));
    await portal.supplementInvoice(cid, source, 'supplier-test', factory, attachment(url));
    expect(await payment()).toEqual(originalPayment);
    expect(Number((await tx.query("SELECT COUNT(*) n FROM contract_portal_log WHERE contract_id=? AND action='INVOICE_FILE'", [cid]))[0].n)).toBe(1);
    const rows = await tx.query('SELECT invoice_no,invoice_url FROM reconciliation WHERE id IN (?,?)', [source, target]);
    expect(rows).toHaveLength(merge ? 2 : 1);
    expect(rows.every((r: any) => r.invoice_no === 'INV-201' && r.invoice_url === url)).toBe(true);
    const requests: any[] = [{ id: pid }];
    await withCompany(company, () => attachSupplierInvoices(tx.manager as unknown as DataSource, requests));
    expect(requests[0]).toMatchObject({ supplier_invoice_status: '有原件', supplier_file_count: urls.length });
    expect(requests[0].supplier_invoices[0].files).toEqual(urls);
    await expect(portal.supplementInvoice(cid, source, 'supplier-test', factory, attachment(upload()))).rejects.toThrow('已有原件');
  });

  it('同时从同一组合并开票的两张合同补传不同原件，保留最先提交的一份', async () => {
    const ids = [await contract(), await contract()], group = code();
    const rids = [await rec(ids[0], group), await rec(ids[1], group)];
    const urls = [upload(), upload()];
    const shared = await makePortal(db.transaction.bind(db));
    await tx.commitTransaction();
    try {
      const outcomes = await Promise.allSettled(ids.map((id, i) =>
        shared.supplementInvoice(id, rids[i], 'supplier-test', factory, attachment(urls[i]))));
      expect(outcomes.filter(o => o.status === 'fulfilled')).toHaveLength(1);
      const error = outcomes.find(o => o.status === 'rejected') as PromiseRejectedResult;
      expect(error.reason.message).toContain('已有原件');
      const winner = urls[outcomes.findIndex(o => o.status === 'fulfilled')];
      const rows = await db.query('SELECT invoice_url FROM reconciliation WHERE id IN (?,?)', rids);
      expect(rows.map((r: any) => r.invoice_url)).toEqual([winner, winner]);
      expect(Number((await db.query("SELECT COUNT(*) n FROM contract_portal_log WHERE contract_id IN (?,?) AND action='INVOICE_FILE'", ids))[0].n)).toBe(1);
    } finally {
      await db.transaction(async manager => {
        await manager.query('DELETE FROM contract_portal_log WHERE contract_id IN (?,?)', ids);
        await manager.query('DELETE FROM reconciliation WHERE id IN (?,?)', rids);
        await manager.query('DELETE FROM contract WHERE id IN (?,?)', ids);
        await manager.query('DELETE FROM factory WHERE id=?', [factory]);
        await manager.query('DELETE FROM company_profile WHERE id=?', [company]);
      });
    }
  });

  it('校验合同、对账单、工厂、主体、附件类型与实际文件，禁止外厂补传或跨主体签名', async () => {
    const cid = await contract(), source = await rec(cid), other = await contract();
    const url = upload(), path = new URL(url, 'http://test').searchParams.get('p')!;
    await expect(portal.supplementInvoice(cid, source, 'other', factory + 1, attachment(url))).rejects.toThrow('合同不存在');
    await expect(portal.supplementInvoice(other, source, 'supplier-test', factory, attachment(url))).rejects.toThrow('本合同');
    await expect(portal.supplementInvoice(cid, source, 'supplier-test', factory, { invoice_no: 'stale', invoice_url: url })).rejects.toThrow('票号已变更');
    await expect(files.assertSupplierInvoiceSource(url, company + 1, factory)).rejects.toThrow('原件无效');
    await expect(files.assertSupplierInvoiceSource(url, company, factory + 1)).rejects.toThrow('原件无效');
    expect(await withCompany(company, () => files.issueToken(path))).toBeTruthy();
    expect(await withCompany(company + 1, () => files.issueToken(path))).toBeNull();
    await expect(portal.supplementInvoice(cid,source,'supplier-test',factory,attachment('https://example.invalid/file.pdf'))).rejects.toThrow('原件无效');
    await expect(portal.supplementInvoice(cid,source,'supplier-test',factory,attachment(url + ',/wrong-file'))).rejects.toThrow('原件无效');
    files.deleteFile(path);
    await expect(portal.supplementInvoice(cid,source,'supplier-test',factory,attachment(url))).rejects.toThrow('原件无效');
    expect((await tx.query('SELECT invoice_url FROM reconciliation WHERE id=?', [source]))[0].invoice_url).toBeNull();
  });
});
