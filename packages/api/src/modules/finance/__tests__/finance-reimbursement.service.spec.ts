import { BadRequestException } from '@nestjs/common';
import { withCompany } from '../../../common/company-scope';
import { FinanceReimbursementService } from '../finance-reimbursement.service';

function createReimbEnv() {
  const reimbs: any[] = [];
  const items: any[] = [];
  const origs: any[] = [];
  const taxInvs: any[] = [
    { id: 1, company_id: 1, invoice_no: 'SYN-DED-001', usage_type: 'DEDUCT', effective_tax_amount: '9.00' },
  ];
  const stmts: any[] = [
    { id: 50, company_id: 1, bank_account_id: 1, tx_date: '2026-12-22', direction: 'OUT', amount: '309.00', match_status: 'UNMATCHED', dispatch_status: 'UNPUSHED' },
  ];
  const banks: any[] = [{ id: 1, company_id: 1, account_code: '10020101', bank_name: '南京银行基本户' }];
  const vouchers: any[] = [];
  const logs: any[] = [];
  let seq = 1;

  const matchWhere = (row: any, where: any = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && '_type' in v && (v as any)._type === 'in') {
        return ((v as any)._value as any[]).includes(row[k]);
      }
      return row[k] === v;
    });

  const makeRepo = (store: any[]) => ({
    find: jest.fn(async ({ where }: any = {}) => store.filter((r) => matchWhere(r, where))),
    findOne: jest.fn(async ({ where }: any = {}) => store.find((r) => matchWhere(r, where)) ?? null),
    create: jest.fn((d: any) => ({ ...d })),
    save: jest.fn(async (d: any) => {
      const arr = Array.isArray(d) ? d : [d];
      const out = arr.map((item) => {
        if (!item.id) {
          const rec = { ...item, id: seq++, created_at: new Date() };
          store.push(rec);
          return rec;
        }
        const idx = store.findIndex((r) => r.id === item.id);
        if (idx >= 0) store[idx] = { ...store[idx], ...item };
        return store[idx] ?? item;
      });
      return Array.isArray(d) ? out : out[0];
    }),
    delete: jest.fn(async (where: any) => {
      for (let i = store.length - 1; i >= 0; i--) {
        if (matchWhere(store[i], where)) store.splice(i, 1);
      }
    }),
  });

  const reimbRepo = makeRepo(reimbs);
  const itemRepo = makeRepo(items);
  const origRepo = makeRepo(origs);
  const taxInvRepo = makeRepo(taxInvs);
  const stmtRepo = makeRepo(stmts);
  const bankRepo = makeRepo(banks);
  const voucherRepo = makeRepo(vouchers);
  const logRepo = makeRepo(logs);

  const entityMap = new Map<string, any>([
    ['FinReimbursement', reimbRepo],
    ['FinReimbursementItem', itemRepo],
    ['FinInvoiceOriginal', origRepo],
    ['FinTaxInvoice', taxInvRepo],
    ['FinBankStatement', stmtRepo],
    ['FinBankAccount', bankRepo],
    ['FinVoucher', voucherRepo],
    ['FinBankDispatchLog', logRepo],
  ]);

  const em = {
    find: (E: any, opts: any) => entityMap.get(E.name).find(opts),
    findOne: (E: any, opts: any) => entityMap.get(E.name).findOne(opts),
    create: (E: any, d: any) => entityMap.get(E.name).create(d),
    save: (E: any, d: any) => entityMap.get(E.name).save(d),
    delete: (E: any, where: any) => entityMap.get(E.name).delete(where),
    query: jest.fn(async () => [{ c: 0 }]),
  };

  const db = { transaction: jest.fn(async (fn: any) => fn(em)), query: jest.fn(async () => []) };
  let lastPayload: any = null;
  const voucherSvc = {
    createSystemVoucher: jest.fn(async (_em: any, payload: any) => {
      lastPayload = payload;
      return voucherRepo.save({ company_id: 1, voucher_word: '记', voucher_no: 8, status: 'DRAFT' });
    }),
  };

  const svc = new FinanceReimbursementService(
    db as any,
    { ensureInitialized: jest.fn(async () => undefined) } as any,
    voucherSvc as any,
    reimbRepo as any,
    itemRepo as any,
    origRepo as any,
    taxInvRepo as any,
    voucherRepo as any,
  );

  return { svc, items, getLastPayload: () => lastPayload };
}

describe('FinanceReimbursementService', () => {
  it('blocks submit when non-exempt item lacks original (Q-03), supports DEFERRED_NEXT (Q-01), and splits VAT on pay match (Q-02)', async () => {
    const { svc, items, getLastPayload } = createReimbEnv();
    const actor = { id: 10, role: 'BUSINESS', realName: '测试业务员' };
    const boss = { id: 1, role: 'SUPERVISOR', realName: '测试主管' };
    const fin = { id: 3, role: 'FINANCE', realName: '测试财务' };

    await withCompany(1, async () => {
      const created = await svc.create(actor, {
        department: '外贸部',
        items: [
          { zone: 'TRAVEL', category: '差旅交通及住宿', accountCode: '660113', isTaxExemptSubsidy: 0, claimAmount: 109 },
          { zone: 'TRAVEL', category: '出差补贴（免票）', accountCode: '660113', isTaxExemptSubsidy: 1, claimAmount: 200 },
        ],
      });

      // 非免票行缺原件拦截
      await expect(svc.submit(actor, created.id)).rejects.toThrow(BadRequestException);

      // 模拟个人上传原件并匹配已确认抵扣发票 SYN-DED-001
      items[0].orig_file_id = 77;
      items[0].invoice_no = 'SYN-DED-001';

      const sub = await svc.submit(actor, created.id);
      expect(sub.status).toBe('SUBMITTED');

      const app = await svc.approve(boss, created.id);
      expect(app.status).toBe('APPROVED');

      const def = await svc.deferNext(fin, created.id);
      expect(def.status).toBe('DEFERRED_NEXT');

      const paid = await svc.payMatch(fin, created.id, { bankStatementId: 50 });
      expect(paid.status).toBe('PAID');
      expect(paid.pay_month).toBe('2026-12');
      expect(paid.vat_tax_total).toBe(9);

      const p = getLastPayload();
      expect(p.lines.find((l: any) => l.accountCode === '660113').debit).toBe(300);
      expect(p.lines.find((l: any) => l.accountCode === '2221010101').debit).toBe(9);
      expect(p.lines.find((l: any) => l.accountCode === '10020101').credit).toBe(309);
    });
  });
});
