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
