import { EntityManager } from 'typeorm';
import { BadRequestException } from '@nestjs/common';
import { ReconcileType } from '@i9/types';
import { PaymentRequest } from './payment-request.entity';
import { Prepayment } from './prepayment.entity';
import { units } from './payment-offset';

export type Part = { prepayment_id: number; amount: number; contract_id: number };
type Limit = { contract_id: number; amount: number };
type Link = { prepayment_id: number; contract_id: number; allocated_amount: number | null };
type Used = { prepayment_id: number; contract_id: number | null; amount: number };

// 合并申请按每张合同分别封顶。合并预付须有完整的分摊，且以往用款可追溯到合同。
export function planByContract(limits: Limit[], rows: Prepayment[], links: Link[], used: Used[], amount: number) {
  const due = new Map<number, number>();
  for (const l of limits) {
    if (+l.contract_id > 0 && units(l.amount) > 0)
      due.set(+l.contract_id, (due.get(+l.contract_id) ?? 0) + units(l.amount));
  }
  const parts: Part[] = [];
  let remaining = units(amount);
  for (const p of rows) {
    if (remaining <= 0) break;
    const allocations = new Map<number, number>();
    if (p.contract_id) allocations.set(+p.contract_id, units(p.amount));
    const linked = links.filter((l) => +l.prepayment_id === +p.id);
    for (const l of linked)
      allocations.set(+l.contract_id, l.allocated_amount == null ? -1 : units(l.allocated_amount));
    if (!allocations.size || ![...allocations.keys()].some((id) => due.has(id))) continue;
    if (allocations.size === 1) {
      allocations.set([...allocations.keys()][0], units(p.balance));
    } else {
      if (
        linked.length !== allocations.size ||
        [...allocations.values()].some((n) => n < 0) ||
        [...allocations.values()].reduce((a, b) => a + b, 0) !== units(p.amount)
      )
        continue;
      const prior = used.filter((e) => +e.prepayment_id === +p.id);
      if (
        prior.some((e) => !e.contract_id || !allocations.has(+e.contract_id)) ||
        prior.reduce((n, e) => n + units(e.amount), 0) !== units(p.used_amount)
      )
        continue;
      for (const e of prior) {
        const id = Number(e.contract_id);
        allocations.set(id, allocations.get(id)! - units(e.amount));
      }
      if ([...allocations.values()].some((n) => n < 0)) continue;
    }
    let available = units(p.balance);
    for (const [id, cap] of allocations) {
      const n = Math.min(remaining, available, cap, due.get(id) ?? 0);
      if (!(n > 0)) continue;
      parts.push({ prepayment_id: +p.id, amount: n / 10000, contract_id: id });
      available -= n;
      remaining -= n;
      due.set(id, due.get(id)! - n);
    }
  }
  return parts;
}

export async function contractPlan(m: EntityManager, pr: PaymentRequest, lock: boolean, supplied?: Limit[]) {
  if (pr.type !== ReconcileType.CONTRACT || !pr.company_id || !pr.factory_id) return [];
  let limits = supplied;
  if (!limits) {
    if (pr.reconcile_id) {
      limits = await m.query(
        'SELECT contract_id,? AS amount FROM reconciliation WHERE id=? AND company_id=? AND factory_id=? AND deleted=0',
        [pr.amount, pr.reconcile_id, pr.company_id, pr.factory_id],
      );
    } else if (pr.contract_id) {
      limits = [{ contract_id: +pr.contract_id, amount: +pr.amount }];
    } else {
      limits = await m.query(
        `SELECT r.contract_id,l.amount FROM payment_request_line l
        JOIN reconciliation r ON r.id=l.reconcile_id AND r.deleted=0
        WHERE l.pr_id=? AND l.deleted=0 AND l.line_status<>'REJECTED' AND r.company_id=? AND r.factory_id=?`,
        [pr.id, pr.company_id, pr.factory_id],
      );
    }
  }
  if (!limits?.length) return [];
  const contracts = await m.query(
    "SELECT id FROM contract WHERE id IN (?) AND company_id=? AND factory_id=? AND deleted=0 AND status<>'CANCELLED'",
    [limits.map((l) => l.contract_id), pr.company_id, pr.factory_id],
  );
  const valid = new Set(contracts.map((c: { id: number }) => +c.id));
  const rows = (
    await m.find(Prepayment, {
      where: { company_id: pr.company_id, factory_id: pr.factory_id },
      order: { id: 'ASC' },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    })
  ).filter((p) => +p.balance > 0);
  if (!rows.length) return [];
  const ids = rows.map((p) => p.id);
  const links = await m.query(
    'SELECT prepayment_id,contract_id,allocated_amount FROM prepayment_contract WHERE prepayment_id IN (?) ORDER BY contract_id',
    [ids],
  );
  const used = await m.query(
    'SELECT prepayment_id,contract_id,amount FROM payment_offset WHERE prepayment_id IN (?) AND reversed_at IS NULL',
    [ids],
  );
  return planByContract(
    limits.filter((l) => valid.has(+l.contract_id)),
    rows,
    links,
    used,
    +pr.amount,
  );
}

export function combine(parts: Part[]) {
  const amounts = new Map<number, number>();
  for (const p of parts) amounts.set(p.prepayment_id, (amounts.get(p.prepayment_id) ?? 0) + units(p.amount));
  return [...amounts].map(([prepayment_id, n]) => ({ prepayment_id, amount: n / 10000 }));
}

export function checkPlan(expected: string | undefined, parts: Part[]) {
  if (expected != null && expected !== JSON.stringify(parts))
    throw new BadRequestException('同合同可冲抵金额已变化，请刷新后重新确认');
}
