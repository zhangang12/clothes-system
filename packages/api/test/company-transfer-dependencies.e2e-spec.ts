import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { withCompany } from '../src/common/company-scope';
import { FileService } from '../src/common/services/file.service';
import { DocRef } from '../src/modules/company/company-document';
import { applyTransferDependencies, inspectTransferDependencies, tracedOffsetDocuments } from '../src/modules/company/company-transfer-dependencies';

describe('更正主体时保留凭证和预付冲抵（MySQL 回滚事务）', () => {
  const db = new DataSource({
    type: 'mysql', host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 3306),
    database: process.env.DB_NAME ?? 'i9_test', username: process.env.DB_USER ?? 'i9test',
    password: process.env.DB_PASS ?? 'i9test123',
  });
  let runner: QueryRunner, dir: string, files: FileService, from: number, to: number;
  const code = () => randomUUID().slice(0, 18);
  const insert = async (sql: string, params: unknown[]) => Number((await runner.query(sql, params)).insertId);
  const inspect = (docs: DocRef[]) => inspectTransferDependencies(runner.manager, docs, from, to);
  const apply = (docs: DocRef[]) => applyTransferDependencies(runner.manager, docs, from, to);
  const trace = (docs: DocRef[]) => tracedOffsetDocuments(runner.manager, docs, from);
  const invoiceFile = (company: number, factory?: number) => {
    const filename = randomUUID() + '.pdf', path = join(dir, filename);
    writeFileSync(path, '%PDF-1.4\n');
    const file = { path, filename } as Express.Multer.File;
    return factory ? files.storeSupplierInvoice(file,company,factory)
      : withCompany(company, () => files.storeExportInvoice(file));
  };
  const token = (company: number, path: string) => withCompany(company, () => files.issueToken(path));
  const prep = async (used: string, company = from): Promise<DocRef> => ({ kind: 'prepayment',
    id: await insert(`INSERT INTO prepayment(factory_id,amount,used_amount,balance,pay_date,created_by,company_id)
      VALUES (1,100,?,100-?,CURRENT_DATE(),1,?)`, [used,used,company]) });
  const request = async (amount: string, status = 'APPROVED'): Promise<DocRef> => ({kind: 'payment_request',
    id: await insert(`INSERT INTO payment_request(pr_no,factory_id,amount,prepay_offset,approval_status,created_by,company_id)
      VALUES (?,1,100,?,?,1,?)`, [code(),amount,status,from]) });
  beforeAll(() => db.initialize());
  afterAll(() => db.destroy());
  beforeEach(async () => {
    runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction('SERIALIZABLE');
    dir = mkdtempSync(join(tmpdir(), 'i9-transfer-'));
    from = await insert('INSERT INTO company_profile(name) VALUES (?)', [code()]);
    to = await insert('INSERT INTO company_profile(name) VALUES (?)', [code()]);
    const transactional = { manager: runner.manager, query: runner.manager.query.bind(runner.manager) } as DataSource;
    files = new FileService(new ConfigService({UPLOAD_ROOT:dir}), transactional);
  });
  afterEach(async () => {
    await runner.rollbackTransaction();
    await runner.release();
    rmSync(dir, {recursive:true, force:true});
  });

  it('出口及供应商原件随单可读、旧链接失效，新公司可沿用或补传，回滚恢复原签名', async () => {
    const factory = 19;
    const exp = invoiceFile(from), sup = invoiceFile(from,factory);
    const id = await insert('INSERT INTO export_invoice(invoice_no,company_id,source_url,created_by) VALUES (?,?,?,1)', [code(),from,exp]);
    const rid = await insert('INSERT INTO reconciliation(reconcile_no,total_amount,company_id,invoice_url,created_by) VALUES (?,100,?,?,1)',[code(),from,sup]);
    const docs: DocRef[] = [{kind:'export_invoice',id}, {kind:'reconciliation',id:rid}];
    const paths = [exp,sup].map(url => new URL(url,'http://local').searchParams.get('p'));
    const oldTokens = await Promise.all(paths.map(path => token(from,path)));
    expect(oldTokens.every(Boolean)).toBe(true);
    expect(await token(to,paths[0])).toBeNull();
    // 单份合同读出的 MySQL BIGINT 为字符串，须与上传目录内的主体号正常匹配。
    await files.assertSupplierInvoiceSource(sup,String(from),factory,runner.manager);
    await expect(files.assertSupplierInvoiceSource(sup,String(to),factory,runner.manager)).rejects.toThrow('原件无效');
    await runner.query('SAVEPOINT correction');
    await apply(docs);
    await runner.query('UPDATE export_invoice SET company_id=? WHERE id=?', [to,id]);
    await runner.query('UPDATE reconciliation SET company_id=? WHERE id=?', [to,rid]);
    for (const [index,path] of paths.entries()) {
      expect(await files.verifyToken(path,oldTokens[index])).toBe(false);
      expect(await token(from,path)).toBeNull();
      expect(await files.verifyToken(path,await token(to,path))).toBe(true);
    }
    expect(await withCompany(to, () => files.isExportInvoiceSource(exp,runner.manager))).toBe(true);
    expect(await withCompany(from, () => files.isExportInvoiceSource(exp,runner.manager))).toBe(false);
    await files.assertSupplierInvoiceSource(sup,String(to),factory,runner.manager);
    await expect(files.assertSupplierInvoiceSource(sup,from,factory,runner.manager)).rejects.toThrow('原件无效');
    await expect(files.assertSupplierInvoiceSource(sup,to,factory+1,runner.manager)).rejects.toThrow('原件无效');
    await files.assertSupplierInvoiceSource(invoiceFile(to,factory),to,factory,runner.manager);
    expect(await withCompany(to, () => files.isExportInvoiceSource(invoiceFile(to),runner.manager))).toBe(true);
    // 同一原件在原公司仍有真实单据引用时，原公司须重新签发链接。
    await insert('INSERT INTO reconciliation(reconcile_no,total_amount,company_id,invoice_url,created_by) VALUES (?,100,?,?,1)',[code(),from,sup]);
    expect(await files.verifyToken(paths[1],await token(from,paths[1]))).toBe(true);
    expect(await files.verifyToken(paths[1],oldTokens[1])).toBe(false);
    await runner.query('ROLLBACK TO SAVEPOINT correction');
    for (const [index,path] of paths.entries()) {
      expect(await files.verifyToken(path,oldTokens[index])).toBe(true);
      expect(await token(to,path)).toBeNull();
    }
  });

  it.each([true,false])('唯一来源或唯一去向时，返回全部已发生冲抵的单据并核平（单笔预付 %s）', async singlePrep => {
    const deposits = singlePrep ? [await prep('30.0001')] : [await prep('10.0001'), await prep('20')];
    const payments = singlePrep ? [await request('10.0001'),await request('20','PAID')] : [await request('30.0001','PAID')];
    await prep('0');
    await prep('20',to);
    await request('37','PENDING');
    const all = [...deposits,...payments];
    for (const item of all) expect(new Set(await trace([item]))).toEqual(new Set(all));
    expect((await inspect(all)).blockers).toEqual([]);
    expect((await inspect([deposits[0]])).blockers).toHaveLength(1);
  });

  it('历史多对多无法分拆，已完整纳入同组且核平时放行。账面不符时阻止整体更正', async () => {
    const all = [await prep('25'),await prep('15'),await request('25'),await request('15','PAID')];
    expect(await trace(all.slice(0,1))).toEqual([]);
    expect((await inspect([all[0],all[2]])).blockers).toHaveLength(1);
    expect((await inspect(all)).blockers).toEqual([]);
    await runner.query('UPDATE prepayment SET used_amount=24.9999 WHERE id=?', [all[0].id]);
    expect((await inspect(all)).blockers[0]).toContain('合计不符');
  });

  it('报价来源与个人收起记录随单保留，目标已有另一张有效样衣时明确阻止覆盖', async () => {
    const quoteId = await insert('INSERT INTO quotation(quote_no,company_id,customer_id,created_by) VALUES (?,?,1,1)', [code(),from]);
    const sample = () => insert("INSERT INTO sample_garment(sample_no,style_no,customer_id,created_by) VALUES (?,'款号',1,1)", [code()]);
    const original = await sample(), other = await sample();
    const docs: DocRef[] = [{kind:'quotation',id:quoteId}];
    await runner.query('INSERT INTO sample_quote_source(company_id,quote_id,sample_id) VALUES (?,?,?),(?,?,?)',[from,quoteId,original,to,quoteId,other]);
    await runner.query('INSERT INTO quote_user_hidden(quote_id,company_id,user_id) VALUES (?,?,1),(?,?,1),(?,?,2)', [quoteId,from,quoteId,to,quoteId,from]);
    expect((await inspect(docs)).blockers[0]).toContain('另一张样衣');
    await expect(apply(docs)).rejects.toThrow('另一张样衣');
    await runner.query('UPDATE sample_garment SET deleted=1 WHERE id=?', [other]);
    expect((await inspect(docs)).blockers).toEqual([]);
    await apply(docs);
    const sources = await runner.query('SELECT company_id,sample_id FROM sample_quote_source WHERE quote_id=?',[quoteId]);
    expect(sources.map(row => [+row.company_id, +row.sample_id])).toEqual([[to,original]]);
    const hidden = await runner.query('SELECT company_id,user_id FROM quote_user_hidden WHERE quote_id=? ORDER BY user_id',[quoteId]);
    expect(hidden.map(row => [+row.company_id, +row.user_id])).toEqual([[to,1],[to,2]]);
  });
});
