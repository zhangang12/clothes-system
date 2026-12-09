import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@i9/types';
import { reviewReceiptFee } from '../receipt-fees';
import type { ExportInvoice } from '../export-invoice.entity';
import type { ReceiptFeeDto } from '../dto/receipt-fee.dto';

const finance = { id: 3, role: UserRole.FINANCE };
const business = { id: 2, role: UserRole.BUSINESS };
const invoice = { id: 1, total_amount: 100, deposit_rate: null } as ExportInvoice;
const fee: ReceiptFeeDto = { revision: 0, status: 'CONFIRMED', payer: 'COMPANY', amount: 10 };
function setup() {
  return {
    find: jest.fn().mockResolvedValue([{ id: '5', receipt_type: 'GENERAL', amount: '90.0000', slip_url: '/water-slip' }]),
    findOneBy: jest.fn().mockResolvedValue(null), query: jest.fn().mockResolvedValue([]),
    create: jest.fn((_, row) => row), save: jest.fn((_, row) => Promise.resolve(row)), insert: jest.fn(),
  };
}
describe('原收汇行核实扣费', () => {
  it('可引用历史水单，保存核实人与凭证，实收金额原样保留', async () => {
    const db = setup();
    const saved = await reviewReceiptFee(db as any, invoice, 5, 'DISCOUNT_INTEREST', fee, finance);
    expect(saved).toMatchObject({ receipt_id: 5, fee_type: 'DISCOUNT_INTEREST', amount: 10, updated_by: 3, revision: 1 });
    expect(saved.reviewed_at).toBeInstanceOf(Date);
    expect(db.save).toHaveBeenCalledTimes(1);
    expect(db.insert.mock.calls[0][1]).toMatchObject({ biz_id: 1, field: 'receipt_fee', operator_id: 3 });
  });
  it('经办人可保存待核，确认和更正已核实的数据须财务办理', async () => {
    const db = setup();
    await expect(reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', fee, business)).rejects.toThrow('财务');
    const pending = await reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', { ...fee, status: 'PENDING' }, business);
    expect(pending.reviewed_at).toBeNull();
    db.findOneBy.mockResolvedValue({ ...fee, revision: 2 });
    await expect(reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', { ...fee, status: 'VOID', revision: 2 }, business)).rejects.toThrow('财务');
    await expect(reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', { ...fee, revision: 1 }, finance)).rejects.toThrow('已更新');
  });
  it('原水单缺失时须填写核实过的凭证编号，其他已确认费用占用本票余额', async () => {
    const db = setup();
    db.find.mockResolvedValue([{ id: 5, receipt_type: 'GENERAL', amount: 90 }]);
    await expect(reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', fee, finance)).rejects.toThrow('凭证编号');
    db.query.mockResolvedValue([{ receipt_id: 5, fee_type: 'DISCOUNT_INTEREST', amount: 3, status: 'CONFIRMED', payer: 'COMPANY' }]);
    await expect(reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', { ...fee, proof_ref: '667778' }, finance)).rejects.toThrow('待收余额');
    expect(db.save).not.toHaveBeenCalled();
  });
});

// ===== 2026-12-09 单票核对业务闭环 §1.1 / §5.1：扣费确认权限放开给财务与管理员（TC-FEE-01~05）=====
describe('扣费确认/更正权限与待收余额', () => {
  const admin = { id: 1, role: UserRole.ADMIN };
  const supervisor = { id: 4, role: UserRole.SUPERVISOR };
  const shipping = { id: 6, role: UserRole.SHIPPING };

  it('TC-FEE-01 ADMIN 提交 CONFIRMED/COMPANY 成功，扣费生效并写 ChangeLog', async () => {
    const db = setup();
    const saved = await reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', { ...fee, amount: 10 }, admin);
    expect(saved).toMatchObject({ receipt_id: 5, fee_type: 'BANK_FEE', status: 'CONFIRMED', payer: 'COMPANY', amount: 10, updated_by: 1, revision: 1 });
    expect(saved.reviewed_at).toBeInstanceOf(Date);
    expect(db.save).toHaveBeenCalledTimes(1);
    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(db.insert.mock.calls[0][1]).toMatchObject({ biz_type: 'EXPORT_INVOICE', biz_id: 1, field: 'receipt_fee', operator_id: 1 });
  });

  it('TC-FEE-02 SUPERVISOR（isAdminRole）可确认，也可更正已核实扣费', async () => {
    const db = setup();
    const saved = await reviewReceiptFee(db as any, invoice, 5, 'DISCOUNT_INTEREST', fee, supervisor);
    expect(saved).toMatchObject({ status: 'CONFIRMED', updated_by: 4, revision: 1 });
    // 更正：上一版已 CONFIRMED，主管改金额仍放行（旧逻辑会 403）
    db.findOneBy.mockResolvedValue({ receipt_id: 5, fee_type: 'DISCOUNT_INTEREST', status: 'CONFIRMED', payer: 'COMPANY', amount: 5, proof_ref: null, revision: 2 });
    const corrected = await reviewReceiptFee(db as any, invoice, 5, 'DISCOUNT_INTEREST', { revision: 2, status: 'CONFIRMED', payer: 'COMPANY', amount: 6 }, supervisor);
    expect(corrected).toMatchObject({ amount: 6, revision: 3, status: 'CONFIRMED' });
  });

  it('TC-FEE-03 FINANCE 确认或更正已核实扣费保持成功', async () => {
    const db = setup();
    const saved = await reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', fee, finance);
    expect(saved).toMatchObject({ status: 'CONFIRMED', updated_by: 3 });
    db.findOneBy.mockResolvedValue({ receipt_id: 5, fee_type: 'BANK_FEE', status: 'CONFIRMED', payer: 'CUSTOMER', amount: 10, proof_ref: null, revision: 1 });
    const corrected = await reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', { revision: 1, status: 'VOID', payer: 'CUSTOMER', amount: 10 }, finance);
    expect(corrected).toMatchObject({ status: 'VOID', revision: 2 });
  });

  it('TC-FEE-04 BUSINESS/SHIPPING 可保存 PENDING；CONFIRMED 或修改/撤销已 CONFIRMED 仍 403', async () => {
    for (const actor of [business, shipping]) {
      const db = setup();
      const pending = await reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', { ...fee, status: 'PENDING' }, actor);
      expect(pending).toMatchObject({ status: 'PENDING', reviewed_at: null });
      await expect(reviewReceiptFee(db as any, invoice, 5, 'BANK_FEE', fee, actor)).rejects.toThrow(ForbiddenException);

      const confirmedDb = setup();
      confirmedDb.findOneBy.mockResolvedValue({ receipt_id: 5, fee_type: 'BANK_FEE', status: 'CONFIRMED', payer: 'COMPANY', amount: 5, proof_ref: 'x', revision: 2 });
      await expect(reviewReceiptFee(confirmedDb as any, invoice, 5, 'BANK_FEE', { ...fee, revision: 2, status: 'PENDING' }, actor)).rejects.toThrow(ForbiddenException);
      await expect(reviewReceiptFee(confirmedDb as any, invoice, 5, 'BANK_FEE', { ...fee, revision: 2, status: 'VOID' }, actor)).rejects.toThrow(ForbiddenException);
      expect(confirmedDb.save).not.toHaveBeenCalled();
    }
  });

  it('TC-FEE-05 本公司扣费超过发票待收余额（含预付款/尾款分期余额）仍 400', async () => {
    // ① 整票待收余额不足
    const generic = setup();
    generic.find.mockResolvedValue([{ id: 5, receipt_type: 'GENERAL', amount: '80', slip_url: '/water-slip' }]);
    await expect(reviewReceiptFee(generic as any, invoice, 5, 'BANK_FEE', { ...fee, amount: 30 }, finance)).rejects.toThrow('待收余额');
    expect(generic.save).not.toHaveBeenCalled();
    // ② 预付款分期：定金已收齐，扣费不能吃掉尾款额度
    const deposit = setup();
    deposit.find.mockResolvedValue([{ id: 5, receipt_type: 'DEPOSIT', amount: '30', slip_url: '/water-slip' }]);
    await expect(reviewReceiptFee(deposit as any, { id: 1, total_amount: 100, deposit_rate: 30 } as ExportInvoice,
      5, 'BANK_FEE', { ...fee, amount: 10 }, finance)).rejects.toThrow('预付款或尾款');
    expect(deposit.save).not.toHaveBeenCalled();
    // ③ 尾款分期同理
    const balance = setup();
    balance.find.mockResolvedValue([{ id: 5, receipt_type: 'BALANCE', amount: '70', slip_url: '/water-slip' }]);
    await expect(reviewReceiptFee(balance as any, { id: 1, total_amount: 100, deposit_rate: 30 } as ExportInvoice,
      5, 'BANK_FEE', { ...fee, amount: 10 }, finance)).rejects.toThrow('预付款或尾款');
    expect(balance.save).not.toHaveBeenCalled();
  });
});
