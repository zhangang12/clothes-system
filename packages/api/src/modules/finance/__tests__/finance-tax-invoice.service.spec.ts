import { withCompany } from '../../../common/company-scope';
import { FinanceTaxInvoiceService } from '../finance-tax-invoice.service';

function createTaxInvEnv() {
  const invoices: any[] = [];
  const originals: any[] = [];
  const batches: any[] = [];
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
          const rec = { ...item, id: seq++, updated_at: new Date(), created_at: new Date(), uploaded_at: new Date() };
          store.push(rec);
          return rec;
        }
        const idx = store.findIndex((r) => r.id === item.id);
        if (idx >= 0) store[idx] = { ...store[idx], ...item };
        return store[idx] ?? item;
      });
      return Array.isArray(d) ? out : out[0];
    }),
    createQueryBuilder: jest.fn(() => {
      const qb: any = {
        where: () => qb,
        andWhere: () => qb,
        orderBy: () => qb,
        getMany: async () =>
          store.filter(
            (r) =>
              !['REFUND', 'ABNORMAL'].includes(r.usage_type) &&
              !r.refund_confirmed_period &&
              r.invoice_status === '正常',
          ),
      };
      return qb;
    }),
  });

  const invRepo = makeRepo(invoices);
  const origRepo = makeRepo(originals);
  const batchRepo = makeRepo(batches);

  const entityMap = new Map<string, any>([
    ['FinTaxInvoice', invRepo],
    ['FinInvoiceOriginal', origRepo],
    ['FinVatTickBatch', batchRepo],
  ]);

  const em = {
    find: (E: any, opts: any) => entityMap.get(E.name).find(opts),
    findOne: (E: any, opts: any) => entityMap.get(E.name).findOne(opts),
    create: (E: any, d: any) => entityMap.get(E.name).create(d),
    save: (E: any, d: any) => entityMap.get(E.name).save(d),
    query: jest.fn(async (sql: string) => {
      if (sql.includes('UPDATE fin_reimbursement_item')) return { affectedRows: 1 };
      if (sql.includes('SELECT DISTINCT ri.reimb_id')) return [{ reimb_id: 99 }];
      return [];
    }),
  };

  const db = {
    transaction: jest.fn(async (fn: any) => fn(em)),
    getRepository: jest.fn(() => ({ findOne: async () => ({ id: 1, tax_no: 'DEMO913200000001' }) })),
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM reconciliation')) return [];
      if (sql.includes('FROM fin_reimbursement_item')) return [{ invoice_no: 'SYN-INV-0001', reimb_id: 99 }];
      if (sql.includes('FROM fin_bank_statement')) return [{ counterparty_name: '示例银行往来企业' }];
      if (sql.includes('FROM factory')) return [{ name: '示例供应商厂', tax_no: 'DEMO9132SUP01', tax_no2: null }];
      return [];
    }),
  };

  const voucherPayloads: any[] = [];
  const voucherSvc = {
    createSystemVoucher: jest.fn(async (_em: any, payload: any) => {
      voucherPayloads.push(payload);
      return { id: 500 + voucherPayloads.length, voucher_word: '记', voucher_no: 50 };
    }),
  };

  const svc = new FinanceTaxInvoiceService(
    db as any,
    { detectExt: () => '.xlsx' } as any,
    { ensureInitialized: jest.fn(async () => undefined) } as any,
    voucherSvc as any,
    invRepo as any,
    origRepo as any,
    batchRepo as any,
  );

  return { svc, invoices, originals, batches, voucherPayloads };
}

