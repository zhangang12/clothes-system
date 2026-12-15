import { EntityManager } from 'typeorm';
import { Reconciliation, ReconciliationStatus } from '../reconciliation/reconciliation.entity';
import { companySql } from '../../common/company-scope';

// 仅同合同可自动冲抵，抵完后同步对账单与已确认结算单。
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
