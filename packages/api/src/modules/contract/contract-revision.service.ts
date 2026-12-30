import { createHash } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { ContractPortalStatus, isAdminRole } from '@i9/types';
import { companySql, companyWhere } from '../../common/company-scope';
import { ChangeLogService } from '../../common/changelog/change-log.service';
import { dateColToStr } from '../../common/utils/local-date';
import { readContractPrepaymentBalances } from '../payment/contract-prepayment-balance';
import { OrderMain } from '../order/order-main.entity';
import { Contract, ContractStatus } from './contract.entity';
import { ContractMaterial } from './contract-material.entity';
import { ContractPortalLog, PortalOperatorType } from './contract-portal-log.entity';
import { ContractShipment } from './contract-shipment.entity';
import { ContractShipmentItem } from './contract-shipment-item.entity';
import { CreateContractRevisionDto, ReviseContractMaterialDto } from './dto/revise-contract.dto';

export type ContractRevisionState = 'PENDING' | 'APPLIED' | 'REJECTED' | 'CANCELLED';

type Actor = { id: number; username?: string; role?: string };

const ELIGIBLE_PORTAL_STATUSES: ContractPortalStatus[] = [
  ContractPortalStatus.STAMPED,
  ContractPortalStatus.SHIPPING,
  ContractPortalStatus.RECONCILED,
];

const r4 = (n: number) => +Number(n || 0).toFixed(4);
const normStr = (v: unknown) => {
  const s = v == null ? '' : String(v).trim();
  return s || null;
};
const normDate = (v: unknown) => {
  if (!v) return null;
  const s = dateColToStr(v as any);
  return s ? s.slice(0, 10) : null;
};
const parseJson = (v: any) => {
  if (v == null) return null;
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch { return null; }
  }
  return v;
};

export interface NormalizedLine {
  id: number | null;
  sort_order: number;
  item_name: string;
  spec: string | null;
  puller: string | null;
  zipper_teeth: string | null;
  code_band: string | null;
  unit: string | null;
  color: string | null;
  size: string | null;
  style_no: string | null;
  delivery_date: string | null;
  photo_url: string | null;
  qty_source: string | null;
  remark: string | null;
  unit_price: number;
  qty: number;
  amount: number;
}

function fromEntity(m: ContractMaterial, idx: number): NormalizedLine {
  const up = r4(+m.unit_price);
  const q = r4(+m.qty);
  return {
    id: Number(m.id),
    sort_order: m.sort_order ?? idx,
    item_name: String(m.item_name ?? '').trim(),
    spec: normStr(m.spec),
    puller: normStr(m.puller),
    zipper_teeth: normStr(m.zipper_teeth),
    code_band: normStr(m.code_band),
    unit: normStr(m.unit),
    color: normStr(m.color),
    size: normStr(m.size),
    style_no: normStr(m.style_no),
    delivery_date: normDate(m.delivery_date),
    photo_url: normStr(m.photo_url),
    qty_source: normStr(m.qty_source),
    remark: normStr(m.remark),
    unit_price: up,
    qty: q,
    amount: r4(up * q),
  };
}

function fromDto(m: ReviseContractMaterialDto, idx: number, prev?: ContractMaterial): NormalizedLine {
  const up = r4(+m.unit_price);
  const q = r4(+m.qty);
  return {
    id: m.id != null ? Number(m.id) : null,
    sort_order: m.sort_order ?? idx,
    item_name: String(m.item_name ?? '').trim(),
    spec: normStr(m.spec),
    puller: normStr(m.puller),
    zipper_teeth: normStr(m.zipper_teeth),
    code_band: normStr(m.code_band),
    unit: normStr(m.unit),
    color: normStr(m.color),
    size: normStr(m.size),
    style_no: normStr(m.style_no),
    delivery_date: normDate(m.delivery_date),
    photo_url: normStr(m.photo_url),
    qty_source: normStr(m.qty_source) ?? (prev ? normStr(prev.qty_source) : '变更补加'),
    remark: normStr(m.remark),
    unit_price: up,
    qty: q,
    amount: r4(up * q),
  };
}