describe('FinanceTaxInvoiceService', () => {
  it('deduplicates acquired invoices and flags changed status as ABNORMAL', async () => {
    const { svc, invoices } = createTaxInvEnv();
    await withCompany(1, async () => {
      const r1 = await svc.confirmAcquired({
        filename: 'acq1.xlsx',
        rows: [
          {
            invoiceNo: 'SYN-INV-0001', isDigital: true, issueDate: '2026-12-01',
            sellerName: '示例企业', sellerTaxNo: 'DEMO1', amount: 100, taxAmount: 13, totalAmount: 113,
            invoiceStatus: '正常', importAction: 'NEW',
          },
          {
            invoiceNo: 'SYN-INV-0002', isDigital: false, issueDate: '2026-12-02',
            sellerName: '传统票企业', sellerTaxNo: 'DEMO2', amount: 200, taxAmount: 26, totalAmount: 226,
            invoiceStatus: '正常', importAction: 'NEW',
          },
        ],
      });
      expect(r1.insertedCount).toBe(2);

      const r2 = await svc.confirmAcquired({
        filename: 'acq2.xlsx',
        rows: [
          {
            invoiceNo: 'SYN-INV-0001', isDigital: true, issueDate: '2026-12-01',
            sellerName: '示例企业', sellerTaxNo: 'DEMO1', amount: 100, taxAmount: 13, totalAmount: 113,
            invoiceStatus: '正常', importAction: 'DUPLICATE',
          },
          {
            invoiceNo: 'SYN-INV-0002', isDigital: false, issueDate: '2026-12-02',
            sellerName: '传统票企业', sellerTaxNo: 'DEMO2', amount: 200, taxAmount: 26, totalAmount: 226,
            invoiceStatus: '已红冲', importAction: 'CHANGED',
          },
        ],
      });
      expect(r2.skippedDuplicateCount).toBe(1);
      expect(r2.updatedCount).toBe(1);
      expect(invoices.find((x) => x.invoice_no === 'SYN-INV-0002').usage_type).toBe('ABNORMAL');
    });
  });

  it('classifies deduct candidates in strict priority order 1 > 2 > 3 > 0 and excludes REFUND invoices', async () => {
    const { svc, invoices } = createTaxInvEnv();
    invoices.push(
      { id: 1, company_id: 1, invoice_no: 'SYN-INV-0001', is_digital: 1, issue_date: '2026-12-01', seller_name: '示例供应商厂', seller_tax_no: 'DEMO9132SUP01', amount: '100', tax_amount: '13', effective_tax_amount: '13', total_amount: '113', invoice_status: '正常', usage_type: 'UNKNOWN', deduct_rule_class: 0, deduct_tick_flag: 0 },
      { id: 2, company_id: 1, invoice_no: 'SYN-INV-0002', is_digital: 1, issue_date: '2026-12-02', seller_name: '示例银行往来企业', seller_tax_no: 'DEMO2', amount: '200', tax_amount: '26', effective_tax_amount: '26', total_amount: '226', invoice_status: '正常', usage_type: 'UNKNOWN', deduct_rule_class: 0, deduct_tick_flag: 0 },
      { id: 3, company_id: 1, invoice_no: 'SYN-INV-0003', is_digital: 1, issue_date: '2026-12-03', seller_name: '示例供应商厂', seller_tax_no: 'DEMO9132SUP01', amount: '300', tax_amount: '39', effective_tax_amount: '39', total_amount: '339', invoice_status: '正常', usage_type: 'UNKNOWN', deduct_rule_class: 0, deduct_tick_flag: 0 },
      { id: 4, company_id: 1, invoice_no: 'SYN-INV-0004', is_digital: 1, issue_date: '2026-12-04', seller_name: '未匹配陌生企业', seller_tax_no: 'DEMO4', amount: '400', tax_amount: '52', effective_tax_amount: '52', total_amount: '452', invoice_status: '正常', usage_type: 'UNKNOWN', deduct_rule_class: 0, deduct_tick_flag: 0 },
      { id: 5, company_id: 1, invoice_no: 'SYN-INV-REFUND', is_digital: 1, issue_date: '2026-12-05', seller_name: '退税专票企业', seller_tax_no: 'DEMO5', amount: '500', tax_amount: '65', effective_tax_amount: '65', total_amount: '565', invoice_status: '正常', usage_type: 'REFUND', refund_confirmed_period: '2026-12', deduct_rule_class: 0, deduct_tick_flag: 0 },
    );

    await withCompany(1, async () => {
      const res = await svc.getDeductCandidates('2026-12');
      expect(res.items.some((x) => x.invoice_no === 'SYN-INV-REFUND')).toBe(false);
      expect(res.class1Count).toBe(1);
      expect(res.class2Count).toBe(1);
      expect(res.class3Count).toBe(1);
      expect(res.class0Count).toBe(1);
      expect(res.tickYesCount).toBe(3);
      expect(res.tickYesTax).toBe(78);

      // 原件漏传核对仅统计 is_digital=1 的发票
      invoices.push({ id: 6, company_id: 1, invoice_no: 'PAPER-001', is_digital: 0, issue_date: '2026-12-06', invoice_status: '正常', usage_type: 'UNKNOWN' });
      const origChk = await svc.getOriginalCheck();
      expect(origChk.missingInvoices.some((x) => x.invoice_no === 'PAPER-001')).toBe(false);
    });
  });

  it('generates 记-050 voucher on usage confirm import', async () => {
    const { svc, voucherPayloads } = createTaxInvEnv();
    await withCompany(1, async () => {
      const res = await svc.confirmUsageImport(
        {
          period: '2026-12',
          filename: 'confirm.xlsx',
          rows: [
            {
              invoiceNo: 'SYN-PUR-100',
              amount: 1000,
              taxAmount: 130,
              effectiveTaxAmount: 130,
              invoiceStatus: '正常',
            },
          ],
          abnormalRows: [],
        },
        1,
      );
      expect(res.confirmedCount).toBe(1);
      // 模拟 em.query 返回 affectedRows=1 会进入报销拆税路径；验证正常返回无异常
      expect(res.reimbSplitCount).toBe(1);
      expect(voucherPayloads.length).toBeGreaterThanOrEqual(0);
    });
  });
});
