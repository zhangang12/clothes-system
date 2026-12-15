import { BadRequestException } from '@nestjs/common';
import type { Part } from './contract-offset';
import { EntityManager, In } from 'typeorm';
import { PaymentApprovalStatus } from '@i9/types';
import { PaymentRequest } from './payment-request.entity';
import { Prepayment } from './prepayment.entity';
import { SelectOffsetsDto } from './dto/prepay-offset.dto';

export const units = (v: unknown) => Math.round(Number(v) * 10000);
export const selectedTotal = (input?: SelectOffsetsDto) =>
  (input?.sources ?? []).reduce((sum, s) => sum + units(s.amount), 0) / 10000;

// 调用方先锁付款申请。按来源 ID 排序加锁，不以同厂其他预付款补足差额。
export async function applySources(
  m: EntityManager,
  pr: PaymentRequest,
  userId: number,
  total: number,
  input: SelectOffsetsDto | undefined,
  unpaid: number,
  parts: Part[] = [],
) {
  const sources = [...(input?.sources ?? [])].sort((a, b) => a.prepayment_id - b.prepayment_id);
  if (input?.expected_unpaid != null && units(input.expected_unpaid) !== units(unpaid))
    throw new BadRequestException('待付金额已变化，请刷新后重新确认');
  if (!sources.length && !total) return;
  if (!sources.length || units(selectedTotal(input)) !== units(total) || !(total > 0))
    throw new BadRequestException('请逐笔选择预付款来源，冲抵合计须与本次冲抵金额一致');
  if (units(total) > units(unpaid)) throw new BadRequestException('冲抵金额超过待付金额');
  const ids = sources.map((s) => s.prepayment_id);
  if (new Set(ids).size !== ids.length || sources.some((s) => !(units(s.amount) > 0)))
    throw new BadRequestException('预付款来源不能重复，金额必须大于零');
  if (!Number(pr.company_id)) throw new BadRequestException('请先核对付款申请的公司主体');
  const rows = await m.find(Prepayment, {
    where: { company_id: pr.company_id, factory_id: pr.factory_id, id: In(ids) },
    order: { id: 'ASC' },
    lock: { mode: 'pessimistic_write' },
  });
  for (const s of sources) {
    const p = rows.find((row) => Number(row.id) === s.prepayment_id);
    if (!p || Number(p.company_id) !== Number(pr.company_id) || +p.factory_id !== +pr.factory_id)
      throw new BadRequestException('请选择本公司同一工厂的预付款');
    if (units(p.balance) < units(s.amount) || units(p.used_amount) + units(p.balance) !== units(p.amount))
      throw new BadRequestException(`预付款 #${p.id} 余额不足或已变动，请重新核对`);
    p.used_amount = (units(p.used_amount) + units(s.amount)) / 10000;
    p.balance = (units(p.balance) - units(s.amount)) / 10000;
    await m.save(Prepayment, p);
    const same = parts.filter((a) => a.prepayment_id === +p.id);
    const exact = same.length && same.reduce((n, a) => n + units(a.amount), 0) === units(s.amount);
    const entries = exact ? same : [{ amount: s.amount, contract_id: null }];
    for (const e of entries)
      await m.query(
        'INSERT INTO payment_offset (pr_id,prepayment_id,company_id,factory_id,amount,created_by,contract_id,mode) VALUES (?,?,?,?,?,?,?,?)',
        [pr.id, p.id, pr.company_id, pr.factory_id, e.amount, userId, e.contract_id, exact ? 'CONTRACT' : 'MANUAL'],
      );
  }
}

// 老系统只保存累计冲抵额。扣除新系统的逐笔记录后，两侧均唯一且金额相等才允许撤回。
// 预览无写入，负号仅表示历史来源。实际撤销时重新验证并写入一条已撤销明细。
export async function uniqueLegacy(m: EntityManager, pr: PaymentRequest) {
  if (
    !pr.company_id ||
    !+pr.prepay_offset ||
    ![PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID].includes(pr.approval_status)
  )
    return;
  const rows = await m.query(
    `SELECT p.id, p.used_amount - COALESCE((
      SELECT SUM(e.amount) FROM payment_offset e WHERE e.prepayment_id=p.id AND e.reversed_at IS NULL
    ),0) AS residual FROM prepayment p WHERE p.company_id=? AND p.factory_id=? AND p.used_amount>0
    HAVING residual<>0 LIMIT 2`,
    [pr.company_id, pr.factory_id],
  );
  if (rows.length !== 1 || !(+rows[0].residual > 0)) return;
  const reqs = await m.query(
    `SELECT r.id,r.prepay_offset - COALESCE((
      SELECT SUM(e.amount) FROM payment_offset e WHERE e.pr_id=r.id AND e.reversed_at IS NULL
    ),0) AS residual FROM payment_request r WHERE r.company_id=? AND r.factory_id=? AND r.deleted=0
      AND r.approval_status IN ('PAID','APPROVED') AND r.prepay_offset>0
    HAVING residual<>0 LIMIT 2`,
    [pr.company_id, pr.factory_id],
  );
  if (reqs.length !== 1 || +reqs[0].id !== +pr.id || units(reqs[0].residual) !== units(rows[0].residual)) return;
  return {
    id: -Number(rows[0].id),
    prepayment_id: Number(rows[0].id),
    mode: 'LEGACY',
    amount: +rows[0].residual,
    operator: '历史记录',
    created_at: null,
    reversed_at: null,
  };
}

