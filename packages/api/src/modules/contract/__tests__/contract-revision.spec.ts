import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { ContractPortalStatus, ContractType, UserRole } from '@i9/types';
import { ContractRevisionService, buildRevisionDiff, materialsDigest } from '../contract-revision.service';
import { Contract, ContractStatus } from '../contract.entity';
import { ContractMaterial } from '../contract-material.entity';
import { ContractShipment } from '../contract-shipment.entity';
import { ContractShipmentItem } from '../contract-shipment-item.entity';
import { OrderMain } from '../../order/order-main.entity';
import { ContractController } from '../contract.controller';
import { ROLES_KEY } from '../../../common/decorators/roles.decorator';
import { MENU_ACCESS_KEY } from '../../../common/guards/menu.guard';
import { maskContract } from '../../../common/masking/field-mask';
import * as balanceMod from '../../payment/contract-prepayment-balance';

jest.mock('../../payment/contract-prepayment-balance', () => ({
  readContractPrepaymentBalances: jest.fn(),
}));

const mockedBalance = balanceMod.readContractPrepaymentBalances as jest.Mock;

function makeContract(over: Partial<Contract> = {}): Contract {
  return {
    id: 494,
    contract_no: 'HT-20261127-001',
    type: ContractType.PROCESS,
    factory_id: 168,
    order_id: 190,
    company_id: 3,
    total_amount: 156103,
    currency: 'CNY',
    portal_status: ContractPortalStatus.SHIPPING,
    status: ContractStatus.ACTIVE,
    snapshot_json: {
      contract_no: 'HT-20261127-001',
      total_amount: 156103,
      materials: [{ item_name: '加工费', unit_price: 18.5, qty: 8438, amount: 156103 }],
      stamped_at: '2026-11-27T05:50:01.000Z',
    },
    revised: 0,
    deleted: 0,
    ...over,
  } as any;
}

function makeMat(over: Partial<ContractMaterial> = {}): ContractMaterial {
  return {
    id: 3318,
    contract_id: 494,
    sort_order: 0,
    item_name: '加工费',
    spec: null,
    puller: null,
    zipper_teeth: null,
    code_band: null,
    unit: '件',
    color: null,
    size: null,
    style_no: 'I27.200.10019',
    delivery_date: '2026-11-17' as any,
    photo_url: null,
    qty_source: '大货数',
    remark: null,
    unit_price: 18.5,
    qty: 6038,
    amount: 111703,
    order_material_id: 901,
    ...over,
  } as any;
}

