import { sampleCompanyWhere, companyWhere, companySql, currentCompanyId } from '../../common/company-scope';
import { userNames } from '../../common/utils/user-names';
import {
  Injectable, NotFoundException, BadRequestException, ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, FindOptionsWhere, Like, In, IsNull, Not, DataSource, EntityManager } from 'typeorm';
import { Reconciliation, ReconciliationStatus } from './reconciliation.entity';
import { ReconciliationShipment } from './reconciliation-shipment.entity';
import { ContractShipmentItem } from '../contract/contract-shipment-item.entity';
import { ReconciliationLaborItem } from './reconciliation-labor-item.entity';
import { ReconciliationExpenseItem } from './reconciliation-expense-item.entity';
import { Contract } from '../contract/contract.entity';
import { ContractShipment } from '../contract/contract-shipment.entity';
import { OrderMain } from '../order/order-main.entity';
import { SampleGarment } from '../sample/sample-garment.entity';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { ReconcileType, ContractPortalStatus, OrderStatus, SampleStatus, ContractType, UserRole, isAdminRole } from '@i9/types';
import { CreateReconciliationDto } from './dto/create-reconciliation.dto';
import { GenerateLaborDto } from './dto/generate-labor.dto';
import { QueryReconciliationDto } from './dto/query-reconciliation.dto';
import { UpdateReconciliationDraftDto } from './dto/update-reconciliation-draft.dto';
import { CreateDeductionLineDto } from './dto/create-reconciliation.dto';
import { returnToContract } from './return-to-contract';
import { lockPurchaseInvoiceNumber } from './purchase-invoice-number.entity';
import { releasedInvoiceNo, isDupInvoiceNoError } from './invoice-no.util';

// 金额统一四位小数：明细行先各自取整，再对取整后的行求和，表头总额 = 明细合计（B134）
const r4 = (n: number) => +Number(n).toFixed(4);

@Injectable()
export class ReconciliationService {
  constructor(
    @InjectRepository(Reconciliation) private readonly repo: Repository<Reconciliation>,
    @InjectRepository(ReconciliationShipment) private readonly shipmentRepo: Repository<ReconciliationShipment>,
    @InjectRepository(ReconciliationLaborItem) private readonly laborItemRepo: Repository<ReconciliationLaborItem>,
    @InjectRepository(ReconciliationExpenseItem) private readonly expenseItemRepo: Repository<ReconciliationExpenseItem>,
    private readonly numbering: NumberingService,
    private readonly dataSource: DataSource,
  ) {}

  reviewInbox(userId: number) {
    // 门户提交和主管退回均由归属业务员复核。只读本人待办，不包含可代办的单据。
    const scope = companyWhere();
    if (!scope.company_id || !Number.isSafeInteger(userId) || userId <= 0) {
      throw new ForbiddenException('请先登录并选择公司主体');
    }
    return this.repo.find({
      select: { id: true, reconcile_no: true, style_no: true, reviewed_at: true, updated_at: true },
      where: { ...scope, status: ReconciliationStatus.PENDING, created_by: userId, deleted: 0 },
      order: { updated_at: 'DESC', id: 'DESC' },
    });
  }

  approvalInbox(userId: number) {
    const pending = { ...companyWhere(), status: ReconciliationStatus.REVIEWED, deleted: 0 };
    return this.repo.find({
      select: { id: true, reconcile_no: true, style_no: true, reviewed_at: true },
      where: [
        { ...pending, reviewed_by: Not(userId) },
        { ...pending, reviewed_by: IsNull() },
      ],
      order: { reviewed_at: 'DESC', id: 'DESC' },
    });
  }

  private async checkInvoiceLock(manager: EntityManager, number: string, ignoreId?: number) {
    const splitOwner = await lockPurchaseInvoiceNumber(manager, number);
    const records = await manager.query('SELECT id,reconcile_no,company_id FROM reconciliation WHERE (invoice_no=? OR id=?) AND deleted=0 FOR UPDATE',[number, splitOwner]);
    const dup = records.find((row:any)=>Number(row.id)!==Number(ignoreId));
    if (!dup) return;
    if (currentCompanyId() && Number(dup.company_id)!==currentCompanyId()) throw new BadRequestException('该发票号已登记，请核对发票');
    throw new BadRequestException(`发票号 ${number} 已被对账单 ${dup.reconcile_no} 使用（防重复付）`);
  }

