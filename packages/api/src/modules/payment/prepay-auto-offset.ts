import { EntityManager } from 'typeorm';
import { Prepayment } from './prepayment.entity';
import { Reconciliation, ReconciliationStatus } from '../reconciliation/reconciliation.entity';
import { companySql } from '../../common/company-scope';

const r4 = (x: number): number => Math.round(x * 10000) / 10000;

/**
 * 在事务内按 FIFO 自动扣减该工厂（当前公司）的可用预付款余额。
 * 返回实际扣减金额（不超过 maxAmount，无可用预付时返回 0）。
 * 使用万分位整数运算避免浮点尾差，对 prepayment 行加 FOR UPDATE 行锁防止并发超扣。
 */
export async function autoDeductPrepayInTx(
  manager: EntityManager,
  factoryId: number,
  companyId: number | null | undefined,
  maxAmount: number,
): Promise<number> {
  const capUnits = Math.round((Number(maxAmount) || 0) * 10000);
  if (capUnits <= 0 || !factoryId) return 0;

  const where: any = { factory_id: factoryId };
  if (companyId != null) where.company_id = companyId;

  const rows = await manager.find(Prepayment, {
    where,
    order: { id: 'ASC' },
    lock: { mode: 'pessimistic_write' },
  });
  if (!rows?.length) return 0;

  let remainingUnits = capUnits;
  let deductedUnits = 0;

  for (const row of rows) {
    if (remainingUnits <= 0) break;
    const availUnits = Math.round((Number(row.balance) || 0) * 10000);
    if (availUnits <= 0) continue;
    const takeUnits = Math.min(remainingUnits, availUnits);
    const prevUsedUnits = Math.round((Number(row.used_amount) || 0) * 10000);
    row.used_amount = (prevUsedUnits + takeUnits) / 10000;
    row.balance = (availUnits - takeUnits) / 10000;
    await manager.save(Prepayment, row);
    remainingUnits -= takeUnits;
    deductedUnits += takeUnits;
  }

  return r4(deductedUnits / 10000);
}

/**
 * 门户自动建单若被预付款全额抵扣（actual_pay <= 0.005，直接 PAID），
 * 同步把关联对账单由 CONFIRMED 翻为 PAID，并将已确认结算单标为待重算（needs_recalc = 1）。
 */
export async function markReconcilesPaidFromPortalInTx(
  manager: EntityManager,
  reconcileIds: number[],
  companyId: number | null | undefined,
): Promise<void> {
  const uniqueIds = [...new Set(reconcileIds.map(Number).filter((n) => n > 0))].sort((a, b) => a - b);
  for (const rid of uniqueIds) {
    const where: any = { id: rid, status: ReconciliationStatus.CONFIRMED };
    if (companyId != null) where.company_id = companyId;
    await manager.update(Reconciliation, where, { status: ReconciliationStatus.PAID });
    await manager.query(
      `UPDATE settlement s
         JOIN contract c ON c.order_id = s.order_id
         JOIN reconciliation r ON r.contract_id = c.id
          SET s.needs_recalc = 1
        WHERE r.id = ?${companySql('c')}${companySql('r')}${companySql('s')} AND s.status = 'CONFIRMED' AND s.deleted = 0`,
      [rid],
    );
  }
}