describe('ContractRevisionService 已签合同明细与单价变更', () => {
  let service: ContractRevisionService;
  let changeLog: { record: jest.Mock };
  let manager: any;
  let dataSource: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedBalance.mockResolvedValue({
      contracts: [{ contract_id: 494, prepaid_amount: 0, cash_paid_amount: 0, remaining: 156103 }],
      group_remaining: 156103,
      issues: [],
      unlinked_cash_count: 0,
    });
    changeLog = { record: jest.fn().mockResolvedValue(undefined) };
    manager = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((_e, v) => ({ ...v })),
      save: jest.fn().mockImplementation((_e, v) => Promise.resolve({ ...v, id: v.id ?? 5001 })),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn().mockResolvedValue([]),
    };
    dataSource = {
      transaction: jest.fn().mockImplementation((cb: any) => cb(manager)),
      query: jest.fn().mockResolvedValue([]),
      manager: { findOne: jest.fn() },
    };
    service = new ContractRevisionService(dataSource, changeLog as any);
  });

  it('submit：草稿/待盖章/已完成/已作废/已结清订单合同均拒绝走变更通道', async () => {
    const dto = {
      reason: '调整单价',
      materials: [{ id: 3318, item_name: '加工费', unit: '件', qty: 6038, unit_price: 17.5 }],
    };

    for (const st of [ContractPortalStatus.DRAFT, ContractPortalStatus.PUSHED, ContractPortalStatus.COMPLETED]) {
      manager.findOne.mockImplementation((entity: any) => {
        if (entity === Contract) return Promise.resolve(makeContract({ portal_status: st }));
        if (entity === OrderMain) return Promise.resolve({ id: 190, settled_at: null });
        return Promise.resolve(null);
      });
      await expect(service.submit(494, dto, { id: 7, username: 'daisy' })).rejects.toThrow(BadRequestException);
    }

    // 已结清订单拒绝
    manager.findOne.mockImplementation((entity: any) => {
      if (entity === Contract) return Promise.resolve(makeContract({ portal_status: ContractPortalStatus.RECONCILED }));
      if (entity === OrderMain) return Promise.resolve({ id: 190, settled_at: new Date() });
      return Promise.resolve(null);
    });
    await expect(service.submit(494, dto, { id: 7, username: 'daisy' })).rejects.toThrow('关联订单已结清');
  });

  it('submit：已有待审批变更、明细未变化、删掉已有发货的行、总额低于预付+实付均拦截', async () => {
    const row1 = makeMat({ id: 3318, unit_price: 18.5, qty: 6038, amount: 111703 });
    const row2 = makeMat({ id: 3319, unit_price: 18.5, qty: 2400, amount: 44400 });
    manager.findOne.mockImplementation((entity: any) => {
      if (entity === Contract) return Promise.resolve(makeContract());
      if (entity === OrderMain) return Promise.resolve({ id: 190, settled_at: null });
      return Promise.resolve(null);
    });
    manager.find.mockImplementation((entity: any) => {
      if (entity === ContractMaterial) return Promise.resolve([row1, row2]);
      return Promise.resolve([]);
    });

    // 1. 已有待审变更 → ConflictException
    manager.query.mockResolvedValueOnce([{ id: 88 }]);
    await expect(service.submit(494, {
      reason: '改价',
      materials: [{ id: 3318, item_name: '加工费', qty: 6038, unit_price: 17.5 }],
    }, { id: 7 })).rejects.toThrow(ConflictException);

    // 2. 明细未变化 → BadRequestException
    manager.query.mockResolvedValue([]);
    await expect(service.submit(494, {
      reason: '无变化',
      materials: [
        { id: 3318, item_name: '加工费', unit: '件', style_no: 'I27.200.10019', delivery_date: '2026-11-17', qty_source: '大货数', qty: 6038, unit_price: 18.5 },
        { id: 3319, item_name: '加工费', unit: '件', style_no: 'I27.200.10019', delivery_date: '2026-11-17', qty_source: '大货数', qty: 2400, unit_price: 18.5 },
      ],
    }, { id: 7 })).rejects.toThrow('未发生变化');

    // 3. 删除已有发货记录的明细行 → BadRequestException
    manager.query.mockImplementation((sql: string) => {
      if (sql.includes('contract_shipment_item')) return Promise.resolve([{ material_id: 3319, ship_no: 'FH-1' }]);
      return Promise.resolve([]);
    });
    await expect(service.submit(494, {
      reason: '删行',
      materials: [{ id: 3318, item_name: '加工费', qty: 6038, unit_price: 18.5 }],
    }, { id: 7 })).rejects.toThrow('已有发货记录，不可删除');

    // 4. 变更后总额低于已付+预付合计 → BadRequestException
    manager.query.mockResolvedValue([]);
    mockedBalance.mockResolvedValueOnce({
      contracts: [{ contract_id: 494, prepaid_amount: 100000, cash_paid_amount: 50000, remaining: 6103 }],
    });
    await expect(service.submit(494, {
      reason: '大幅降价',
      materials: [
        { id: 3318, item_name: '加工费', qty: 6038, unit_price: 15 },
        { id: 3319, item_name: '加工费', qty: 2400, unit_price: 15 },
      ],
    }, { id: 7 })).rejects.toThrow('低于本合同已绑定预付款与已实付合计');
  });

  it('approve：原地更新明细保留 order_material_id、保留原始快照、只重算未对账发货批次、不动已对账批次并标结算待重算', async () => {
    const contract = makeContract();
    const row1 = makeMat({ id: 3318, unit_price: 18.5, qty: 6038, amount: 111703, order_material_id: 901 });
    const row2 = makeMat({ id: 3319, unit_price: 18.5, qty: 2400, amount: 44400, order_material_id: 902 });
    const baseHash = materialsDigest([row1, row2], 156103);
    const afterMaterials = [
      { id: 3318, item_name: '加工费', unit: '件', style_no: 'I27.200.10019', qty: 6038, unit_price: 17.5, amount: 105665 },
      { id: 3319, item_name: '加工费', unit: '件', style_no: 'I27.200.10019', qty: 2500, unit_price: 17.5, amount: 43750 },
      { id: null, item_name: '特殊烫钻费', unit: '件', style_no: 'I27.200.10019', qty: 100, unit_price: 2, amount: 200 },
    ];
    const pendingRev = {
      id: 77,
      contract_id: 494,
      company_id: 3,
      actor_id: 7,
      state: 'PENDING',
      reason: '客户确认调价并加烫钻',
      sync_unreconciled_shipments: 1,
      details: JSON.stringify({ base_hash: baseHash, after_materials: afterMaterials }),
    };

    const reconciledShip = { id: 156, contract_id: 494, ship_no: 'FH-1', qty: 6038, snapshot_unit_price: 18.5, amount: 111703, approval_status: 'APPROVED', reconcile_id: 78 };
    const unreconciledShip = { id: 157, contract_id: 494, ship_no: 'FH-2', qty: 2400, snapshot_unit_price: 18.5, amount: 44400, approval_status: 'APPROVED', reconcile_id: null };
    const unreconciledItem = { id: 700, shipment_id: 157, material_id: 3319, item_name: '加工费', qty: 2400, unit_price: 18.5, amount: 44400 };

    manager.findOne.mockImplementation((entity: any) => {
      if (entity === Contract) return Promise.resolve(contract);
      if (entity === OrderMain) return Promise.resolve({ id: 190, settled_at: null });
      return Promise.resolve(null);
    });
    manager.find.mockImplementation((entity: any, opts?: any) => {
      if (entity === ContractMaterial) return Promise.resolve([row1, row2]);
      if (entity === ContractShipment) return Promise.resolve([reconciledShip, unreconciledShip]);
      if (entity === ContractShipmentItem) {
        return Promise.resolve(opts?.where?.shipment_id === 157 ? [unreconciledItem] : []);
      }
      return Promise.resolve([]);
    });
    manager.query.mockImplementation((sql: string) => {
      if (sql.includes('SELECT * FROM contract_revision')) return Promise.resolve([pendingRev]);
      return Promise.resolve([]);
    });

    const res = await service.approve(494, 77, { id: 5, username: 'supervisor_user', role: UserRole.SUPERVISOR }, '同意调价');

    expect(res.approved).toBe(true);
    expect(res.new_total).toBe(149615);
    expect(contract.total_amount).toBe(149615);
    expect(contract.revised).toBe(0); // 不污染「改版待重签」标记
    // 原始盖章快照被完整保留
    expect((contract.snapshot_json as any).original_snapshot.total_amount).toBe(156103);
    expect((contract.snapshot_json as any).total_amount).toBe(149615);
    // 已有行原地更新，order_material_id 不丢失
    expect(row1.unit_price).toBe(17.5);
    expect(row1.order_material_id).toBe(901);
    expect(row2.qty).toBe(2500);
    expect(row2.order_material_id).toBe(902);
    // 未对账批次已按新单价 17.5 重算，已对账批次原封不动
    expect(unreconciledItem.unit_price).toBe(17.5);
    expect(unreconciledItem.amount).toBe(42000);
    expect(unreconciledShip.snapshot_unit_price).toBe(17.5);
    expect(unreconciledShip.amount).toBe(42000);
    expect(reconciledShip.snapshot_unit_price).toBe(18.5);
    expect(reconciledShip.amount).toBe(111703);
    expect(res.synced_shipments).toHaveLength(1);
    expect(res.synced_shipments[0].ship_no).toBe('FH-2');
    // 标记确认结算单待重算 + 记录 change_log
    expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('UPDATE settlement SET needs_recalc = 1'), [190]);
    expect(changeLog.record).toHaveBeenCalledWith('CONTRACT', 494, expect.any(Array), 5);
  });

  it('reject 与 cancel：驳回必填原因，普通业务只能撤回本人提交的变更', async () => {
    manager.findOne.mockResolvedValue(makeContract());
    await expect(service.reject(494, 77, { id: 5, role: UserRole.SUPERVISOR }, '  ')).rejects.toThrow('请填写驳回原因');

    manager.query.mockResolvedValueOnce([{ id: 77, contract_id: 494, actor_id: 7, state: 'PENDING' }]);
    await expect(service.cancel(494, 77, { id: 9, role: UserRole.BUSINESS })).rejects.toThrow(ForbiddenException);

    manager.query.mockResolvedValueOnce([{ id: 77, contract_id: 494, actor_id: 7, state: 'PENDING' }]);
    const ok = await service.cancel(494, 77, { id: 7, role: UserRole.BUSINESS });
    expect(ok.cancelled).toBe(true);
  });

  it('接口角色与版师成本脱敏校验', () => {
    const submitRoles: string[] = Reflect.getMetadata(ROLES_KEY, (ContractController as any).prototype.submitRevision) ?? [];
    const approveRoles: string[] = Reflect.getMetadata(ROLES_KEY, (ContractController as any).prototype.approveRevision) ?? [];
    const rejectRoles: string[] = Reflect.getMetadata(ROLES_KEY, (ContractController as any).prototype.rejectRevision) ?? [];
    const listMenu: string[] = Reflect.getMetadata(MENU_ACCESS_KEY, (ContractController as any).prototype.listRevisions) ?? [];
    expect([...submitRoles].sort()).toEqual([UserRole.ADMIN, UserRole.BUSINESS].sort());
    expect([...approveRoles].sort()).toEqual([UserRole.ADMIN, UserRole.SUPERVISOR].sort());
    expect([...rejectRoles].sort()).toEqual([UserRole.ADMIN, UserRole.SUPERVISOR].sort());
    expect(listMenu).toEqual(['contracts']);

    const masked = maskContract({
      id: 494,
      total_amount: 149615,
      snapshot_json: {
        total_amount: 149615,
        original_snapshot: { total_amount: 156103, materials: [{ unit_price: 18.5, amount: 156103 }] },
        revisions: [{ old_total: 156103, new_total: 149615 }],
      },
      revisions: [{
        id: 77,
        details: {
          old_total: 156103,
          new_total: 149615,
          diff_total: -6488,
          diff: { changed: [{ before: { unit_price: 18.5, amount: 111703 }, after: { unit_price: 17.5, amount: 105665 }, changes: ['单价 18.5000 → 17.5000', '数量 6038 → 6000'] }] },
          synced_shipments: [{ old_unit_price: 18.5, new_unit_price: 17.5, old_amount: 44400, new_amount: 42000 }],
        },
      }],
    }, UserRole.PATTERNMAKER);

    expect(masked.total_amount).toBeNull();
    expect(masked.snapshot_json.original_snapshot.total_amount).toBeNull();
    expect(masked.snapshot_json.revisions[0].old_total).toBeNull();
    expect(masked.revisions[0].details.old_total).toBeNull();
    expect(masked.revisions[0].details.diff.changed[0].after.unit_price).toBeNull();
    expect(masked.revisions[0].details.diff.changed[0].changes).toEqual(['数量 6038 → 6000']);
    expect(masked.revisions[0].details.synced_shipments[0].new_amount).toBeNull();
  });

  it('buildRevisionDiff 精确识别新增、删除与单价/数量变更', () => {
    const diff = buildRevisionDiff(
      [{ id: 1, sort_order: 0, item_name: '面料A', spec: null, puller: null, zipper_teeth: null, code_band: null, unit: '米', color: '黑', size: null, style_no: 'S1', delivery_date: null, photo_url: null, qty_source: null, remark: null, unit_price: 20, qty: 100, amount: 2000 }],
      [
        { id: 1, sort_order: 0, item_name: '面料A', spec: null, puller: null, zipper_teeth: null, code_band: null, unit: '米', color: '黑', size: null, style_no: 'S1', delivery_date: null, photo_url: null, qty_source: null, remark: null, unit_price: 18, qty: 120, amount: 2160 },
        { id: null, sort_order: 1, item_name: '里布B', spec: null, puller: null, zipper_teeth: null, code_band: null, unit: '米', color: '黑', size: null, style_no: 'S1', delivery_date: null, photo_url: null, qty_source: '变更补加', remark: null, unit_price: 5, qty: 100, amount: 500 },
      ],
      2000,
    );
    expect(diff.has_changes).toBe(true);
    expect(diff.changed).toHaveLength(1);
    expect(diff.added).toHaveLength(1);
    expect(diff.new_total).toBe(2660);
    expect(diff.diff_total).toBe(660);
  });
});