export function materialsDigest(rows: ContractMaterial[], totalAmount: number | string): string {
  const payload = {
    total: r4(+totalAmount),
    rows: rows.map((m, i) => fromEntity(m, i)),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24);
}

function describeLineChanges(before: NormalizedLine, after: NormalizedLine): string[] {
  const out: string[] = [];
  if (Math.abs(before.unit_price - after.unit_price) > 1e-6) {
    out.push(`单价 ${before.unit_price.toFixed(4)} → ${after.unit_price.toFixed(4)}`);
  }
  if (Math.abs(before.qty - after.qty) > 1e-6) {
    out.push(`数量 ${before.qty} → ${after.qty}`);
  }
  if (before.item_name !== after.item_name) {
    out.push(`品名 ${before.item_name} → ${after.item_name}`);
  }
  if (before.spec !== after.spec) {
    out.push(`规格 ${before.spec || '空'} → ${after.spec || '空'}`);
  }
  if (before.color !== after.color) {
    out.push(`颜色 ${before.color || '空'} → ${after.color || '空'}`);
  }
  if (before.size !== after.size) {
    out.push(`尺码 ${before.size || '空'} → ${after.size || '空'}`);
  }
  if (before.style_no !== after.style_no) {
    out.push(`款号 ${before.style_no || '空'} → ${after.style_no || '空'}`);
  }
  if (before.unit !== after.unit) {
    out.push(`单位 ${before.unit || '空'} → ${after.unit || '空'}`);
  }
  if (before.delivery_date !== after.delivery_date) {
    out.push(`交期 ${before.delivery_date || '空'} → ${after.delivery_date || '空'}`);
  }
  if (before.puller !== after.puller || before.zipper_teeth !== after.zipper_teeth || before.code_band !== after.code_band) {
    out.push('拉链参数已调整');
  }
  if (before.remark !== after.remark) {
    out.push(`备注 ${before.remark || '空'} → ${after.remark || '空'}`);
  }
  return out;
}

export function buildRevisionDiff(beforeRows: NormalizedLine[], afterRows: NormalizedLine[], oldTotal: number) {
  const beforeById = new Map<number, NormalizedLine>();
  for (const r of beforeRows) {
    if (r.id != null) beforeById.set(r.id, r);
  }
  const keptIds = new Set<number>();
  const added: NormalizedLine[] = [];
  const changed: Array<{
    id: number;
    item_name: string;
    before: NormalizedLine;
    after: NormalizedLine;
    changes: string[];
  }> = [];
  let unchangedCount = 0;

  for (const after of afterRows) {
    if (after.id != null && beforeById.has(after.id)) {
      keptIds.add(after.id);
      const before = beforeById.get(after.id)!;
      const changes = describeLineChanges(before, after);
      if (changes.length) {
        changed.push({ id: after.id, item_name: after.item_name, before, after, changes });
      } else {
        unchangedCount++;
      }
    } else {
      added.push(after);
    }
  }
  const removed = beforeRows.filter((r) => r.id != null && !keptIds.has(r.id));
  const newTotal = r4(afterRows.reduce((s, r) => s + r.amount, 0));
  const diffTotal = r4(newTotal - r4(oldTotal));
  const orderChanged =
    added.length === 0 &&
    removed.length === 0 &&
    changed.length === 0 &&
    beforeRows.length === afterRows.length &&
    beforeRows.some((b, idx) => b.id !== afterRows[idx].id);

  return {
    old_total: r4(oldTotal),
    new_total: newTotal,
    diff_total: diffTotal,
    added,
    removed,
    changed,
    unchanged_count: unchangedCount,
    has_changes: added.length > 0 || removed.length > 0 || changed.length > 0 || orderChanged,
  };
}

