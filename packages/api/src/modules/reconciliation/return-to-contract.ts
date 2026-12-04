import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { companyWhere, companySql } from '../../common/company-scope';
import { Contract } from '../contract/contract.entity';
import { ContractPortalLog, PortalOperatorType } from '../contract/contract-portal-log.entity';
import { ContractShipment } from '../contract/contract-shipment.entity';
import { Reconciliation, ReconciliationStatus } from './reconciliation.entity';
import { ContractPortalStatus, ReconcileType } from '@i9/types';
import { releasedInvoiceNo } from './invoice-no.util';

/** The caller owns the transaction. Archived reconciliation and its original evidence remain traceable. */
export async function returnToContract(
  db: EntityManager,
  id: number,
  reason: string,
  cancelRequests: boolean,
  operator: number,
) {
  if (!reason?.trim() || reason.trim().length > 200)
    throw new BadRequestException('请填写退回原因，限 200 字');
  const rec = await db.findOne(Reconciliation, {
    where: { ...companyWhere(), id, deleted: 0 },
    lock: { mode: 'pessimistic_write' },
  });
  if (!rec) throw new NotFoundException('当前公司未找到该对账单');
  if (
    rec.status !== ReconciliationStatus.CONFIRMED ||
    rec.type !== ReconcileType.CONTRACT ||
    !rec.contract_id ||
    rec.invoice_group
  ) {
    throw new BadRequestException('仅可退回单一合同、独立开票且尚未付款的已确认对账单');
  }
  const contract = await db.findOne(Contract, {
    where: { ...companyWhere(), id: rec.contract_id, deleted: 0 },
    lock: { mode: 'pessimistic_write' },
  });
  if (!contract) throw new BadRequestException('原合同不存在或主体不一致');
  if (![ContractPortalStatus.SHIPPING, ContractPortalStatus.RECONCILED, ContractPortalStatus.COMPLETED].includes(contract.portal_status)) {
    throw new BadRequestException('合同当前未进入发货阶段，请核对合同进度');
  }
  const lines = await db.query(
    'SELECT shipment_id,contract_id FROM reconciliation_shipment WHERE reconcile_id=? FOR UPDATE',
    [id],
  );
  const batches = await db.find(ContractShipment, {
    where: { reconcile_id: id },
    lock: { mode: 'pessimistic_write' },
  });
  const ids = new Set(batches.map((b) => Number(b.id)));
  if (
    !batches.length ||
    batches.some((b) => Number(b.contract_id) !== Number(contract.id)) ||
    lines.some(
      (l: any) =>
        (l.contract_id && Number(l.contract_id) !== Number(contract.id)) || !ids.has(Number(l.shipment_id)),
    ) ||
    ids.size !== new Set(lines.map((l: any) => Number(l.shipment_id))).size
  ) {
    throw new BadRequestException('发货批次归属不完整，请先核对关联合同及批次');
  }
  const active = await db.query(
    `SELECT r.id FROM reconciliation r WHERE r.deleted=0 AND r.id<>? AND
    (r.contract_id=? OR EXISTS(SELECT 1 FROM reconciliation_shipment s WHERE s.reconcile_id=r.id AND s.contract_id=?))
    AND r.status IN ('CONFIRMED','PAID') AND r.has_invoice=1 AND r.invoice_no IS NULL FOR UPDATE`,
    [id, contract.id, contract.id],
  );
  if (active.length) throw new BadRequestException('同一合同另有待开票对账单，请先完成开票后再退回');
  const requests = await db.query(
    `SELECT p.* FROM payment_request p WHERE p.deleted=0 AND
    (p.reconcile_id=? OR EXISTS(SELECT 1 FROM payment_request_line l WHERE l.pr_id=p.id AND l.reconcile_id=? AND l.deleted=0))
    ORDER BY p.id FOR UPDATE`,
    [id, id],
  );
  const cancelled: string[] = [];
  for (const pr of requests) {
    if (Number(pr.company_id) !== Number(rec.company_id))
      throw new BadRequestException('关联付款申请的主体不一致');
    const records = await db.query('SELECT id FROM payment_record WHERE pr_id=? LIMIT 1 FOR UPDATE', [pr.id]);
    if (
      +pr.paid_total ||
      +pr.prepay_offset ||
      pr.slip_url ||
      records.length ||
      ['PAID', 'APPROVED'].includes(pr.approval_status)
    ) {
      throw new BadRequestException('已有审批通过、实付、预付冲抵或银行水单，请由财务核对');
    }
    if (['REJECTED', 'VOIDED'].includes(pr.approval_status)) continue;
    const children = await db.query(
      'SELECT reconcile_id,line_status,line_type FROM payment_request_line WHERE deleted=0 AND pr_id=? FOR UPDATE',
      [pr.id],
    );
    if (
      !['DRAFT', 'PENDING'].includes(pr.approval_status) ||
      (pr.reconcile_id && Number(pr.reconcile_id) !== Number(id)) ||
      children.some(
        (l: any) =>
          l.line_type !== 'RECONCILE' || Number(l.reconcile_id) !== id || l.line_status === 'APPROVED',
      )
    ) {
      throw new BadRequestException('付款申请含其他业务或已批准明细，须由财务分别核对');
    }
    if (!cancelRequests) throw new BadRequestException('请确认同步撤销未付申请 ' + pr.pr_no);
    const why = '对账退回合同：' + reason.trim();
    await db.query(
      "UPDATE payment_request_line SET line_status='REJECTED',reject_reason=?,approved_by=?,approved_at=NOW() WHERE pr_id=? AND deleted=0",
      [why, operator, pr.id],
    );
    await db.query(
      "UPDATE payment_request SET approval_status='REJECTED',reject_reason=?,approved_by=?,approved_at=NOW(),pending_line_count=0,closed_at=NOW(),closed_by=? WHERE id=?",
      [why, operator, operator, pr.id],
    );
    cancelled.push(pr.pr_no);
  }
  const originalNo = rec.invoice_no;
  rec.deleted = 1;
  rec.review_remark = reason.trim();
  if (originalNo) rec.invoice_no = releasedInvoiceNo(originalNo, id, 100);
  await db.save(Reconciliation, rec);
  await db.update(
    ContractShipment,
    { reconcile_id: id },
    { reconcile_id: null, approval_status: 'PENDING', approved_by: null, approved_at: null },
  );
  contract.portal_status = ContractPortalStatus.SHIPPING;
  contract.ship_done_at = null;
  await db.save(Contract, contract);
  await db.query(
    `UPDATE settlement SET needs_recalc=1 WHERE order_id=? AND status='CONFIRMED' AND deleted=0${companySql()}`,
    [contract.order_id],
  );
  const remark = [
    rec.reconcile_no + ' 退回合同，原对账金额 ' + rec.total_amount + ' ' + rec.currency,
    originalNo && '原发票 ' + originalNo,
    cancelled.length && '已撤销付款申请 ' + cancelled.join('、'),
    '批次 ' + batches.map((b) => b.ship_no || b.id).join('、') + ' 待重新核对',
    reason.trim(),
  ]
    .filter(Boolean)
    .join('；');
  await db.save(
    ContractPortalLog,
    db.create(ContractPortalLog, {
      contract_id: contract.id,
      action: 'RETURN_RECONCILIATION',
      operator: String(operator),
      operator_type: PortalOperatorType.INTERNAL,
      remark,
    }),
  );
  return { contract_no: contract.contract_no, batches: batches.map((b) => b.ship_no), cancelled };
}
