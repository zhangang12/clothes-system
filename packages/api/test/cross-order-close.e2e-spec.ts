import { UserRole } from '@i9/types';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { withCompany } from '../src/common/company-scope';
import { ExportTaxReconcileService } from '../src/modules/export-tax/export-tax-reconcile.service';
import { recomputeOrderSettled } from '../src/modules/order/order-settled';
import { adminAuth, financeAuth, getApp, initApp } from './e2e-helpers';

describe('达泰出口、滔远原订单的结清和退税回退（MySQL）', () => {
  const tag = 'TY' + Date.now().toString(36);
  const created: [string, number][] = [];
  let db: DataSource, service: ExportTaxReconcileService;
  let datex: number, taoyuan: number, admin: number, finance: number;
  const insert = async (table: string, fields: object) => {
    const columns = Object.keys(fields).map(name => '`' + name + '`=?').join(',');
    const id = Number((await db.query('INSERT INTO ' + table + ' SET ' + columns, Object.values(fields))).insertId);
    created.push([table, id]);
    return id;
  };
  const order = (label: string, style_no = 'I27.105.00563') => insert('order_main', {
    order_no: tag + label, company_id: taoyuan, customer_id: 1, style_no, currency: 'USD', created_by: finance,
  });
  const scoped = <T>(action: () => Promise<T>) => withCompany(datex, action);
  beforeAll(async () => {
    await initApp();
    db = getApp().get(DataSource);
    service = getApp().get(ExportTaxReconcileService);
    datex = await insert('company_profile', { name: '南京达泰服装有限公司', tax_no: tag + 'A' });
    taoyuan = await insert('company_profile', { name: '江苏滔远体育户外用品有限公司', tax_no: tag + 'B' });
    const users = await db.query("SELECT id,role FROM sys_user WHERE username IN ('e2e_admin','e2e_finance')");
    admin = Number(users.find(u => u.role === 'ADMIN').id);
    finance = Number(users.find(u => u.role === 'FINANCE').id);
    for (const userId of [admin, finance]) {
      await insert('sys_config', {
        cfg_key: 'settlement_companies.' + userId,
        cfg_value: JSON.stringify(userId === admin ? [datex] : [datex, taoyuan]),
      });
    }
  });
  afterAll(async () => {
    for (const [table, id] of created.reverse()) {
      const kind = { export_invoice: 'EXPORT_INVOICE', export_tax_refund_match: 'EXPORT_TAX', settlement: 'SETTLEMENT' }[table];
      if (kind) await db.query('DELETE FROM change_log WHERE biz_type=? AND biz_id=?', [kind, id]);
      await db.query('DELETE FROM ' + table + ' WHERE id=?', [id]);
    }
  });

  it('S26DTX0107 旧单整笔退税只退回原流水和原草稿，主体、权限、金额、确认状态及凭证必须逐项相符', async () => {
    const invoice_no = 'S26DTX0107-' + tag;
    const order_id = await order('old');
    const invoice_id = await insert('export_invoice', { invoice_no, company_id: taoyuan, currency: 'USD', total_amount: 26580.4 });
    await insert('export_invoice_item', { invoice_id, order_id, amount: 19800 });
    const second = await order('old2', 'I27.115.08567');
    await insert('export_invoice_item', { invoice_id, order_id: second, amount: 6780.4 });
    const receipt_id = await insert('invoice_receipt', { invoice_id, receipt_date: '2026-11-18', amount: 25756.79, exchange_rate: 6.6622 });
    await insert('invoice_receipt_fee', {
      invoice_id, receipt_id, fee_type: 'DISCOUNT_INTEREST', amount: 823.61, payer: 'COMPANY', status: 'CONFIRMED', updated_by: finance,
    });
    const settlement_no = tag + 'old';
    const settlement_id = await insert('settlement', {
      settlement_no, company_id: taoyuan, order_id, status: 'DRAFT', tax_refund: 20424.95, refund_status: 'RECEIVED',
    });
    const bankId = await insert('bank_refund_statement', {
      company_id: datex, bank_serial_no: tag, tx_date: '2026-12-09', tx_time: '2026-12-09 10:00:00',
      credit_amount: 20424.95, allocated_amount: 20424.95, match_status: 'MATCHED', source_values: '{}', source_file: 'test', imported_by: finance,
    });
    const match = await insert('export_tax_refund_match', {
      contract_no: invoice_no, company_id: datex, bank_statement_id: bankId, matched_amount: 20424.95, invoice_tax_total: 20424.95,
      settlement_synced: 1, created_by: finance,
    });
    const request_key = 'tax-match-' + match + '-' + settlement_id;
    const bank_ref = tag + ' [' + invoice_no + ']';
    await db.query('UPDATE export_tax_refund_match SET sync_detail=? WHERE id=?', [
      JSON.stringify([{ settlement_id, settlement_no, request_key, order_id, amount: 20424.95 }]), match,
    ]);
    const entry = await insert('settlement_refund_entry', {
      settlement_id, request_key, bank_ref, mode: 'ACTUAL', amount: 20424.95, received_date: '2026-12-09', complete: 1, created_by: finance,
    });
    const remove = (auth = financeAuth(), company = datex) => request(getApp().getHttpServer())
      .delete('/api/v1/export-tax/reconcile/' + match).set({ ...auth, 'x-company-profile-id': String(company) });
    await remove(financeAuth(), taoyuan).expect(404);
    await remove(adminAuth()).expect(403);
    await db.query("UPDATE settlement SET status='CONFIRMED' WHERE id=?", [settlement_id]);
    await remove().expect(400);
    await db.query("UPDATE settlement SET status='DRAFT',profit_reviewed_at=NOW() WHERE id=?", [settlement_id]);
    await remove().expect(400);
    await db.query('UPDATE settlement SET profit_reviewed_at=NULL WHERE id=?', [settlement_id]);
    await db.query("UPDATE settlement_refund_entry SET bank_ref='错误凭证' WHERE id=?", [entry]);
    await remove().expect(400);
    await db.query('UPDATE settlement_refund_entry SET bank_ref=?,amount=20424.94 WHERE id=?', [bank_ref, entry]);
    await remove().expect(400);
    const bank = () => db.query('SELECT allocated_amount,match_status FROM bank_refund_statement WHERE id=?', [bankId]);
    expect((await bank())[0].match_status).toBe('MATCHED');
    await db.query('UPDATE settlement_refund_entry SET amount=20424.95 WHERE id=?', [entry]);
    const deleteDraft = (company: number) => request(getApp().getHttpServer())
      .delete('/api/v1/settlements/' + settlement_id).set({ ...financeAuth(), 'x-company-profile-id': String(company) });
    await deleteDraft(taoyuan).expect(400); // 已有退税到账，须保留草稿和凭证
    await remove().expect(200);
    const [returned] = await bank();
    expect([+returned.allocated_amount, returned.match_status]).toEqual([0, 'UNMATCHED']);
    const [settlement] = await db.query('SELECT company_id,tax_refund,refund_status FROM settlement WHERE id=?', [settlement_id]);
    expect([+settlement.company_id, +settlement.tax_refund, settlement.refund_status]).toEqual([taoyuan, 0, 'ESTIMATED']);
    expect(await db.query('SELECT id FROM settlement_refund_entry WHERE id=?', [entry])).toHaveLength(0);
    await remove().expect(404);
    const from = { 'x-company-profile-id': String(taoyuan) };
    const http = request(getApp().getHttpServer());
    const transfer = (version?: string) => http.post('/api/v1/company-scope/export_invoice/' + invoice_id
      + (version ? '/transfer' : '/transfer-preview')).set({ ...financeAuth(), ...from })
      .send({ companyId: datex, keepOrderCompany: true, version });
    const blocked = (await transfer().expect(201)).body.data;
    expect(blocked.blockers.join()).toContain('旧草稿');
    await deleteDraft(datex).expect(404);
    await deleteDraft(taoyuan).expect(200);
    await deleteDraft(taoyuan).expect(404);
    const preview = (await transfer().expect(201)).body.data;
    expect(preview.blockers).toEqual([]);
    await transfer(preview.version).expect(201);
    const [moved] = await db.query(`SELECT e.company_id,r.amount,f.amount fee FROM export_invoice e
      JOIN invoice_receipt r ON r.invoice_id=e.id JOIN invoice_receipt_fee f ON f.receipt_id=r.id WHERE e.id=?`, [invoice_id]);
    expect([+moved.company_id, +moved.amount, +moved.fee]).toEqual([datex, 25756.79, 823.61]);
    const retained = await db.query('SELECT id FROM order_main WHERE company_id=? AND deleted=0 AND id IN (?)', [taoyuan, [order_id, second]]);
    expect(retained).toHaveLength(2);
  });

  it('未授权、主体不符或另一主体有票均不可结清。两款确认后只回写原订单，重开一款均恢复', async () => {
    const a = await order('a'), b = await order('b', 'I27.115.08567'), unrelated = await order('c');
    const invoice_no = tag + '107';
    const invoice_id = await insert('export_invoice', { invoice_no, company_id: datex, currency: 'USD', total_amount: 26580.4 });
    await insert('export_invoice_item', { invoice_id, order_id: a, amount: 19800 });
    await insert('export_invoice_item', { invoice_id, order_id: b, amount: 6780.4 });
    await insert('invoice_receipt', { invoice_id, amount: 26580.4, receipt_date: '2026-11-18', exchange_rate: 6.6622 });
    const settlement = (order_id: number, scope: string) => insert('settlement', {
      settlement_no: tag + order_id, company_id: datex, order_id, settlement_scope: scope, cost_company_id: taoyuan, status: 'CONFIRMED',
    });
    const first = await settlement(a, 'CROSS_COMPANY');
    const second = await settlement(b, 'SINGLE');
    const bank = await insert('bank_refund_statement', {
      company_id: datex, bank_serial_no: tag + 'new', tx_date: '2026-12-09', tx_time: '2026-12-09 10:00:00',
      credit_amount: 20424.95, source_values: '{}', source_file: 'test', imported_by: finance,
    });
    const match = (userId: number) => scoped(() => service.match({
      bankStatementId: bank,
      items: [{ contractNo: invoice_no, matchedAmount: 20424.95, settlementAllocations: [
        { settlementId: first, amount: 15214.75 }, { settlementId: second, amount: 5210.2 },
      ] }],
    }, userId));
    const candidates = (id: number, role: UserRole) => scoped(() => service.settlementCandidates(invoice_no, 20424.95, { id, role }));
    const state = async () => {
      await scoped(() => recomputeOrderSettled(db, [b, unrelated]));
      const rows = await db.query('SELECT id FROM order_main WHERE id IN (?) AND settled_at IS NOT NULL ORDER BY id', [[a,b,unrelated]]);
      return rows.map(row => +row.id);
    };
    expect((await candidates(finance, UserRole.FINANCE)).items).toEqual([]);
    await expect(match(finance)).rejects.toThrow('跨公司结算单的主体');
    expect(await state()).toEqual([]);
    await db.query("UPDATE settlement SET settlement_scope='CROSS_COMPANY' WHERE id=?", [second]);
    expect((await candidates(admin, UserRole.ADMIN)).items).toEqual([]);
    await expect(match(admin)).rejects.toThrow('结算权限');
    const entries = () => db.query('SELECT amount FROM settlement_refund_entry WHERE settlement_id IN (?) ORDER BY settlement_id', [[first, second]]);
    expect(await entries()).toHaveLength(0);
    expect((await candidates(finance, UserRole.FINANCE)).items.map(i => i.defaultAmount)).toEqual([15214.75, 5210.2]);
    const { matchIds } = await match(finance);
    created.push(['export_tax_refund_match', matchIds[0]]);
    expect((await entries()).map(e => +e.amount)).toEqual([15214.75, 5210.2]);
    await expect(scoped(() => service.remove(matchIds[0], admin))).rejects.toThrow('结算权限');
    expect(await entries()).toHaveLength(2);
    await scoped(() => service.remove(matchIds[0], finance));
    expect(await entries()).toHaveLength(0);
    expect(await state()).toEqual([a,b]);
    const other = await insert('export_invoice', { invoice_no: tag + 'XX', company_id: taoyuan, total_amount: 100, currency: 'USD' });
    await insert('export_invoice_item', { invoice_id: other, order_id: a, amount: 100 });
    expect(await state()).toEqual([]);
    await db.query('UPDATE export_invoice SET deleted=1 WHERE id=?', [other]);
    expect(await state()).toEqual([a,b]);
    await db.query("UPDATE settlement SET status='DRAFT' WHERE id=?", [second]);
    expect(await state()).toEqual([]);
  });
});