  async create(dto: CreateReconciliationDto, createdBy: number): Promise<Reconciliation> {
    if (dto.invoice_no) dto.invoice_no = dto.invoice_no.trim();
    // 发票号全局查重，防止同一发票重复对账/重复付款（设计稿 G3）
    if (dto.invoice_no) {
      const dup = await this.repo.findOne({ where: { invoice_no: dto.invoice_no, deleted: 0 } });
      if (dup) {
        if (currentCompanyId() && Number(dup.company_id) !== currentCompanyId()) throw new BadRequestException('该发票号已登记，请核对发票');
        throw new BadRequestException(`发票号 ${dto.invoice_no} 已被对账单 ${dup.reconcile_no} 使用（防重复付）`);
      }
    }

    // 补料对账并入原合同(业务勾选):补料(SUPPLEMENT)合同的货款在核算上归母合同名下——
    // 结算按订单聚合不受影响(母/补料同订单),此处影响对账单的合同归属与门户展示口径
    let effectiveContractId = dto.contract_id;
    if (dto.merge_into_parent && dto.contract_id) {
      const child = await this.dataSource.getRepository(Contract).findOne({ where: { ...companyWhere(), id: dto.contract_id, deleted: 0 } });
      if (child?.type === ContractType.SUPPLEMENT && child.parent_id) {
        effectiveContractId = +child.parent_id;
      } else {
        throw new BadRequestException('仅补料合同可并入原合同(且须存在母合同)');
      }
    }

    return this.dataSource.transaction(async (manager) => {
      if (dto.invoice_no) await this.checkInvoiceLock(manager,dto.invoice_no);
      const shipmentLines = dto.shipments ?? [];
      const expenseLines = dto.expenses ?? [];
      // 无合同空白对账单以费用明细求和；合同对账以出货批次求和（补充确认v1.1）
      // 合同类对账的扣款明细（#74）：已确认合同要打折/次品退货时，合同保持原样不动，
      // 在这里挂一条带符号的调整额（扣款为负），对账金额 = 发货金额 + Σ调整。
      const deductionLines = dto.deductions ?? [];
      // B018：发货批次与费用明细不能同时出现——此前 expenseLines 优先，货款被静默丢掉而批次照样被占用
      if (shipmentLines.length && expenseLines.length) {
        throw new BadRequestException(
          '一张对账单只能含同一类型明细：发货批次（合同对账）与费用明细（无合同对账）不能同时填写，请分开建单',
        );
      }
      // B134：逐行先取整再求和，与下面落库的明细行 amount 同一算法
      const goodsAmount = r4(shipmentLines.reduce((sum, s) => sum + r4(s.snapshot_unit_price * s.qty), 0));
      const deductionSum = r4(deductionLines.reduce((sum, d) => sum + r4(+d.amount || 0), 0));
      const totalAmount = expenseLines.length
        ? r4(expenseLines.reduce((sum, e) => sum + r4(+e.amount || 0), 0))
        : r4(goodsAmount + deductionSum);
      // 扣光甚至扣成负数，几乎一定是填错了（多填一位、把总额当扣款填）。
      // 放过去的话，后面付款申请的超付闸门、结算的毛利全跟着错，且很难回头查。
      if (deductionLines.length && totalAmount <= 0) {
        throw new BadRequestException(
          `扣款合计 ${Math.abs(deductionSum).toFixed(2)} 已达到或超过发货金额 ${goodsAmount.toFixed(2)}，`
          + '对账金额不能为零或负数，请核对扣款金额',
        );
      }

      // 一张对账单不允许混含材料+加工两类合同（补充确认v1.0 B3：仅同一类型）
      const batchContractIds = Array.from(new Set(
        shipmentLines.map((s) => s.contract_id ?? dto.contract_id).filter(Boolean),
      )) as number[];
      const sourceIds = [...new Set([...batchContractIds, dto.contract_id, effectiveContractId].filter(Boolean).map(Number))];
      if (sourceIds.length && (currentCompanyId() || batchContractIds.length > 1)) {
        const contracts = await manager.find(Contract, { where: { ...companyWhere(), id: In(sourceIds), deleted: 0 } });
        if (currentCompanyId() && (contracts.length !== sourceIds.length
          || contracts.some(c => dto.factory_id != null && Number(c.factory_id) !== Number(dto.factory_id))
          || new Set(contracts.map(c => Number(c.factory_id))).size > 1)) {
          throw new BadRequestException('所选合同须属于当前公司和同一家工厂。历史单据请先归类。');
        }
        if (batchContractIds.length > 1 && new Set(contracts.filter(c => batchContractIds.includes(+c.id)).map(c => c.type)).size > 1) {
          throw new BadRequestException('一张对账单只能同一类型合同（材料 或 加工），不可混含');
        }
      }

      // 发货批次校验（H1：内部创建与门户同一占用口径）——
      // 批次须存在、归属本对账单合同、未被其他对账单占用；单价须与批次锁价/合同快照一致
      const heldBatches: ContractShipment[] = [];
      if (shipmentLines.length) {
        const batches = await manager.find(ContractShipment, {
          where: { id: In(shipmentLines.map((s) => +s.shipment_id)) },
          lock: { mode: 'pessimistic_write' }, // B019：先锁批次行再判占用，并发两单不能同时读到 reconcile_id=null
        });
        const batchById = new Map(batches.map((b) => [+b.id, b])); // bigint 归一：mysql 出来可能是字符串
        for (const s of shipmentLines) {
          const batch = batchById.get(+s.shipment_id);
          if (!batch) throw new BadRequestException(`发货批次 #${s.shipment_id} 不存在，无法对账`);
          const lineContractId = s.contract_id ?? dto.contract_id;
          if (!lineContractId) {
            throw new BadRequestException(`批次 ${batch.ship_no ?? s.shipment_id} 须指明来源合同（一单多合同请逐批带 contract_id）`);
          }
          if (+batch.contract_id !== +lineContractId) {
            throw new BadRequestException(`发货批次 ${batch.ship_no ?? s.shipment_id} 不属于合同 #${lineContractId}`);
          }
          if (batch.reconcile_id != null && +batch.reconcile_id > 0) {
            throw new BadRequestException(`发货批次 ${batch.ship_no ?? s.shipment_id} 已在其他对账单中，不可重复对账`);
          }
          // 单价核对：优先批次锁价（逐批锁价 B8），缺失时回退合同快照材料价
          //（同 ContractService.getSnapshotUnitPrice 思路，本模块内直查快照避免跨模块循环依赖）
          let expectPrice: number | null = batch.snapshot_unit_price != null ? +batch.snapshot_unit_price : null;
          if (expectPrice == null) {
            const contract = await manager.findOne(Contract, { where: { ...companyWhere(), id: lineContractId, deleted: 0 } });
            const snap = contract?.snapshot_json as any;
            const snapMaterials: any[] = snap?.materials ?? [];
            // 品名两边去空格再比：页面上是手输框，多敲一个空格不该被当成「品名对不上」拦下
            const nm = (v: unknown) => String(v ?? '').trim();
            const item = snapMaterials.find((m: any) => nm(m.item_name) === nm(s.item_name));
            // B070：批次没锁价、品名又对不上合同快照时，此前整段跳过、单价随便填就进付款。
            // 快照里有材料行却对不上的拦下，让业务按合同品名填；快照本身没有材料行（存量无材料合同）无从核对，维持放行。
            if (!item && snapMaterials.length) {
              throw new BadRequestException(
                `批次 ${batch.ship_no ?? s.shipment_id} 未锁价，且品名「${s.item_name}」不在合同快照材料中，无法核对单价——请按合同材料品名填写`,
              );
            }
            expectPrice = item?.unit_price != null ? +item.unit_price : null;
          }
          if (expectPrice != null && Math.abs(+s.snapshot_unit_price - expectPrice) > 0.0001) {
            throw new BadRequestException(
              `批次 ${batch.ship_no ?? s.shipment_id}（${s.item_name}）单价 ${s.snapshot_unit_price} 与合同快照价 ${expectPrice} 不一致，请核对`,
            );
          }
          heldBatches.push(batch);
        }
      }

      // 款号带出（合同→订单），供对账列表按款号检索（设计稿 对账 A2）
      let styleNo: string | null = null;
      if (dto.contract_id) {
        const contract = await manager.findOne(Contract, { where: { ...companyWhere(), id: dto.contract_id, deleted: 0 } });
        if (contract?.order_id) {
          const order = await manager.findOne(OrderMain, { where: { ...companyWhere(), id: contract.order_id, deleted: 0 } });
          styleNo = order?.style_no ?? null;
        }
      }
      // 一单多合同：无单一合同、但批次各自带款号时，汇总款号（款A、款B / 款A 等N款）供检索
      if (!styleNo) {
        const batchStyles = Array.from(new Set(shipmentLines.map((s) => s.style_no).filter(Boolean))) as string[];
        if (batchStyles.length === 1) styleNo = batchStyles[0];
        else if (batchStyles.length > 1) styleNo = `${batchStyles[0]} 等${batchStyles.length}款`;
      }

      // 对账单编号 DZ-款号-序号；无合同 DZ-费用-序号（设计稿 补充确认 A2）
      const seg = dto.type === ReconcileType.NO_CONTRACT ? '费用' : (styleNo || 'NA');
      const reconcile_no = await this.numbering.nextWithSegment(NUM_PREFIX.RECONCILIATION, seg);

      const hasInvoice = dto.invoice_no ? 1 : 0;
      const taxAmount = dto.tax_rate && totalAmount
        ? +(totalAmount * dto.tax_rate / 100).toFixed(4)
        : null;
      const invoiceDiff = dto.invoice_amount != null
        ? +(dto.invoice_amount - totalAmount).toFixed(4)
        : null;

      let reconciliation: Reconciliation;
      try {
        reconciliation = await manager.save(
          Reconciliation,
          manager.create(Reconciliation, {
            ...companyWhere(),
            reconcile_no,
            type: dto.type,
            sub_type: dto.type === ReconcileType.NO_CONTRACT ? (dto.subType ?? null) : null,
            contract_id: effectiveContractId,
            style_no: styleNo,
            factory_id: dto.factory_id,
            total_amount: +totalAmount.toFixed(4),
            tax_rate: dto.tax_rate ?? null,
            tax_amount: taxAmount,
            invoice_no: dto.invoice_no || null, // 空串归一为 NULL:唯一索引允许多张「无发票」对账单并存,仅拦真实重复发票号
            invoice_amount: dto.invoice_amount ?? null,
            invoice_diff: invoiceDiff,
            invoice_url: dto.invoice_url ?? null,
            invoice_date: dto.invoice_date || null,
            has_invoice: hasInvoice,
            description: dto.description ?? null,
            status: ReconciliationStatus.DRAFT,
            created_by: createdBy,
          }),
        );
      } catch (e) {
        // 并发同号抢先落库时上面的查重看不到，撞唯一索引给中文提示（B069/B072 同口径）
        if (isDupInvoiceNoError(e)) throw new BadRequestException(`发票号 ${dto.invoice_no} 已被其他对账单使用（防重复付）`);
        throw e;
      }

      if (shipmentLines.length) {
        const lines = shipmentLines.map((s) =>
          manager.create(ReconciliationShipment, {
            reconcile_id: reconciliation.id,
            shipment_id: s.shipment_id,
            contract_id: s.contract_id ?? dto.contract_id ?? null,
            style_no: s.style_no ?? null,
            item_name: s.item_name,
            snapshot_unit_price: s.snapshot_unit_price,
            qty: s.qty,
            amount: +(s.snapshot_unit_price * s.qty).toFixed(4),
            remark: s.remark ?? null,
          }),
        );
        await manager.save(ReconciliationShipment, lines);
        // 占用批次（H1：内部创建此前不占用，致门户可对同批次重复发起对账；
        // 删单 remove / 整单退回 reject 的既有释放路径与之对称，不留孤儿占用）
        for (const b of heldBatches) {
          b.reconcile_id = reconciliation.id;
        }
        await manager.save(ContractShipment, heldBatches);
      }

      // 扣款明细落库（#74）。与费用明细同一张表：那张表就是「事由+金额+款号+附件」，
      // 扣款要的字段一个不差，故不另建表、也就不涉及存量库结构升级。
      if (deductionLines.length) {
        await manager.save(ReconciliationExpenseItem, deductionLines.map((d) =>
          manager.create(ReconciliationExpenseItem, {
            reconcile_id: reconciliation.id,
            expense_name: d.reason,
            amount: +(+d.amount).toFixed(4),
            style_no: d.style_no ?? null,
            attach_url: d.attach_url ?? null,
          })));
      }

      // 无合同空白对账单·费用明细落库（补充确认v1.1）
      if (expenseLines.length) {
        const items = expenseLines.map((e) =>
          manager.create(ReconciliationExpenseItem, {
            reconcile_id: reconciliation.id,
            expense_name: e.expense_name, qty: e.qty ?? null, unit_price: e.unit_price ?? null,
            amount: +(+e.amount).toFixed(4),
            style_no: e.style_no ?? null,
            attach_url: e.attach_url ?? null,
          }),
        );
        await manager.save(ReconciliationExpenseItem, items);
      }

      return reconciliation;
    }).catch(error => {
      if (dto.invoice_no && error?.code === 'ER_LOCK_DEADLOCK') throw new BadRequestException('发票号码正在被其他单据登记，请刷新后核对');
      throw error;
    });
  }