@Injectable()
export class ContractRevisionService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly changeLog: ChangeLogService,
  ) {}

  private async lockContract(manager: EntityManager, id: number): Promise<Contract> {
    const contract = await manager.findOne(Contract, {
      where: { ...companyWhere(), id, deleted: 0 },
      lock: { mode: 'pessimistic_write' },
    });
    if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);
    return contract;
  }

  private async validateRevisionInput(
    manager: EntityManager,
    contract: Contract,
    oldRows: ContractMaterial[],
    materialsDto: ReviseContractMaterialDto[],
  ) {
    if (contract.status === ContractStatus.CANCELLED) {
      throw new BadRequestException('已作废的合同不可变更明细与单价');
    }
    if (!ELIGIBLE_PORTAL_STATUSES.includes(contract.portal_status)) {
      if (contract.portal_status === ContractPortalStatus.DRAFT) {
        throw new BadRequestException('草稿合同请直接编辑保存，无需走已签合同变更流程');
      }
      if (contract.portal_status === ContractPortalStatus.PUSHED) {
        throw new BadRequestException('尚未盖章的合同请先「撤销推送」回草稿修改后重新推送');
      }
      throw new BadRequestException('已完成（全部开票完结）的合同不可变更明细；如需更正请先联系财务处理关联对账单');
    }
    if (contract.order_id) {
      const order = await manager.findOne(OrderMain, {
        where: { ...companyWhere(), id: contract.order_id, deleted: 0 },
      });
      if (order?.settled_at) {
        throw new BadRequestException('关联订单已结清，不可变更合同明细与单价');
      }
    }
    if (!materialsDto?.length) {
      throw new BadRequestException('合同明细不能为空');
    }

    const oldById = new Map<number, ContractMaterial>();
    for (const r of oldRows) oldById.set(Number(r.id), r);

    const seenIds = new Set<number>();
    const afterRows: NormalizedLine[] = [];
    for (let i = 0; i < materialsDto.length; i++) {
      const item = materialsDto[i];
      const name = String(item.item_name ?? '').trim();
      if (!name) throw new BadRequestException(`第 ${i + 1} 行品名不能为空`);
      if (!(Number(item.qty) > 0)) throw new BadRequestException(`第 ${i + 1} 行「${name}」数量必须大于 0`);
      if (!(Number(item.unit_price) >= 0)) throw new BadRequestException(`第 ${i + 1} 行「${name}」单价不能为负数`);
      let prev: ContractMaterial | undefined;
      if (item.id != null) {
        const lid = Number(item.id);
        if (!oldById.has(lid)) {
          throw new BadRequestException(`明细行 #${lid} 不属于当前合同，请刷新后重试`);
        }
        if (seenIds.has(lid)) {
          throw new BadRequestException(`提交中存在重复的明细行 #${lid}`);
        }
        seenIds.add(lid);
        prev = oldById.get(lid);
      }
      afterRows.push(fromDto(item, i, prev));
    }

    const beforeRows = oldRows.map((r, i) => fromEntity(r, i));
    const diff = buildRevisionDiff(beforeRows, afterRows, +contract.total_amount);
    if (!diff.has_changes) {
      throw new BadRequestException('合同明细与单价未发生变化，无需提交变更');
    }

    // 被删除的明细行校验：若已存在未驳回的发货记录，禁止删除（允许保留并改单价或数量）
    if (diff.removed.length) {
      const removedIds = diff.removed.map((r) => r.id!).filter(Boolean);
      const used: Array<{ material_id: string | number; ship_no: string | null }> = await manager.query(
        `SELECT DISTINCT csi.material_id, cs.ship_no
           FROM contract_shipment_item csi
           JOIN contract_shipment cs ON cs.id = csi.shipment_id
          WHERE cs.contract_id = ? AND cs.approval_status <> 'REJECTED' AND csi.material_id IN (?)`,
        [contract.id, removedIds],
      );
      if (used.length) {
        const hitIds = new Set(used.map((u) => Number(u.material_id)));
        const names = diff.removed.filter((r) => r.id != null && hitIds.has(r.id)).map((r) => r.item_name);
        throw new BadRequestException(
          `明细「${names.join('、')}」已有发货记录，不可删除（可保留该行并调整单价或数量）`,
        );
      }
    }

    // 资金安全下限校验：变更后合同总额不得低于本合同已绑定预付款与已实付货款合计
    const balance = await readContractPrepaymentBalances(manager, Number(contract.factory_id), [Number(contract.id)]);
    const row = balance.contracts[0];
    if (row) {
      const prepaid = r4(Number(row.prepaid_amount) || 0);
      const cashPaid = r4(Number(row.cash_paid_amount) || 0);
      const committed = r4(prepaid + cashPaid);
      if (committed > 0 && diff.new_total < committed - 0.01) {
        throw new BadRequestException(
          `变更后合同总额 ${diff.new_total.toFixed(2)} 低于本合同已绑定预付款与已实付合计 ${committed.toFixed(2)}（预付 ${prepaid.toFixed(2)}，实付 ${cashPaid.toFixed(2)}），不可调低至此金额`,
        );
      }
    }

    return { beforeRows, afterRows, diff };
  }

  /** 提交已签合同明细/单价变更申请（待主管审批后生效） */
  async submit(contractId: number, dto: CreateContractRevisionDto, user: Actor) {
    const reason = String(dto.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写合同变更原因');
    const syncUnreconciled = dto.sync_unreconciled_shipments !== false;

    return this.dataSource.transaction(async (manager) => {
      const contract = await this.lockContract(manager, contractId);
      const pending = await manager.query(
        "SELECT id FROM contract_revision WHERE contract_id = ? AND state = 'PENDING' LIMIT 1 FOR UPDATE",
        [contract.id],
      );
      if (pending.length) {
        throw new ConflictException('该合同已有待主管审批的变更申请，请先等待审批或撤回后再提交');
      }

      const oldRows = await manager.find(ContractMaterial, {
        where: { contract_id: contract.id },
        order: { sort_order: 'ASC', id: 'ASC' },
      });
      const { beforeRows, afterRows, diff } = await this.validateRevisionInput(
        manager,
        contract,
        oldRows,
        dto.materials,
      );

      const shipments = await manager.find(ContractShipment, { where: { contract_id: contract.id } });
      const activeShipments = shipments.filter((s) => s.approval_status !== 'REJECTED');
      const unreconciledCount = activeShipments.filter((s) => !s.reconcile_id).length;
      const reconciledCount = activeShipments.filter((s) => !!s.reconcile_id).length;

      const details = {
        base_hash: materialsDigest(oldRows, contract.total_amount),
        before_materials: beforeRows,
        after_materials: afterRows,
        old_total: diff.old_total,
        new_total: diff.new_total,
        diff_total: diff.diff_total,
        diff: {
          added: diff.added,
          removed: diff.removed,
          changed: diff.changed,
          unchanged_count: diff.unchanged_count,
        },
        unreconciled_count: unreconciledCount,
        reconciled_count: reconciledCount,
        synced_shipments: [] as Array<Record<string, unknown>>,
      };

      const insertRes: any = await manager.query(
        `INSERT INTO contract_revision
           (contract_id, company_id, actor_id, state, reason, sync_unreconciled_shipments, details)
         VALUES (?, ?, ?, 'PENDING', ?, ?, ?)`,
        [
          contract.id,
          contract.company_id ?? null,
          user.id,
          reason,
          syncUnreconciled ? 1 : 0,
          JSON.stringify(details),
        ],
      );
      const revisionId = Number(insertRes?.insertId ?? 0);

      await manager.save(
        ContractPortalLog,
        manager.create(ContractPortalLog, {
          contract_id: contract.id,
          action: 'REVISE_SUBMIT',
          operator: user.username || String(user.id),
          operator_type: PortalOperatorType.INTERNAL,
          remark: `提交合同明细/单价变更申请（待主管审批）：原总额 ${diff.old_total.toFixed(2)} → 拟变更为 ${diff.new_total.toFixed(2)}；原因：${reason}`,
        }),
      );

      return {
        id: revisionId,
        contract_id: Number(contract.id),
        state: 'PENDING' as ContractRevisionState,
        reason,
        sync_unreconciled_shipments: syncUnreconciled,
        details,
      };
    });
  }

  /** 主管审批通过并生效 */
  async approve(contractId: number, revisionId: number, user: Actor, remark?: string) {
    let logChange: { oldTotal: number; newTotal: number; reason: string } | null = null;
    const out = await this.dataSource.transaction(async (manager) => {
      const contract = await this.lockContract(manager, contractId);
      const [rev] = await manager.query(
        "SELECT * FROM contract_revision WHERE id = ? AND contract_id = ? AND state = 'PENDING' FOR UPDATE",
        [revisionId, contract.id],
      );
      if (!rev) throw new ConflictException('该变更申请已处理或不存在，请刷新页面核对');
      if (rev.company_id != null && contract.company_id != null && Number(rev.company_id) !== Number(contract.company_id)) {
        throw new ConflictException('合同归属公司已变化，请驳回后重新提交变更');
      }

      const details = parseJson(rev.details) ?? {};
      const oldRows = await manager.find(ContractMaterial, {
        where: { contract_id: contract.id },
        order: { sort_order: 'ASC', id: 'ASC' },
      });
      if (details.base_hash && details.base_hash !== materialsDigest(oldRows, contract.total_amount)) {
        throw new ConflictException('合同明细在审批前已发生变化，请驳回后重新核对提交');
      }

      const submittedMaterials: ReviseContractMaterialDto[] = (details.after_materials ?? []).map((m: any, idx: number) => ({
        id: m.id ?? undefined,
        item_name: m.item_name,
        spec: m.spec ?? undefined,
        puller: m.puller ?? undefined,
        zipper_teeth: m.zipper_teeth ?? undefined,
        code_band: m.code_band ?? undefined,
        unit: m.unit ?? undefined,
        color: m.color ?? undefined,
        size: m.size ?? undefined,
        style_no: m.style_no ?? undefined,
        delivery_date: m.delivery_date ?? undefined,
        photo_url: m.photo_url ?? undefined,
        qty_source: m.qty_source ?? undefined,
        remark: m.remark ?? undefined,
        unit_price: Number(m.unit_price),
        qty: Number(m.qty),
        sort_order: m.sort_order ?? idx,
      }));
      const { afterRows, diff } = await this.validateRevisionInput(manager, contract, oldRows, submittedMaterials);

      // 1. 原地更新/新增/删除合同明细，保留未删除行的 id 与 order_material_id（确保发货与订单溯源不断裂）
      const oldById = new Map<number, ContractMaterial>(oldRows.map((r) => [Number(r.id), r]));
      const updatedById = new Map<number, ContractMaterial>();

      if (diff.removed.length) {
        const removedIds = diff.removed.map((r) => r.id!).filter(Boolean);
        // 清理已驳回批次明细对已删行的陈旧外键引用，再删材料行
        await manager.query(
          'UPDATE contract_shipment_item SET material_id = NULL WHERE material_id IN (?)',
          [removedIds],
        );
        await manager.delete(ContractMaterial, { id: In(removedIds), contract_id: contract.id });
      }

      const finalMaterials: ContractMaterial[] = [];
      for (let i = 0; i < afterRows.length; i++) {
        const line = afterRows[i];
        if (line.id != null && oldById.has(line.id)) {
          const entity = oldById.get(line.id)!;
          entity.sort_order = i;
          entity.item_name = line.item_name;
          entity.spec = line.spec as any;
          entity.puller = line.puller as any;
          entity.zipper_teeth = line.zipper_teeth as any;
          entity.code_band = line.code_band as any;
          entity.unit = line.unit as any;
          entity.color = line.color as any;
          entity.size = line.size as any;
          entity.style_no = line.style_no as any;
          entity.delivery_date = line.delivery_date as any;
          entity.photo_url = line.photo_url as any;
          entity.qty_source = line.qty_source as any;
          entity.remark = line.remark as any;
          entity.unit_price = line.unit_price;
          entity.qty = line.qty;
          entity.amount = line.amount;
          const saved = await manager.save(ContractMaterial, entity);
          updatedById.set(Number(saved.id), saved);
          finalMaterials.push(saved);
        } else {
          const created = manager.create(ContractMaterial, {
            contract_id: contract.id,
            sort_order: i,
            item_name: line.item_name,
            spec: line.spec as any,
            puller: line.puller as any,
            zipper_teeth: line.zipper_teeth as any,
            code_band: line.code_band as any,
            unit: line.unit as any,
            color: line.color as any,
            size: line.size as any,
            style_no: line.style_no as any,
            delivery_date: line.delivery_date as any,
            photo_url: line.photo_url as any,
            qty_source: line.qty_source ?? '变更补加',
            remark: line.remark as any,
            unit_price: line.unit_price,
            qty: line.qty,
            amount: line.amount,
            order_material_id: null,
          });
          const saved = await manager.save(ContractMaterial, created);
          updatedById.set(Number(saved.id), saved);
          finalMaterials.push(saved);
        }
      }

      // 2. 更新合同总额与有效快照（保留首次盖章的原始快照于 original_snapshot）
      const prevSnap = parseJson(contract.snapshot_json) ?? {};
      const originalSnap = prevSnap.original_snapshot ?? (Object.keys(prevSnap).length ? {
        total_amount: prevSnap.total_amount,
        materials: prevSnap.materials,
        stamped_at: prevSnap.stamped_at,
      } : null);
      const prevRevs = Array.isArray(prevSnap.revisions) ? prevSnap.revisions : [];
      const appliedAt = new Date().toISOString();
      contract.total_amount = diff.new_total;
      contract.snapshot_json = {
        ...prevSnap,
        ...(originalSnap ? { original_snapshot: originalSnap } : {}),
        contract_no: contract.contract_no,
        type: contract.type,
        factory_id: contract.factory_id,
        order_id: contract.order_id,
        total_amount: diff.new_total,
        currency: contract.currency,
        materials: finalMaterials.map((m) => ({
          id: Number(m.id),
          item_name: m.item_name,
          spec: m.spec,
          unit: m.unit,
          unit_price: +m.unit_price,
          qty: +m.qty,
          amount: +m.amount,
        })),
        revisions: [
          ...prevRevs,
          {
            revision_id: Number(rev.id),
            applied_at: appliedAt,
            reason: rev.reason,
            old_total: diff.old_total,
            new_total: diff.new_total,
          },
        ],
      };
      await manager.save(Contract, contract);

      // 3. 若勾选了「同步未对账发货批次」，仅重算 reconcile_id IS NULL 且未驳回的批次；已对账批次严禁改写
      const syncedShipments: Array<{
        shipment_id: number;
        ship_no: string | null;
        old_unit_price: number | null;
        new_unit_price: number | null;
        old_amount: number | null;
        new_amount: number | null;
      }> = [];

      if (Number(rev.sync_unreconciled_shipments) === 1) {
        const candidates = await manager.find(ContractShipment, {
          where: { contract_id: contract.id },
          lock: { mode: 'pessimistic_write' },
          order: { id: 'ASC' },
        });
        const targets = candidates.filter((s) => !s.reconcile_id && s.approval_status !== 'REJECTED');
        const newContractQty = r4(finalMaterials.reduce((sum, m) => sum + +m.qty, 0));
        const newWeightedAvg = newContractQty > 0 ? r4(diff.new_total / newContractQty) : null;

        for (const batch of targets) {
          const oldUnitPrice = batch.snapshot_unit_price != null ? r4(+batch.snapshot_unit_price) : null;
          const oldAmount = batch.amount != null ? r4(+batch.amount) : null;
          const batchItems = await manager.find(ContractShipmentItem, {
            where: { shipment_id: batch.id },
          });
          let nextAmount: number | null = oldAmount;
          let nextUnitPrice: number | null = oldUnitPrice;

          if (batchItems.length) {
            let lineSum = 0;
            let allPriced = true;
            for (const item of batchItems) {
              const mat = item.material_id != null ? updatedById.get(Number(item.material_id)) : undefined;
              if (mat) {
                const up = r4(+mat.unit_price);
                const amt = r4(up * +item.qty);
                item.item_name = mat.item_name;
                item.unit_price = up;
                item.amount = amt;
                await manager.save(ContractShipmentItem, item);
                lineSum += amt;
              } else if (item.amount != null) {
                lineSum += r4(+item.amount);
              } else {
                allPriced = false;
              }
            }
            if (allPriced) {
              nextAmount = r4(lineSum);
              nextUnitPrice = +batch.qty > 0 ? r4(nextAmount / +batch.qty) : null;
            }
          } else if (newWeightedAvg != null) {
            nextUnitPrice = newWeightedAvg;
            nextAmount = r4(newWeightedAvg * +batch.qty);
          }

          if (nextUnitPrice !== oldUnitPrice || nextAmount !== oldAmount) {
            batch.snapshot_unit_price = nextUnitPrice as any;
            batch.amount = nextAmount as any;
            await manager.save(ContractShipment, batch);
            syncedShipments.push({
              shipment_id: Number(batch.id),
              ship_no: batch.ship_no ?? null,
              old_unit_price: oldUnitPrice,
              new_unit_price: nextUnitPrice,
              old_amount: oldAmount,
              new_amount: nextAmount,
            });
          }
        }
      }

      // 4. 更新变更记录为 APPLIED
      const nextDetails = { ...details, synced_shipments: syncedShipments };
      const cleanRemark = normStr(remark);
      await manager.query(
        `UPDATE contract_revision
            SET state = 'APPLIED', reviewer_id = ?, review_remark = ?, reviewed_at = NOW(), details = ?
          WHERE id = ?`,
        [user.id, cleanRemark, JSON.stringify(nextDetails), rev.id],
      );

      // 5. 若关联订单已有已确认结算单，标记待重算
      if (contract.order_id) {
        await manager.query(
          `UPDATE settlement SET needs_recalc = 1
            WHERE order_id = ? AND status = 'CONFIRMED' AND deleted = 0${companySql()}`,
          [contract.order_id],
        );
      }

      // 6. 写门户操作日志（供应商和内部均可查证）
      const syncNote = syncedShipments.length
        ? `；同步重算未对账发货批次 ${syncedShipments.map((s) => s.ship_no || `#${s.shipment_id}`).join('、')}`
        : '';
      await manager.save(
        ContractPortalLog,
        manager.create(ContractPortalLog, {
          contract_id: contract.id,
          action: 'REVISE',
          operator: user.username || String(user.id),
          operator_type: PortalOperatorType.INTERNAL,
          remark: `合同明细/单价变更已审批生效：原总额 ${diff.old_total.toFixed(2)} → 现总额 ${diff.new_total.toFixed(2)}；原因：${rev.reason}${syncNote}`,
        }),
      );

      logChange = { oldTotal: diff.old_total, newTotal: diff.new_total, reason: rev.reason };
      return {
        approved: true,
        revision_id: Number(rev.id),
        old_total: diff.old_total,
        new_total: diff.new_total,
        synced_shipments: syncedShipments,
      };
    });

    if (logChange) {
      await this.changeLog.record(
        'CONTRACT',
        contractId,
        [{
          field: 'contract_revision',
          old: `总额 ${logChange.oldTotal.toFixed(2)}`,
          new: `总额 ${logChange.newTotal.toFixed(2)}（原因：${logChange.reason}）`,
        }],
        user.id,
      );
    }
    return out;
  }

  /** 主管驳回待审变更 */
  async reject(contractId: number, revisionId: number, user: Actor, remark?: string) {
    const cleanRemark = String(remark ?? '').trim();
    if (!cleanRemark) throw new BadRequestException('请填写驳回原因');
    return this.dataSource.transaction(async (manager) => {
      const contract = await this.lockContract(manager, contractId);
      const [rev] = await manager.query(
        "SELECT * FROM contract_revision WHERE id = ? AND contract_id = ? AND state = 'PENDING' FOR UPDATE",
        [revisionId, contract.id],
      );
      if (!rev) throw new ConflictException('该变更申请已处理或不存在，请刷新页面核对');
      await manager.query(
        `UPDATE contract_revision
            SET state = 'REJECTED', reviewer_id = ?, review_remark = ?, reviewed_at = NOW()
          WHERE id = ?`,
        [user.id, cleanRemark, rev.id],
      );
      await manager.save(
        ContractPortalLog,
        manager.create(ContractPortalLog, {
          contract_id: contract.id,
          action: 'REVISE_REJECT',
          operator: user.username || String(user.id),
          operator_type: PortalOperatorType.INTERNAL,
          remark: `主管驳回合同明细/单价变更申请：${cleanRemark}`,
        }),
      );
      return { rejected: true, revision_id: Number(rev.id) };
    });
  }

  /** 撤回待审变更（提交人本人或管理员/主管） */
  async cancel(contractId: number, revisionId: number, user: Actor) {
    return this.dataSource.transaction(async (manager) => {
      const contract = await this.lockContract(manager, contractId);
      const [rev] = await manager.query(
        "SELECT * FROM contract_revision WHERE id = ? AND contract_id = ? AND state = 'PENDING' FOR UPDATE",
        [revisionId, contract.id],
      );
      if (!rev) throw new ConflictException('该变更申请已处理或不存在，请刷新页面核对');
      if (!isAdminRole(user.role) && Number(rev.actor_id) !== Number(user.id)) {
        throw new ForbiddenException('只有变更提交人本人或主管/管理员可以撤回待审变更');
      }
      await manager.query(
        `UPDATE contract_revision
            SET state = 'CANCELLED', reviewer_id = ?, reviewed_at = NOW()
          WHERE id = ?`,
        [user.id, rev.id],
      );
      await manager.save(
        ContractPortalLog,
        manager.create(ContractPortalLog, {
          contract_id: contract.id,
          action: 'REVISE_CANCEL',
          operator: user.username || String(user.id),
          operator_type: PortalOperatorType.INTERNAL,
          remark: '撤回待审批的合同明细/单价变更申请',
        }),
      );
      return { cancelled: true, revision_id: Number(rev.id) };
    });
  }

  /** 查询合同全部变更历史（管理端用） */
  async history(contractId: number) {
    const contract = await this.dataSource.manager.findOne(Contract, {
      where: { ...companyWhere(), id: contractId, deleted: 0 },
    });
    if (!contract) throw new NotFoundException(`合同 #${contractId} 不存在`);
    return this.loadHistoryForContract(Number(contract.id));
  }

  async loadHistoryForContract(contractId: number) {
    const rows = await this.dataSource.query(
      `SELECT r.id, r.contract_id, r.actor_id, r.state, r.reason, r.sync_unreconciled_shipments,
              r.details, r.reviewer_id, r.review_remark, r.created_at, r.reviewed_at,
              COALESCE(u.real_name, u.username) AS actor_name,
              COALESCE(v.real_name, v.username) AS reviewer_name
         FROM contract_revision r
         LEFT JOIN sys_user u ON u.id = r.actor_id
         LEFT JOIN sys_user v ON v.id = r.reviewer_id
        WHERE r.contract_id = ?
        ORDER BY r.id DESC`,
      [contractId],
    );
    if (!Array.isArray(rows)) return [];
    return rows.map((r: any) => ({
      id: Number(r.id),
      contract_id: Number(r.contract_id),
      actor_id: Number(r.actor_id),
      actor_name: r.actor_name ?? null,
      reviewer_id: r.reviewer_id != null ? Number(r.reviewer_id) : null,
      reviewer_name: r.reviewer_name ?? null,
      state: r.state as ContractRevisionState,
      reason: r.reason,
      review_remark: r.review_remark ?? null,
      sync_unreconciled_shipments: Number(r.sync_unreconciled_shipments) === 1,
      details: parseJson(r.details) ?? {},
      created_at: r.created_at,
      reviewed_at: r.reviewed_at ?? null,
    }));
  }

  /** 批量查询合同列表所需的变更徽标摘要（待审 ID 与已生效次数） */
  async summariesByContractIds(contractIds: number[]): Promise<Map<number, { pending_revision_id: number | null; revision_count: number }>> {
    const map = new Map<number, { pending_revision_id: number | null; revision_count: number }>();
    const ids = [...new Set(contractIds.map(Number).filter((n) => n > 0))];
    if (!ids.length) return map;
    const rows = await this.dataSource.query(
      `SELECT contract_id,
              MAX(CASE WHEN state = 'PENDING' THEN id ELSE NULL END) AS pending_id,
              SUM(CASE WHEN state = 'APPLIED' THEN 1 ELSE 0 END) AS applied_cnt
         FROM contract_revision
        WHERE contract_id IN (?) AND state IN ('PENDING', 'APPLIED')
        GROUP BY contract_id`,
      [ids],
    );
    if (!Array.isArray(rows)) return map;
    for (const r of rows) {
      map.set(Number(r.contract_id), {
        pending_revision_id: r.pending_id != null ? Number(r.pending_id) : null,
        revision_count: Number(r.applied_cnt ?? 0) || 0,
      });
    }
    return map;
  }
}
