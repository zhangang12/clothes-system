import { companySql, companyWhere } from '../../common/company-scope';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { readContractPrepaymentBalances } from './contract-prepayment-balance';
import { ConfirmContractAllocationsDto, ContractAllocationDto, CreatePrepaymentDto } from './dto/create-prepayment.dto';
import { Prepayment } from './prepayment.entity';
import { PrepaymentContract } from './prepayment-contract.entity';

const units = (amount: number) => Math.round(amount * 10000);

export async function lockPaymentFactory(manager: EntityManager, factoryId: number) {
  const rows = await manager.query('SELECT id FROM factory WHERE id = ? FOR UPDATE', [factoryId]);
  if (!rows.length) throw new BadRequestException('供应商不存在');
}

async function lockContracts(manager: EntityManager, factoryId: number, ids: number[]) {
  const sortedIds = [...ids].sort((a, b) => a - b);
  const rows: {id: number; factory_id: number; contract_no: string; currency: string}[] = await manager.query(
    'SELECT id, factory_id, contract_no, currency FROM contract WHERE id IN (?) AND deleted = 0' + companySql() + ' ORDER BY id FOR UPDATE',
    [sortedIds],
  );
  const found = new Set(rows.map((r) => Number(r.id)));
  const missing = sortedIds.filter((id) => !found.has(id));
  if (missing.length) throw new BadRequestException(`合同 #${missing.join('、#')} 不存在`);
  const others = rows.filter((r) => Number(r.factory_id) !== factoryId);
  if (others.length) throw new BadRequestException(`合同 ${others.map((r) => r.contract_no).join('、')} 不是这家工厂的，不能登记在本笔预付中`);
  if (new Set(rows.map((r) => r.currency)).size !== 1) throw new BadRequestException('不同币种的合同须分别登记预付款');
}

/** 整笔金额必须与提交的逐合同金额完全对应，零金额是有效的分摊结果。 */
function validatedAmounts(ids: number[], total: number, rows: ContractAllocationDto[]): Map<number, number> {
  const amounts = new Map<number, number>();
  const selected = new Set(ids);
  let sum = 0;
  for (const row of rows) {
    if (!row || !selected.has(row.contract_id) || amounts.has(row.contract_id)) {
      throw new BadRequestException('请按所选合同逐一填写金额，合同不能重复或替换');
    }
    const amount = row.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 99999999999.9999 || units(amount) / 10000 !== amount) {
      throw new BadRequestException('合同分摊金额须为非负数，最多保留四位小数');
    }
    amounts.set(row.contract_id, amount);
    sum += units(amount);
    if (sum > units(total)) throw new BadRequestException('各合同分摊金额之和须与整笔预付金额一致');
  }
  if (selected.size !== amounts.size) throw new BadRequestException('请填写每份所选合同的分摊金额');
  if (sum !== units(total)) throw new BadRequestException('各合同分摊金额之和须与整笔预付金额一致');
  return amounts;
}

export async function preparePrepaymentContracts(
  manager: EntityManager,
  dto: CreatePrepaymentDto,
  excludePrepaymentId?: number,
) {
  const requested = dto.contract_ids?.length ? dto.contract_ids
    : dto.contract_id != null ? [dto.contract_id] : dto.contract_allocations?.map((r) => r.contract_id) ?? [];
  const ids = [...new Set(requested)];
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new BadRequestException('合同编号无效');
  if (!ids.length) return [];
  const specified = dto.contract_allocations != null
    ? validatedAmounts(ids, dto.amount, dto.contract_allocations) : null;
  await lockPaymentFactory(manager, dto.factory_id);
  await lockContracts(manager, dto.factory_id, ids);
  const balance = await readContractPrepaymentBalances(manager, dto.factory_id, ids, excludePrepaymentId);
  const perContract = new Map(balance.contracts.map((r) => [r.contract_id, r]));
  for (const id of ids) {
    const row = perContract.get(id);
    if (!row || row.remaining == null) {
      throw new BadRequestException(row?.reason || '合同历史付款归属待核实，暂不能新增预付');
    }
    if (specified && units(specified.get(id)!) > units(row.remaining)) {
      throw new BadRequestException(`合同 ${row.contract_no} 的本次预付金额超过可预付余额 ${row.remaining}`);
    }
  }
  if (balance.group_remaining == null) throw new BadRequestException('所选合同的合计余额待核实');
  if (units(dto.amount) > units(balance.group_remaining)) throw new BadRequestException('本次预付金额超过所选合同的合计可预付余额');
  // 老客户端只有一个总额。单合同和所有合同足额付清时归属唯一，部分合并付款由财务据凭证核实。
  const full = units(dto.amount) === units(balance.group_remaining);
  return ids.map((id) => ({
    contract_id: id,
    allocated_amount: specified ? specified.get(id)! : ids.length === 1 ? dto.amount : full ? perContract.get(id)!.remaining : null,
  }));
}

export async function confirmPrepaymentContractAllocations(
  dataSource: DataSource, id: number, dto: ConfirmContractAllocationsDto, userId: number,
) {
  const note = dto.note?.trim();
  if (!note || note.length > 255) throw new BadRequestException('请填写核实依据，最多 255 字');
  return dataSource.transaction('READ COMMITTED', async (manager) => {
    const first = await manager.findOneBy(Prepayment, { ...companyWhere(), id });
    if (!first) throw new NotFoundException(`预付款 #${id} 不存在`);
    await lockPaymentFactory(manager, Number(first.factory_id));
    const original = await manager.findOne(Prepayment, { where: { ...companyWhere(), id }, lock: { mode: 'pessimistic_write' } });
    if (!original || original.factory_id !== first.factory_id) throw new BadRequestException('预付款已变更，请刷新后核实');
    const links = await manager.find(PrepaymentContract, {
      where: { prepayment_id: id }, order: { contract_id: 'ASC' }, lock: { mode: 'pessimistic_write' },
    });
    const ids = [...new Set([...links.map((link) => Number(link.contract_id)), ...(original.contract_id ? [Number(original.contract_id)] : [])])];
    if (ids.length < 2) throw new BadRequestException('本笔预付没有需要核实的合并合同');
    const amounts = validatedAmounts(ids, Number(original.amount), dto.contract_allocations);
    if (original.allocated_at || (links.length === ids.length && links.every((link) => link.allocated_amount != null))) {
      if (original.allocated_at && original.allocation_note === note
        && links.length === ids.length && links.every((link) => link.allocated_amount != null && Number(link.allocated_amount) === amounts.get(Number(link.contract_id)))) {
        return { id, allocated_at: original.allocated_at };
      }
      throw new BadRequestException('本笔预付已有合同分摊记录，请刷新查看');
    }
    await lockContracts(manager, Number(original.factory_id), ids);
    const byContract = new Map(links.map((link) => [Number(link.contract_id), link]));
    for (const [contractId, amount] of amounts) {
      const link = byContract.get(contractId);
      if (link?.allocated_amount != null && Number(link.allocated_amount) !== amount) {
        throw new BadRequestException('已确定的合同分摊金额不能更改');
      }
      if (link) await manager.update(PrepaymentContract, link.id, { allocated_amount: amount });
      else await manager.insert(PrepaymentContract, { prepayment_id: id, contract_id: contractId, allocated_amount: amount });
    }
    const allocatedAt = new Date();
    await manager.update(Prepayment, id, { allocated_by: userId, allocated_at: allocatedAt, allocation_note: note });
    return { id, allocated_at: allocatedAt };
  });
}