  // 样衣打样工时对账：业务自由勾选多款样衣（须同一版师、均已对账），合并生成一张工时对账单
  // 设计稿 样衣确认清单 rec:0「业务自由勾选多款合并生成工时对账单，工时单价默认 CNY」（批注#8：工时对账要一起提取很多款）
  async generateLabor(dto: GenerateLaborDto, createdBy: number): Promise<Reconciliation> {
    const ids = Array.from(new Set(dto.sampleIds));
    return this.dataSource.transaction(async (manager) => {
      const samples = await manager.find(SampleGarment, {
        where: { ...sampleCompanyWhere(), id: In(ids), deleted: 0 },
        order: { id: 'ASC' }, lock: { mode: 'pessimistic_write' },
      });
      if (samples.length !== ids.length) {
        throw new BadRequestException('部分样衣不存在或已删除，无法生成工时对账');
      }
      // 均须已对账（版师填完件数+单价、状态已对账）且有工时金额
      const notReady = samples.filter((s) => s.status !== SampleStatus.RECONCILED || !(+s.labor_amount > 0));
      if (notReady.length) {
        throw new BadRequestException(
          `样衣 ${notReady.map((s) => s.sample_no || s.id).join('、')} 未完成工时（需版师填件数+单价、状态已对账）`,
        );
      }
      // 一张工时对账单受款方唯一：须同一版师
      const makerIds = Array.from(new Set(samples.map((s) => s.patternmaker_id ?? 0)));
      if (makerIds.length > 1 || makerIds[0] === 0) {
        throw new BadRequestException('工时对账须同一版师的样衣合并（受款方唯一）');
      }
      // 防重复对账：所选样衣不得已在未删除的工时对账单中
      const existed = await manager.find(ReconciliationLaborItem, { where: { sample_id: In(ids) } });
      if (existed.length) {
        const recIds = Array.from(new Set(existed.map((e) => e.reconcile_id)));
        const active = await manager.find(Reconciliation, { where: { id: In(recIds), deleted: 0 } });
        if (active.length) {
          throw new BadRequestException('部分样衣已在其他工时对账单中，不能重复对账');
        }
      }

      const total = r4(samples.reduce((s, x) => s + r4(+x.labor_amount || 0), 0)); // B134：与其他对账同一取整口径
      const firstStyle = samples[0].style_no;
      const styleNo = samples.length > 1 ? `${firstStyle} 等${samples.length}款` : firstStyle;
      const reconcile_no = await this.numbering.nextWithSegment(NUM_PREFIX.RECONCILIATION, '工时');

      const reconciliation = await manager.save(
        Reconciliation,
        manager.create(Reconciliation, {
          ...companyWhere(),
          reconcile_no,
          type: ReconcileType.LABOR,
          contract_id: null,
          style_no: styleNo,
          factory_id: null,
          patternmaker_id: samples[0].patternmaker_id,
          patternmaker_name: samples[0].patternmaker_name ?? null,
          currency: 'CNY',
          total_amount: total,
          has_invoice: 0,
          description: `样衣打样工时对账·${samples.length}款`,
          status: ReconciliationStatus.DRAFT,
          created_by: createdBy,
        }),
      );

      const items = samples.map((s) =>
        manager.create(ReconciliationLaborItem, {
          reconcile_id: reconciliation.id,
          sample_id: s.id,
          sample_no: s.sample_no,
          style_no: s.style_no,
          piece_count: s.piece_count,
          labor_unit_price: s.labor_unit_price,
          labor_amount: s.labor_amount,
        }),
      );
      await manager.save(ReconciliationLaborItem, items);

      return reconciliation;
    });
  }

