import { companyWhere } from '../../common/company-scope';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { Prepayment } from './prepayment.entity';
import { PrepaymentSlipRevision } from './prepayment-slip-revision.entity';
import { PrepaymentSlipDto } from './dto/prepayment-slip.dto';

const precision = (value: unknown) => Math.round(Number(value) * 10000);

function latest(history: PrepaymentSlipRevision[]) {
  // Rows are ordered oldest to newest. A correction replaces only its own slip in the totals.
  return new Map(history.map((v) => [v.slip_key, v]));
}

export async function readPrepaymentSlips(ds: DataSource, id: number) {
  const prepay = await ds.manager.findOneBy(Prepayment, { ...companyWhere(), id });
  if (!prepay) throw new NotFoundException('预付款不存在');
  const history = await ds.manager.find(PrepaymentSlipRevision, {
    where: { prepayment_id: id },
    order: { id: 'ASC' },
  });
  const current = latest(history);
  const actors = [...new Set(history.map((h) => Number(h.changed_by)).filter(Boolean))];
  const users: { id: number; name: string }[] = actors.length
    ? await ds.query(
        "SELECT id, COALESCE(NULLIF(real_name,''),username) name FROM sys_user WHERE id IN (?)",
        [actors],
      )
    : [];
  const names = new Map(users.map((u) => [+u.id, u.name]));
  const items = [...current.values()].map((r) => ({
    ...r,
    changed_by_name: names.get(+r.changed_by) ?? null,
  }));
  if (prepay.slip_url && !current.has('primary'))
    items.unshift({
      slip_key: 'primary',
      revision: 0,
      slip_url: prepay.slip_url,
      receipt_total: null,
      allocated_amount: null,
      remark: null,
      changed_by: null,
      changed_by_name: null,
      created_at: null,
      prepayment_id: id,
      id: null,
    });
  const allocated = items.reduce((n, v) => n + precision(v.allocated_amount), 0);
  return {
    items,
    history: history
      .slice()
      .reverse()
      .map((r) => ({ ...r, changed_by_name: names.get(+r.changed_by) ?? null })),
    allocated: allocated / 10000,
    pending: (precision(prepay.amount) - allocated) / 10000,
  };
}

type SlipInput = Omit<PrepaymentSlipDto, 'receipt_total' | 'allocated_amount'> & {
  receipt_total: number | null;
  allocated_amount: number | null;
};

async function storeSlip(
  m: EntityManager,
  p: Prepayment,
  dto: SlipInput,
  userId: number | null,
  legacy: boolean,
) {
  const history = await m.find(PrepaymentSlipRevision, {
    where: { prepayment_id: p.id },
    order: { id: 'ASC' },
  });
  const current = latest(history),
    url = dto.slip_url.trim(),
    remark = dto.remark?.trim() || null;
  const previous = current.get(dto.slip_key);
  if (!url) throw new BadRequestException('请上传水单原件');
  if (legacy && p.slip_url === url) return;
  // Older clients can replace their original single attachment until it has financial allocations.
  if (legacy && previous?.allocated_amount != null) {
    throw new ConflictException('该水单已登记分摊金额，请在水单明细中更正并保留分摊依据');
  }
  if (
    !legacy &&
    previous &&
    previous.slip_url === url &&
    previous.receipt_total != null &&
    previous.allocated_amount != null &&
    precision(previous.receipt_total) === precision(dto.receipt_total) &&
    precision(previous.allocated_amount) === precision(dto.allocated_amount) &&
    previous.remark === remark
  )
    return;
  if (!legacy && (previous?.revision ?? 0) !== dto.revision)
    throw new ConflictException('该张水单已被其他人修改，请重新打开明细后再更正');
  if (
    !legacy &&
    (!Number.isFinite(dto.receipt_total) ||
      !Number.isFinite(dto.allocated_amount) ||
      Number(dto.receipt_total) <= 0 ||
      Number(dto.allocated_amount) < 0 ||
      precision(dto.allocated_amount) > precision(dto.receipt_total))
  ) {
    throw new BadRequestException('分摊金额须为非负数且不能超过回单总额');
  }
  if (
    [...current.values()].some((r) => r.slip_key !== dto.slip_key && r.slip_url === url) ||
    (dto.slip_key !== 'primary' && url === p.slip_url)
  )
    throw new BadRequestException('本单已登记该水单原件，请在已有明细中更正');
  const others = [...current.values()].filter((r) => r.slip_key !== dto.slip_key);
  const allocated = others.reduce(
    (n, r) => n + precision(r.allocated_amount),
    precision(dto.allocated_amount),
  );
  if (allocated > precision(p.amount))
    throw new BadRequestException('本次保存后累计分摊金额超过该笔预付款');
  if (!previous && dto.slip_key === 'primary' && p.slip_url) {
    await m.insert(PrepaymentSlipRevision, {
      prepayment_id: p.id,
      slip_key: 'primary',
      revision: 0,
      slip_url: p.slip_url,
      receipt_total: null,
      allocated_amount: null,
      remark: '历史原件，分摊待核实',
      changed_by: null,
    });
  }
  await m.insert(PrepaymentSlipRevision, {
    prepayment_id: p.id,
    slip_key: dto.slip_key,
    revision: (previous?.revision ?? 0) + 1,
    slip_url: url,
    receipt_total: dto.receipt_total,
    allocated_amount: dto.allocated_amount,
    remark,
    changed_by: userId,
  });
  if (dto.slip_key === 'primary' && p.slip_url !== url) {
    await m.update(Prepayment, { id: p.id }, { slip_url: url });
    p.slip_url = url;
  }
}

export async function savePrepaymentSlip(
  ds: DataSource,
  id: number,
  input: PrepaymentSlipDto | string,
  userId: number | null,
) {
  if (typeof input === 'string' && !input.trim()) throw new BadRequestException('请先上传水单');
  return ds.transaction(async (m) => {
    const p = await m.findOne(Prepayment, { where: { ...companyWhere(), id }, lock: { mode: 'pessimistic_write' } });
    if (!p) throw new NotFoundException('预付款不存在');
    const dto =
      typeof input === 'string'
        ? {
            slip_key: 'primary',
            revision: 0,
            slip_url: input,
            receipt_total: null,
            allocated_amount: null,
          }
        : input;
    await storeSlip(m, p, dto, userId, typeof input === 'string');
    return p;
  });
}
