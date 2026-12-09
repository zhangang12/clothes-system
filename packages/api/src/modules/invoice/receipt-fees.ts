import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { confirmedCompanyFee, INVOICE_FEE_KINDS, InvoiceFeeKind, invoiceMoneyProduct, isAdminRole, ReceiptFeeRecord, UserRole } from '@i9/types';
import { ChangeLog } from '../../common/changelog/change-log.entity';
import { ExportInvoice } from './export-invoice.entity';
import { InvoiceReceipt } from './invoice-receipt.entity';
import { InvoiceReceiptFee } from './invoice-receipt-fee.entity';
import { ReceiptFeeDto } from './dto/receipt-fee.dto';

const round = (n: number) => Number(n.toFixed(4));
export const confirmedFeeSql = "(SELECT COALESCE(SUM(f.amount),0) FROM invoice_receipt_fee f WHERE f.invoice_id=e.id AND f.status='CONFIRMED' AND f.payer='COMPANY')";
export type ListedFee = ReceiptFeeRecord & { invoice_id: number | string };

export async function readReceiptFees(db: Pick<EntityManager, 'query'>, invoiceIds: number[]): Promise<ListedFee[]> {
  if (!invoiceIds.length) return [];
  return await db.query(
    `SELECT f.*, u.real_name AS operator_name FROM invoice_receipt_fee f
     LEFT JOIN sys_user u ON u.id=f.updated_by WHERE f.invoice_id IN (?) ORDER BY f.id`, [invoiceIds]) ?? [];
}

export function paymentPlan(invoice: ExportInvoice, receipts: InvoiceReceipt[], fees: ReceiptFeeRecord[]) {
  const deposit = invoice.deposit_rate == null ? null : Math.min(+invoice.total_amount, invoiceMoneyProduct(invoice.total_amount, invoice.deposit_rate, true));
  const receiptTypes = new Map(receipts.map(row => [String(row.id), row.receipt_type]));
  const amount = (type: string) => round(receipts.filter(r => r.receipt_type === type).reduce((sum, r) => sum + +r.amount, 0));
  const fee = (type: string) => round(fees.filter(f => receiptTypes.get(String(f.receipt_id)) === type).reduce((sum, f) => sum + confirmedCompanyFee(f), 0));
  return {
    deposit_due: deposit, balance_due: deposit == null ? null : round(+invoice.total_amount - deposit),
    deposit_received: amount('DEPOSIT'), balance_received: amount('BALANCE'),
    deposit_fee: fee('DEPOSIT'), balance_fee: fee('BALANCE'),
  };
}

export function confirmedTotal(fees: ReceiptFeeRecord[]) {
  return round(fees.reduce((sum, fee) => sum + confirmedCompanyFee(fee), 0));
}

function auditValue(fee: ReceiptFeeRecord) {
  return JSON.stringify([fee.receipt_id, fee.fee_type, fee.status, fee.payer, fee.amount, fee.proof_ref, fee.revision]);
}

// 调用方已在事务内锁定所属发票，与登记收汇、删除收汇使用同一把行锁。
export async function reviewReceiptFee(manager: EntityManager, invoice: ExportInvoice, receiptId: number,
  kind: InvoiceFeeKind, dto: ReceiptFeeDto, actor: { id: number; role: UserRole }) {
  if (!INVOICE_FEE_KINDS.includes(kind)) throw new BadRequestException('扣费类别无效');
  const receipts = await manager.find(InvoiceReceipt, { where: { invoice_id: invoice.id } });
  const receipt = receipts.find(r => Number(r.id) === receiptId);
  if (!receipt) throw new NotFoundException('本张发票没有该笔收汇');
  const previous = await manager.findOneBy(InvoiceReceiptFee, { receipt_id: receiptId, fee_type: kind });
  // 2026-12-09 单票核对闭环：确认/更正权限与核对清单 financial 口径统一——ADMIN（isAdminRole 含 SUPERVISOR）与 FINANCE 同权
  if ((dto.status === 'CONFIRMED' || previous?.status === 'CONFIRMED') && !(isAdminRole(actor.role) || actor.role === UserRole.FINANCE)) {
    throw new ForbiddenException('确认或更正已核实的扣费须由财务或管理员办理');
  }
  if (dto.revision !== (previous?.revision ?? 0)) throw new ConflictException('该笔扣费已更新，请重新打开核对');
  if (dto.status === 'VOID' && (!previous || previous.status === 'VOID')) throw new BadRequestException('没有可撤销的扣费');

  const voiding = dto.status === 'VOID';
  const payer = voiding ? previous.payer : dto.payer;
  const amount = voiding ? Number(previous.amount) : dto.amount;
  const proof = voiding ? previous.proof_ref : dto.proof_ref?.trim() || null;
  if (dto.status === 'CONFIRMED') {
    if (payer === 'UNKNOWN') throw new BadRequestException('请核实扣费承担方');
    if (!receipt.slip_url?.trim() && !proof) throw new BadRequestException('本笔收汇没有水单，请填写核对过的扣费凭证编号');
  }
  if (dto.status === 'CONFIRMED' && payer === 'COMPANY') {
    const otherFees = (await readReceiptFees(manager, [invoice.id])).filter(f => Number(f.receipt_id) !== receiptId || f.fee_type !== kind);
    const received = round(receipts.reduce((sum, r) => sum + Number(r.amount), 0));
    const remaining = round(Number(invoice.total_amount) - received - confirmedTotal(otherFees));
    if (amount > remaining) throw new BadRequestException('本公司扣费超过本张发票的待收余额，请核对回单分摊金额');
    if (invoice.deposit_rate != null && receipt.receipt_type !== 'GENERAL') {
      const plan = paymentPlan(invoice, receipts, otherFees);
      const stageBalance = receipt.receipt_type === 'DEPOSIT'
        ? plan.deposit_due - plan.deposit_received - plan.deposit_fee : plan.balance_due - plan.balance_received - plan.balance_fee;
      if (amount > round(stageBalance)) throw new BadRequestException('本公司扣费超过本次预付款或尾款的待收余额');
    }
  }
  const next = manager.create(InvoiceReceiptFee, {
    ...previous, invoice_id: invoice.id, receipt_id: receiptId, fee_type: kind, status: dto.status, payer, amount,
    proof_ref: proof, revision: dto.revision + 1, updated_by: actor.id, reviewed_at: dto.status === 'CONFIRMED' ? new Date() : null,
  });
  const saved = await manager.save(InvoiceReceiptFee, next);
  await manager.insert(ChangeLog, {
    biz_type: 'EXPORT_INVOICE', biz_id: invoice.id, field: 'receipt_fee',
    old_value: previous ? auditValue(previous) : null, new_value: auditValue(saved), operator_id: actor.id,
  });
  return saved;
}