  /**
   * #171：「业务」下拉选项——建过对账单的人（未删对账单的 created_by，即合同业务员）。
   * 门户建单时合同没记业务员会落 0，排除；姓名空用账号，账号也查不到就给编号
   */
  async listOwners(): Promise<Array<{ id: number; name: string }>> {
    const rows: any[] = (await this.dataSource.query(
      `SELECT DISTINCT r.created_by AS id, COALESCE(NULLIF(u.real_name, ''), u.username) AS name
         FROM reconciliation r LEFT JOIN sys_user u ON u.id = r.created_by
        WHERE r.deleted = 0 AND r.created_by > 0${companySql('r')}`)) ?? [];
    return rows
      .map((r) => ({ id: Number(r.id), name: String(r.name ?? `#${r.id}`) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }

  async findAll(query: QueryReconciliationDto) {
    const { page = 1, size = 20, keyword, type, status, factory_id, contract_id, created_by } = query;
    const base: FindOptionsWhere<Reconciliation> = {
      ...companyWhere(),
      deleted: 0,
      ...(type !== undefined && { type }),
      ...(status !== undefined && { status }),
      ...(factory_id !== undefined && { factory_id }),
      ...(contract_id !== undefined && { contract_id }), // 合同→对账反查（关联单据 chip）
      ...(created_by !== undefined && { created_by }), // #171 按业务员筛
    };
    // 支持按对账单号或款号检索（设计稿 对账 A2）
    const where: FindOptionsWhere<Reconciliation> | FindOptionsWhere<Reconciliation>[] = keyword
      ? [
          { ...base, reconcile_no: Like(`%${keyword}%`) },
          { ...base, style_no: Like(`%${keyword}%`) },
        ]
      : base;

    const [items, total] = await this.repo.findAndCount({
      where,
      skip: (page - 1) * size,
      take: size,
      order: { id: 'DESC' },
    });
    // 发货批次 N 批列(P2#24/对账B2)
    if (items.length) {
      const counts = await this.shipmentRepo
        .createQueryBuilder('rs')
        .select('rs.reconcile_id', 'rid')
        .addSelect('COUNT(*)', 'cnt')
        .where('rs.reconcile_id IN (:...ids)', { ids: items.map((r) => r.id) })
        .groupBy('rs.reconcile_id')
        .getRawMany();
      const byId = new Map(counts.map((c: any) => [+c.rid, +c.cnt]));
      (items as any[]).forEach((r) => { (r as any).shipment_count = byId.get(+r.id) ?? 0; });
    }
    // 工厂名回显(裸ID→名称,前端体验):附 factory_name
    const fids = [...new Set((items as any[]).map((r) => +r.factory_id).filter(Boolean))];
    if (fids.length) {
      const rows = await this.dataSource.query(
        'SELECT id, COALESCE(short_name, name) nm FROM factory WHERE id IN (?)', [fids]);
      const nameById = new Map(rows.map((x: any) => [+x.id, x.nm]));
      (items as any[]).forEach((r) => { (r as any).factory_name = r.factory_id ? nameById.get(+r.factory_id) ?? null : null; });
    }
    const names = await userNames(this.dataSource, items.map(row => row.created_by));
    return { items: items.map(row => ({ ...row, created_by_name: names.get(Number(row.created_by)) ?? null })), total, page, size };
  }

  async findOne(id: number) {
    const reconciliation = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!reconciliation) throw new NotFoundException(`对账单 #${id} 不存在`);
    const shipments = await this.shipmentRepo.find({ where: { reconcile_id: id } });
    // 逐品名明细（2026-08-11 King：「这个合同里面有多个品名，单价不同，要按数量×单价一行一行列出来，
    // 不要一个平均价」）。对账行是**按发货批次**存的，单价取批次锁价——一个批次含多个品名时
    // 那就是加权平均价（实证 DZ-MNA263M525-001：9941 件 × 15.3130，实际是 4 条不同单价的料）。
    // 真实的逐品名数据一直在 contract_shipment_item 里，这里带出来给详情/导出用。
    // 【注意】按物料行填报是可选的，只有部分批次有；没有的批次前端仍按整批展示。
    if (shipments.length) {
      const items = await this.dataSource.getRepository(ContractShipmentItem).find({
        where: { shipment_id: In(shipments.map((s) => s.shipment_id)) },
      });
      const byShip = new Map<number, ContractShipmentItem[]>();
      for (const it of items) {
        const k = +it.shipment_id;
        if (!byShip.has(k)) byShip.set(k, []);
        byShip.get(k)!.push(it);
      }
      (shipments as any[]).forEach((s) => { (s as any).items = byShip.get(+s.shipment_id) ?? []; });
    }
    // 工时对账带出多款明细（批次可点跳回样衣）
    const laborItems = reconciliation.type === ReconcileType.LABOR
      ? await this.laborItemRepo.find({ where: { reconcile_id: id } })
      : [];
    // 费用/扣款明细：无合同对账是「费用」，合同对账是「扣款」（#74），同一张表两种角色。
    // 【别再写成只在 NO_CONTRACT 下查】否则合同对账挂了扣款，详情页和导出都看不见，
    // 业务只会看到总额少了一笔却查不到为什么。
    const expenseItems = reconciliation.type === ReconcileType.LABOR
      ? []
      : await this.expenseItemRepo.find({ where: { reconcile_id: id } });
    // 裸ID→名称/单据号回显（列表已补，详情此前未补导致导出显示「工厂#12」）：
    // 上游合同号（关联单据 chip）+ 工厂名；关联行已删→降级 null，不让详情 500
    let contract_no: string | null = null;
    let factory_name: string | null = null;
    if (reconciliation.contract_id) {
      const rows = await this.dataSource.query(
        'SELECT contract_no FROM contract WHERE id = ?' + companySql(), [reconciliation.contract_id]);
      contract_no = rows?.[0]?.contract_no ?? null;
    }
    if (reconciliation.factory_id) {
      const rows = await this.dataSource.query(
        'SELECT COALESCE(short_name, name) nm FROM factory WHERE id = ?', [reconciliation.factory_id]);
      factory_name = rows?.[0]?.nm ?? null;
    }
    // 出货明细附带「合同数量」与各批次真实合同号（方便对账逐行核对合同量 vs 实发量）：
    // 口径与 confirm() 超发闸门（B071）一致——优先取合同材料行数量；加工合同无材料行时回退订单大货数。
    // 仅在存在 shipments 时查询，既避免空查询也不影响无出货单据（非合同/工时）的性能。
    let contract_qty: number | null = null;
    if (shipments.length) {
      const contractIds = Array.from(new Set(
        shipments.map((s) => Number(s.contract_id || reconciliation.contract_id)).filter((n) => n > 0),
      ));
      if (contractIds.length) {
        const contractRows: any[] = (await this.dataSource.query(
          'SELECT id, contract_no, type, order_id FROM contract WHERE id IN (?) AND deleted = 0' + companySql(),
          [contractIds],
        )) ?? [];
        const materialRows: any[] = (await this.dataSource.query(
          'SELECT id, contract_id, item_name, qty FROM contract_material WHERE contract_id IN (?)',
          [contractIds],
        )) ?? [];
        const contractById = new Map<number, { id: number; contract_no: string | null; type: string; order_id: number | null }>();
        for (const c of contractRows) {
          contractById.set(Number(c.id), {
            id: Number(c.id),
            contract_no: c.contract_no ?? null,
            type: String(c.type ?? ''),
            order_id: c.order_id != null ? Number(c.order_id) : null,
          });
        }
        const matById = new Map<number, { id: number; contract_id: number; item_name: string; qty: number }>();
        const matsByContract = new Map<number, Array<{ id: number; item_name: string; qty: number }>>();
        for (const m of materialRows) {
          const item = { id: Number(m.id), contract_id: Number(m.contract_id), item_name: String(m.item_name ?? ''), qty: Number(m.qty || 0) };
          matById.set(item.id, item);
          if (!matsByContract.has(item.contract_id)) matsByContract.set(item.contract_id, []);
          matsByContract.get(item.contract_id)!.push({ id: item.id, item_name: item.item_name, qty: item.qty });
        }
        const contractQtyById = new Map<number, number>();
        for (const cid of contractIds) {
          const mats = matsByContract.get(cid) ?? [];
          const sumQty = r4(mats.reduce((acc, m) => acc + Number(m.qty || 0), 0));
          if (sumQty > 0) contractQtyById.set(cid, sumQty);
        }
        const processOrderIds = Array.from(new Set(
          Array.from(contractById.values())
            .filter((c) => c.type === ContractType.PROCESS && !(contractQtyById.get(c.id)! > 0) && c.order_id)
            .map((c) => c.order_id as number),
        ));
        if (processOrderIds.length) {
          const orderRows: any[] = (await this.dataSource.query(
            'SELECT id, qty_total FROM order_main WHERE id IN (?) AND deleted = 0' + companySql(),
            [processOrderIds],
          )) ?? [];
          const orderQtyById = new Map<number, number>(orderRows.map((o) => [Number(o.id), r4(Number(o.qty_total || 0))]));
          for (const c of contractById.values()) {
            if (c.type === ContractType.PROCESS && !(contractQtyById.get(c.id)! > 0) && c.order_id) {
              const oq = orderQtyById.get(c.order_id) ?? 0;
              if (oq > 0) contractQtyById.set(c.id, oq);
            }
          }
        }
        for (const s of shipments as any[]) {
          const cid = Number(s.contract_id || reconciliation.contract_id) || 0;
          const c = cid ? contractById.get(cid) : undefined;
          s.contract_no = c?.contract_no ?? (cid && cid === Number(reconciliation.contract_id) ? contract_no : null);
          const mats = cid ? (matsByContract.get(cid) ?? []) : [];
          const items: any[] = s.items ?? [];
          if (items.length) {
            const seenMatIds = new Set<number>();
            let matchedSum = 0;
            let allMatched = true;
            for (const it of items) {
              const byId = it.material_id != null ? matById.get(Number(it.material_id)) : undefined;
              if (byId && (!cid || byId.contract_id === cid)) {
                it.contract_qty = r4(byId.qty);
                if (!seenMatIds.has(byId.id)) {
                  seenMatIds.add(byId.id);
                  matchedSum = r4(matchedSum + byId.qty);
                }
              } else {
                const nm = String(it.item_name ?? '').trim();
                const matched = nm ? mats.filter((m) => m.item_name.trim() === nm) : [];
                if (matched.length) {
                  it.contract_qty = r4(matched.reduce((acc, m) => acc + m.qty, 0));
                  for (const m of matched) {
                    if (!seenMatIds.has(m.id)) {
                      seenMatIds.add(m.id);
                      matchedSum = r4(matchedSum + m.qty);
                    }
                  }
                } else {
                  it.contract_qty = null;
                  allMatched = false;
                }
              }
            }
            s.contract_qty = allMatched && matchedSum > 0 ? matchedSum : (cid ? (contractQtyById.get(cid) ?? null) : null);
          } else {
            const nm = String(s.item_name ?? '').trim();
            const matched = nm ? mats.filter((m) => m.item_name.trim() === nm) : [];
            if (matched.length) {
              s.contract_qty = r4(matched.reduce((acc, m) => acc + m.qty, 0));
            } else {
              s.contract_qty = cid ? (contractQtyById.get(cid) ?? null) : null;
            }
          }
        }
        if (reconciliation.contract_id) {
          contract_qty = contractQtyById.get(Number(reconciliation.contract_id)) ?? null;
        }
      }
    }
    // #178：复核人、审批人显示名字，别给裸 ID
    const names = await userNames(this.dataSource, [reconciliation.created_by, reconciliation.reviewed_by, reconciliation.confirmed_by]);
    const created_by_name = names.get(Number(reconciliation.created_by)) ?? null;
    const reviewed_by_name = reconciliation.reviewed_by != null ? names.get(Number(reconciliation.reviewed_by)) ?? null : null;
    const confirmed_by_name = reconciliation.confirmed_by != null ? names.get(Number(reconciliation.confirmed_by)) ?? null : null;
    return { ...reconciliation, shipments, laborItems, expenseItems, contract_no, contract_qty, factory_name, created_by_name, reviewed_by_name, confirmed_by_name };
  }

  // 业务员提交：草稿→待主管审批（#178 两级：后台业务自建的单，提交即算业务复核，复核人记提交人）
  // 事务化：存量自愈占用（见 ensureBatchesHeld）与状态变更须原子，防并发双提交抢批
  async submit(id: number, user?: { id: number }): Promise<Reconciliation> {
    return this.dataSource.transaction(async (manager) => {
      const rec = await manager.findOne(Reconciliation, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rec) throw new NotFoundException(`对账单 #${id} 不存在`);
      if (rec.status !== ReconciliationStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可提交');
      }
      await this.ensureBatchesHeld(rec, manager);
      rec.status = ReconciliationStatus.REVIEWED;
      rec.reviewed_by = user?.id ?? rec.created_by;
      rec.reviewed_at = new Date();
      return manager.save(Reconciliation, rec);
    });
  }

  /**
   * 业务复核（#178 Grace，11-04 老板拍板）：待业务复核 → 待主管审批。
   * 归属业务员复核（created_by；门户单记的就是合同建单人），管理员/主管可代复核（代了就不能再自己审批）。
   * 发完货才知道的扣款在这里加：传 deductions 就整组替换本单的费用/扣款行——与 #74 建单时同一张表、
   * 同一口径（带符号：扣款为负、运费等加钱为正），对账金额 = 发货金额 + 合计，并重算税额和发票差额。
   * 不传 deductions 就只复核、不动扣款。只有合同对账能这样改（无合同费用对账的明细就是对账内容本身）。
   */
  async review(
    id: number,
    user: { id: number; role?: string },
    deductions?: CreateDeductionLineDto[],
    businessRemark?: string,
  ): Promise<Reconciliation> {
    return this.dataSource.transaction(async (manager) => {
      const rec = await manager.findOne(Reconciliation, { where: { ...companyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
      if (!rec) throw new NotFoundException(`对账单 #${id} 不存在`);
      if (rec.status !== ReconciliationStatus.PENDING) {
        throw new BadRequestException('只有待业务复核的对账单可以复核');
      }
      if (Number(rec.created_by) !== Number(user.id) && !isAdminRole(user.role)) {
        throw new ForbiddenException('只有这张对账单的归属业务员可以复核（主管/管理员可代复核）');
      }
      await this.ensureBatchesHeld(rec, manager);
      if (deductions !== undefined) {
        if (rec.type !== ReconcileType.CONTRACT) {
          throw new BadRequestException('只有合同对账可以在复核时加扣款');
        }
        for (const d of deductions) {
          if (!String(d.reason ?? '').trim()) throw new BadRequestException('扣款要写事由');
          if (!Number.isFinite(+d.amount) || !+d.amount) throw new BadRequestException(`扣款「${d.reason}」的金额要填非零数字（扣钱填负数）`);
        }
        const [{ g } = { g: 0 }] = await manager.query(
          'SELECT COALESCE(SUM(amount), 0) g FROM reconciliation_shipment WHERE reconcile_id = ?', [rec.id]);
        const goods = r4(+g);
        const sum = r4(deductions.reduce((t, d) => t + r4(+d.amount), 0));
        const total = r4(goods + sum);
        if (deductions.length && total <= 0) {
          throw new BadRequestException(
            `扣款合计 ${Math.abs(sum).toFixed(2)} 已达到或超过发货金额 ${goods.toFixed(2)}，对账金额不能为零或负数，请核对扣款金额`,
          );
        }
        await manager.delete(ReconciliationExpenseItem, { reconcile_id: rec.id });
        if (deductions.length) {
          await manager.save(ReconciliationExpenseItem, deductions.map((d) => manager.create(ReconciliationExpenseItem, {
            reconcile_id: rec.id, expense_name: String(d.reason).trim(), amount: r4(+d.amount),
            style_no: d.style_no ?? null, attach_url: d.attach_url ?? null,
          } as any)));
        }
        rec.total_amount = total;
        rec.tax_amount = (rec.tax_rate ? r4(total * +rec.tax_rate / 100) : null) as any;
        if (rec.invoice_amount != null) rec.invoice_diff = r4(+rec.invoice_amount - total);
      }
      if (businessRemark !== undefined) {
        rec.business_remark = businessRemark.trim().slice(0, 500) || null;
      }
      rec.status = ReconciliationStatus.REVIEWED;
      rec.reviewed_by = user.id;
      rec.reviewed_at = new Date();
      return manager.save(Reconciliation, rec);
    });
  }

  // 主管整单退回：待复核→草稿，记录退回批注（补充确认：可逐批批注、整单退回）。
  // 同时释放被本单占用的发货批次——供应商在门户看到批注后可修正并重新勾选发起（门户B3）；
  // 释放后的批次型对账单不可再提交（防同批次两单重复计费），仅作退回留痕。
  // #178：主管还可以「退回业务」（toBusiness）——待主管审批 → 待业务复核，批次不释放，业务改完扣款再复核；
  // 整单退回：待业务复核（归属业务员/主管/管理员）或待主管审批（主管/管理员）都可以。锁行防与审批并发
  async reject(id: number, remark?: string, user?: { id: number; role?: string }, toBusiness = false): Promise<Reconciliation> {
    return this.dataSource.transaction(async (manager) => {
      const rec = await manager.findOne(Reconciliation, { where: { ...companyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
      if (!rec) throw new NotFoundException(`对账单 #${id} 不存在`);
      if (toBusiness) {
        if (rec.status !== ReconciliationStatus.REVIEWED) throw new BadRequestException('只有待主管审批的对账单可以退回业务');
        if (user && user.role !== UserRole.SUPERVISOR) throw new ForbiddenException('只有主管可以退回业务');
        rec.status = ReconciliationStatus.PENDING;
        rec.review_remark = remark ?? null as any;
        return manager.save(Reconciliation, rec);
      }
      if (rec.status !== ReconciliationStatus.PENDING && rec.status !== ReconciliationStatus.REVIEWED) {
        throw new BadRequestException('只有待复核、待审批的对账单才可整单退回');
      }
      if (user && !isAdminRole(user.role)
        && !(rec.status === ReconciliationStatus.PENDING && Number(rec.created_by) === Number(user.id))) {
        throw new ForbiddenException(rec.status === ReconciliationStatus.PENDING
          ? '只有归属业务员或主管可以整单退回' : '待主管审批的对账单只有主管可以退回');
      }
      rec.status = ReconciliationStatus.DRAFT;
      rec.review_remark = remark ?? null;
      await manager.update(ContractShipment, { reconcile_id: id }, { reconcile_id: null as any });
      return manager.save(Reconciliation, rec);
    });
  }

  // 批次占用保障（submit/confirm 前调用，须在事务内）：
  // - 正常路径：本单仍占用批次 → 放行；
  // - 整单退回留痕（review_remark 非空且批次已释放）→ 拦截，防同批次两单重复计费；
  // - 存量兼容（H1 修复前内部创建的单只写明细、从未占用批次）：自愈——事务内逐批
  //   占用空闲批次继续流转；批次已被其他未删对账单占用 → 明确报出占用方（真正防
  //   重复计费的一关）；占用方是已删单 → 清陈旧占用后重占。
  private async ensureBatchesHeld(rec: Reconciliation, manager: EntityManager): Promise<void> {
    const linked = await manager.find(ReconciliationShipment, { where: { reconcile_id: rec.id } });
    if (!linked.length) return; // 非批次型对账单
    const held = await manager.count(ContractShipment, { where: { reconcile_id: rec.id } });
    if (held > 0) return;
    if (rec.review_remark) {
      throw new BadRequestException(
        '该批次对账单已整单退回、批次已释放——请按退回批注重新发起对账，本单仅作退回留痕',
      );
    }
    // 存量自愈：逐批条件占用（WHERE reconcile_id IS NULL 保证不抢别单批次，并发安全）
    for (const line of linked) {
      const res = await manager.update(
        ContractShipment,
        { id: line.shipment_id, reconcile_id: null as any },
        { reconcile_id: rec.id },
      );
      if (res.affected) continue;
      // 条件占用 0 行：判明批次去向——已归本单（并发同单）放行；别单占用拦截；已删单占用清后重占
      const batch = await manager.findOne(ContractShipment, { where: { id: line.shipment_id } });
      if (!batch) throw new BadRequestException(`发货批次 #${line.shipment_id} 不存在，无法继续本单`);
      if (batch.reconcile_id != null && +batch.reconcile_id === +rec.id) continue;
      const occupier = batch.reconcile_id != null
        ? await manager.findOne(Reconciliation, { where: { id: +batch.reconcile_id } })
        : null;
      if (occupier && !occupier.deleted) {
        if (currentCompanyId() && Number(occupier.company_id) !== currentCompanyId()) throw new BadRequestException('该批次已有其他对账记录，请核对归属');
        throw new BadRequestException(
          `发货批次 ${batch.ship_no ?? line.shipment_id} 已被对账单 ${occupier.reconcile_no} 占用，本单无法继续（防重复计费）`,
        );
      }
      await manager.update(ContractShipment, { id: line.shipment_id }, { reconcile_id: rec.id });
    }
  }

  // 主管复核确认：待复核→已确认（二级审批第二级）
  // over_reason:超发放行原因(P2#28/补充B3——超发确认由对账复核时业务填写留痕,不再卡供应商发货侧)
  // #178：只有主管能批（老板「领导就是主管」，管理员不行）；复核人和审批人不能是同一个人
  async confirm(id: number, overReason?: string, user?: { id: number; role?: string }): Promise<Reconciliation> {
    return this.dataSource.transaction(async (manager) => {
      const rec = await manager.findOne(Reconciliation, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rec) throw new NotFoundException(`对账单 #${id} 不存在`);
      if (rec.status !== ReconciliationStatus.REVIEWED) {
        throw new BadRequestException(rec.status === ReconciliationStatus.PENDING
          ? '这张对账单还没经过业务复核，请先由业务员复核' : '只有待主管审批的对账单才可审批');
      }
      if (user) {
        if (user.role !== UserRole.SUPERVISOR) throw new ForbiddenException('只有主管可以审批对账单');
        if (rec.reviewed_by != null && Number(rec.reviewed_by) === Number(user.id)) {
          throw new ForbiddenException('复核人和审批人不能是同一个人，请由另一位主管审批');
        }
      }
      await this.ensureBatchesHeld(rec, manager);
      // 超发闸门(P2#28):累计实发超合同量时须业务填写放行原因留痕
      if (rec.type === ReconcileType.CONTRACT && rec.contract_id) {
        const contract = await manager.findOne(Contract, { where: { ...companyWhere(), id: rec.contract_id, deleted: 0 } });
        if (contract) {
          const [{ cq } = { cq: 0 }] = await manager.query(
            'SELECT COALESCE(SUM(qty),0) cq FROM contract_material WHERE contract_id = ?', [contract.id]);
          let contractQty = +cq;
          // B071：合同没有材料行时此前整条闸门跳过。加工合同的合同量本就取订单大货数（合同 A4），
          // 材料行为空就回退到订单 qty_total；订单也没数量才视为无从判断、维持放行。
          // 只对加工合同回退：材料合同按米/公斤发货，拿订单件数当合同量会误报超发
          if (!(contractQty > 0) && contract.order_id && contract.type === ContractType.PROCESS) {
            const order = await manager.findOne(OrderMain, { where: { ...companyWhere(), id: contract.order_id, deleted: 0 } });
            contractQty = +(order?.qty_total ?? 0);
          }
          const shipped = +(contract.shipped_qty ?? 0);
          if (contractQty > 0 && shipped > contractQty + 0.01) {
            if (!overReason?.trim()) {
              throw new BadRequestException(
                `OVER_SHIP:累计实发 ${shipped} 超过合同量 ${contractQty}——确认放行须填写超发原因（业务留痕）`,
              );
            }
            rec.over_reason = overReason.trim().slice(0, 200);
          }
        }
      }
      // 发票=对账金额校验（设计稿 门户 D2/G3）：含票时发票金额须与对账金额相等，允许 ≤¥0.01 舍入，否则拦截、不进付款
      if (rec.invoice_amount != null && Math.abs(+(rec.invoice_diff ?? 0)) > 0.01) {
        throw new BadRequestException(
          `发票金额 ${rec.invoice_amount} 须与对账金额 ${rec.total_amount} 一致（允许±0.01），当前差额 ${rec.invoice_diff}`,
        );
      }
      rec.status = ReconciliationStatus.CONFIRMED;
      rec.confirmed_at = new Date();
      rec.confirmed_by = user?.id ?? null;
      const saved = await manager.save(Reconciliation, rec);
      // 软锁(P2#22):上游对账确认后,同订单已确认结算单标「待重算」
      const markRecalcSql =
        `UPDATE settlement s
           JOIN contract c ON c.order_id = s.order_id
            SET s.needs_recalc = 1
          WHERE c.id = ? AND s.status = 'CONFIRMED' AND s.deleted = 0${companySql('s')}${companySql('c')}`;
      if (rec.contract_id) {
        await manager.query(markRecalcSql, [rec.contract_id]);
      } else {
        // 一单多合同(L7-②):对账单无单一 contract_id,按明细批次反查涉及的所有合同逐张标记
        const rows: { contract_id: number | string }[] = await manager.query(
          'SELECT DISTINCT contract_id FROM reconciliation_shipment WHERE reconcile_id = ? AND contract_id IS NOT NULL',
          [rec.id],
        );
        for (const row of rows) {
          await manager.query(markRecalcSql, [+row.contract_id]); // bigint 归一
        }
      }

      // 对账确认后推进合同门户至「已对账」，解锁供应商开票（设计稿 门户 B2/E4：开票须对账后）
      if (rec.type === ReconcileType.CONTRACT && rec.contract_id) {
        const contract = await manager.findOne(Contract, { where: { ...companyWhere(), id: rec.contract_id, deleted: 0 } });
        if (contract) {
          if (contract.portal_status === ContractPortalStatus.SHIPPING) {
            contract.portal_status = ContractPortalStatus.RECONCILED;
            await manager.save(Contract, contract);
          }
          // 对账确认驱动订单进入「已完成」（设计稿 订单 D1：后两态由下游回写）
          if (contract.order_id) {
            const order = await manager.findOne(OrderMain, { where: { ...companyWhere(), id: contract.order_id, deleted: 0 } });
            if (order && order.status === OrderStatus.PRODUCING) {
              order.status = OrderStatus.DONE;
              await manager.save(OrderMain, order);
            }
          }
        }
      }

      return saved;
    });
  }

  /**
   * 修改草稿态对账单的**非结构性字段**（2026-08-11 ZYT：「对账管理在草稿状态可以选择修改或者删除吗？」）。
   *
   * 【为什么此前改不了】对账单只有 建/提交/复核/退回/删除，**没有编辑端点**；删除又限管理员，
   * 业务自己建的草稿等于动不了（与付款申请当时是同一个毛病）。
   *
   * 【为什么只放开这几个字段】发票号/发票金额/税率/说明这些不影响单据结构；
   * 而**批次与费用行是结构性的**——它们决定对账金额，还牵扯发货批次的占用/释放，
   * 改一处要同步释放旧批次、校验新批次未被占用、重算金额，等于把创建逻辑再走一遍。
   * 这条路风险高、收益低（建错了删掉重建更快更安全），所以不在这里做；
   * 要改批次请删掉草稿重新建。
   */
  async updateDraft(
    id: number,
    dto: UpdateReconciliationDraftDto,
    user: { id: number; role?: string },
  ): Promise<Reconciliation> {
    return this.dataSource.transaction(async manager => {
    const rec = await manager.findOne(Reconciliation,{ where: { ...companyWhere(), id, deleted: 0 }, lock:{mode:'pessimistic_write'} });
    if (!rec) throw new NotFoundException(`对账单 #${id} 不存在`);
    if (rec.status !== ReconciliationStatus.DRAFT) {
      throw new BadRequestException(
        `只有草稿状态可以修改（当前 ${rec.status}）；已提交复核的请先「整单退回」再改`,
      );
    }
    const privileged = isAdminRole(user.role) || user.role === UserRole.FINANCE;   // 与付款侧同一口径
    if (!privileged && Number(rec.created_by) !== Number(user.id)) {
      throw new ForbiddenException('只能修改自己创建的对账单草稿');
    }
    if (dto.invoice_no !== undefined) {
      dto.invoice_no = dto.invoice_no?.trim() || '';
      if (rec.invoice_group && dto.invoice_no !== (rec.invoice_no || '')) throw new BadRequestException('请在合并开票单据中统一更正票号');
      if (dto.invoice_no && !rec.invoice_group) await this.checkInvoiceLock(manager,dto.invoice_no,id);
      rec.invoice_no = dto.invoice_no || null as any;   // 空串归一为 NULL：唯一索引允许多张「无发票」并存
      rec.has_invoice = dto.invoice_no ? 1 : 0;
    }
    if (dto.tax_rate !== undefined) {
      rec.tax_rate = dto.tax_rate as any;
      rec.tax_amount = (dto.tax_rate && rec.total_amount
        ? +(+rec.total_amount * dto.tax_rate / 100).toFixed(4) : null) as any;
    }
    if (dto.invoice_amount !== undefined) {
      rec.invoice_amount = dto.invoice_amount as any;
      // 发票差额跟着重算，别让它停在改之前的值
      rec.invoice_diff = (dto.invoice_amount != null
        ? +(dto.invoice_amount - +rec.total_amount).toFixed(4) : null) as any;
    }
    if (dto.invoice_date !== undefined) rec.invoice_date = dto.invoice_date || null;
    if (dto.invoice_url !== undefined) rec.invoice_url = dto.invoice_url || null;
    if (dto.description !== undefined) rec.description = dto.description || null as any;
    try {
      return await manager.save(Reconciliation,rec);
    } catch (e) {
      if (isDupInvoiceNoError(e)) throw new BadRequestException(`发票号 ${rec.invoice_no} 已被其他对账单使用（防重复付）`);
      throw e;
    }
    }).catch(error => {
      if (dto.invoice_no && error?.code==='ER_LOCK_DEADLOCK') throw new BadRequestException('发票号码正在被其他单据登记，请刷新后核对');
      throw error;
    });
  }

  returnConfirmed(id:number, reason:string, cancelRequests:boolean, user:{id:number;role:string}) {
    if (!isAdminRole(user.role) && user.role !== UserRole.FINANCE) {
      throw new ForbiddenException('仅财务、主管或管理员可退回已确认对账单');
    }
    return this.dataSource.transaction(db=>returnToContract(db,id,reason,cancelRequests,user.id));
  }

  async remove(id: number): Promise<void> {
    // B135：软删与释放批次同一事务——此前分两步，第二步失败批次永久指向已删单，供应商再也对不了这批货
    await this.dataSource.transaction(async (manager) => {
      const rec = await manager.findOne(Reconciliation, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rec) throw new NotFoundException(`对账单 #${id} 不存在`);
      if (rec.status !== ReconciliationStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态的对账单可以删除');
      }
      rec.deleted = 1;
      // B069：唯一索引 uk_invoice_no 不区分软删行，软删时把发票号改写为「原号#del<id>」让出该号，
      // 同号才能重新录到新单上；查重（create/updateDraft）仍按 deleted:0 口径。列宽 VARCHAR(100)。
      if (rec.invoice_no) rec.invoice_no = releasedInvoiceNo(rec.invoice_no, id, 100);
      await manager.save(Reconciliation, rec);
      // 释放被本单占用的发货批次（门户「我要对账」占用防重复；删单后供应商可重新勾选）
      await manager.update(ContractShipment, { reconcile_id: id }, { reconcile_id: null as any });
    });
  }
}