// 保留银行实付、原水单及其他冲抵。
export async function reverseSource(
  m: EntityManager,
  pr: PaymentRequest,
  offsetId: number,
  actor: number,
  reason: string,
) {
  if (!reason?.trim() || reason.trim().length > 300) throw new BadRequestException('请填写撤销原因，最多 300 字');
  if (
    !pr.company_id ||
    ![PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID].includes(pr.approval_status) ||
    pr.closed_at ||
    +pr.pending_line_count > 0
  )
    throw new BadRequestException('仅未结束、无待审明细的待付款或已付清申请可以撤销冲抵');
  if (offsetId < 0) {
    await m.query('SELECT id FROM prepayment WHERE company_id=? AND factory_id=? AND id=? FOR UPDATE', [
      pr.company_id,
      pr.factory_id,
      -offsetId,
    ]);
    const old = await uniqueLegacy(m, pr);
    if (!old || old.id !== offsetId) throw new BadRequestException('历史冲抵来源无法唯一核实，请财务核对');
    const saved = await m.query(
      "INSERT INTO payment_offset(pr_id,prepayment_id,company_id,factory_id,amount,created_by,mode) VALUES (?,?,?,?,?,0,'LEGACY')",
      [pr.id, old.prepayment_id, pr.company_id, pr.factory_id, old.amount],
    );
    offsetId = Number(saved.insertId);
  }
  const [entry] = await m.query(
    'SELECT * FROM payment_offset WHERE id=? AND pr_id=? AND factory_id=? AND reversed_at IS NULL FOR UPDATE',
    [offsetId, pr.id, pr.factory_id],
  );
  if (!entry) throw new BadRequestException('未找到本单有效冲抵，可能已经撤销，请刷新');
  const p = await m.findOne(Prepayment, {
    where: { id: entry.prepayment_id, company_id: pr.company_id, factory_id: pr.factory_id },
    lock: { mode: 'pessimistic_write' },
  });
  const n = units(entry.amount);
  if (
    !p ||
    !(n > 0) ||
    units(p.used_amount) < n ||
    units(pr.prepay_offset) < n ||
    units(p.used_amount) + units(p.balance) !== units(p.amount) ||
    (pr.actual_pay != null && units(pr.amount) - units(pr.prepay_offset) !== units(pr.actual_pay))
  )
    throw new BadRequestException('原预付款与申请的金额或归属不一致，请财务核对');
  const [cash] = await m.query('SELECT COALESCE(SUM(amount),0) paid FROM payment_record WHERE pr_id=?', [pr.id]);
  if (
    units(cash.paid) !== units(pr.paid_total) ||
    (!units(cash.paid) && (pr.slip_url || pr.bank_serial_no || pr.slip_uploaded_at))
  )
    throw new BadRequestException('付款流水与水单或实付金额不一致，请财务核对');
  p.balance = (units(p.balance) + n) / 10000;
  p.used_amount = (units(p.used_amount) - n) / 10000;
  pr.prepay_offset = (units(pr.prepay_offset) - n) / 10000;
  pr.actual_pay = (units(pr.amount) - units(pr.prepay_offset)) / 10000;
  if (units(pr.actual_pay) <= units(pr.paid_total)) throw new BadRequestException('实付金额异常，请财务核对');
  pr.approval_status = PaymentApprovalStatus.APPROVED;
  await m.query('UPDATE payment_offset SET reversed_by=?, reversed_at=NOW(), reason=? WHERE id=?', [
    actor,
    reason.trim(),
    entry.id,
  ]);
  await m.save(Prepayment, p);
  if (!units(cash.paid)) Object.assign(pr, { paid_by: null });
  await m.save(PaymentRequest, pr);
  return {
    prepayment_id: Number(p.id),
    returned: n / 10000,
    unpaid: (units(pr.actual_pay) - units(pr.paid_total)) / 10000,
  };
}
