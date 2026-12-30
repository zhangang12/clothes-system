import { BadRequestException } from '@nestjs/common';
import { withCompany } from '../../../common/company-scope';
import { FinancePayrollService } from '../finance-payroll.service';

function createPayrollEnv() {
  const fixed: any[] = [];
  const runs: any[] = [];
  const items: any[] = [];
  const recons: any[] = [];
  const stmts: any[] = [
    { id: 101, company_id: 1, bank_account_id: 1, tx_date: '2026-12-10', direction: 'OUT', amount: '8000.00', match_status: 'UNMATCHED', dispatch_status: 'UNPUSHED' },
    { id: 102, company_id: 1, bank_account_id: 1, tx_date: '2026-12-15', direction: 'OUT', amount: '2500.00', match_status: 'UNMATCHED', dispatch_status: 'UNPUSHED' },
    { id: 103, company_id: 1, bank_account_id: 1, tx_date: '2026-12-16', direction: 'OUT', amount: '1600.00', match_status: 'UNMATCHED', dispatch_status: 'UNPUSHED' },
    { id: 104, company_id: 1, bank_account_id: 1, tx_date: '2026-12-16', direction: 'OUT', amount: '1500.00', match_status: 'UNMATCHED', dispatch_status: 'UNPUSHED' },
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
          const rec = { ...item, id: seq++, updated_at: new Date() };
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

  const fixedRepo = makeRepo(fixed);
  const runRepo = makeRepo(runs);
  const itemRepo = makeRepo(items);
  const reconRepo = makeRepo(recons);
  const stmtRepo = makeRepo(stmts);
  const bankRepo = makeRepo(banks);
  const voucherRepo = makeRepo(vouchers);
  const logRepo = makeRepo(logs);

  const entityMap = new Map<string, any>([
    ['FinPayrollFixed', fixedRepo],
    ['FinPayrollRun', runRepo],
    ['FinPayrollItem', itemRepo],
    ['FinPayrollDeductRecon', reconRepo],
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
  };

  const db = { transaction: jest.fn(async (fn: any) => fn(em)) };
  const voucherPayloads: any[] = [];
  const voucherSvc = {
    createSystemVoucher: jest.fn(async (_em: any, payload: any) => {
      voucherPayloads.push(payload);
      return voucherRepo.save({ company_id: 1, voucher_word: '记', voucher_no: voucherPayloads.length + 4, status: 'DRAFT' });
    }),
  };

  const svc = new FinancePayrollService(
    db as any,
    { ensureInitialized: jest.fn(async () => undefined) } as any,
    voucherSvc as any,
    fixedRepo as any,
    runRepo as any,
    itemRepo as any,
    reconRepo as any,
    stmtRepo as any,
    bankRepo as any,
    voucherRepo as any,
  );

  return { svc, voucherPayloads };
}

describe('FinancePayrollService', () => {
  it('runs 4-step reversed payroll flow: 记-006 first, Q-06 check, deduct mismatch block, and balanced 记-005', async () => {
    const { svc, voucherPayloads } = createPayrollEnv();
    await withCompany(1, async () => {
      // 步骤 1：出纳确认实发
      const r1 = await svc.cashierConfirm(
        '2026-12',
        { items: [{ empNo: 'E001', empName: '测试员工甲', netPaidAmount: 8000 }] },
        2,
      );
      expect(r1.status).toBe('CASHIER_CONFIRMED');

      // 步骤 2：不依赖 记-005 先行生成 记-006
      const r2 = await svc.verifyPaid('2026-12', { bankStatementId: 101 }, 1);
      expect(r2.status).toBe('PAID_BOOKED');
      expect(voucherPayloads[0].sourceId).toBe('PAY006-2026-12');
      expect(voucherPayloads[0].lines[0].accountCode).toBe('221101');
      expect(voucherPayloads[0].lines[0].debit).toBe(8000);

      // Q-06 拦截跨月旧个税表
      await expect(
        svc.saveSocialFundIit('2026-12', {
          taxPeriod: '2026-11',
          items: [{ empNo: 'E001', pensionPersonal: 500, medicalPersonal: 200, unemployPersonal: 100, fundPersonal: 800, iitAmount: 400, socialUnitAmount: 1700, fundUnitAmount: 800 }],
        }),
      ).rejects.toThrow(BadRequestException);

      // 正确期间录入
      const r3 = await svc.saveSocialFundIit('2026-12', {
        taxPeriod: '2026-12',
        items: [{ empNo: 'E001', pensionPersonal: 500, medicalPersonal: 200, unemployPersonal: 100, fundPersonal: 800, iitAmount: 400, socialUnitAmount: 1700, fundUnitAmount: 800 }],
      });
      // 应发 = 8000 + 800 + 800 + 400 = 10000
      expect(r3.gross_total).toBe(10000);
      expect(r3.total_cost).toBe(12500);

      // 扣款差额阻断结算（102 流水 2500 核平社保；104 流水 1500 与公积金 1600 不平）
      await svc.verifyBankDeduct(
        '2026-12',
        {
          items: [
            { deductKind: 'SOCIAL_MEDICAL', bankStatementId: 102 },
            { deductKind: 'HOUSING_FUND', bankStatementId: 104 },
          ],
        },
        1,
      );
      await expect(svc.settlePayroll('2026-12', 1)).rejects.toThrow(BadRequestException);

      // 更换正确公积金流水 103（1600）后晋级 DEDUCT_VERIFIED 并完成结算
      const r3b = await svc.verifyBankDeduct(
        '2026-12',
        { items: [{ deductKind: 'HOUSING_FUND', bankStatementId: 103 }] },
        1,
      );
      expect(r3b.status).toBe('DEDUCT_VERIFIED');

      const r4 = await svc.settlePayroll('2026-12', 1);
      expect(r4.status).toBe('SETTLED');
      const v005 = voucherPayloads[1];
      const dSum = v005.lines.reduce((s: number, l: any) => s + l.debit, 0);
      const cSum = v005.lines.reduce((s: number, l: any) => s + l.credit, 0);
      expect(dSum).toBe(12500);
      expect(cSum).toBe(12500);
      expect(v005.lines.find((l: any) => l.accountCode === '221101').credit).toBe(8000);
    });
  });
});
