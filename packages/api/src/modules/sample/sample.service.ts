import { companyWhere, currentCompanyId, sampleCompanyWhere } from '../../common/company-scope';
import {
  Injectable, NotFoundException, BadRequestException, ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository, FindOptionsWhere, Like, IsNull, Not, Between, MoreThanOrEqual, LessThanOrEqual, DataSource, EntityManager,
} from 'typeorm';
import { SampleGarment } from './sample-garment.entity';
import { SampleMaterial } from './sample-material.entity';
import { SampleVersion } from './sample-version.entity';
import { SampleShipRound } from './sample-ship-round.entity';
import { Customer } from '../customer/customer.entity';
import { Quotation } from '../quote/quotation.entity';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { QuoteService } from '../quote/quote.service';
import { Reconciliation, ReconciliationStatus } from '../reconciliation/reconciliation.entity';
import { ReconciliationExpenseItem } from '../reconciliation/reconciliation-expense-item.entity';
import { Factory } from '../factory/factory.entity';
import { ReconcileType, SAMPLE_EDITABLE_STATUSES, SAMPLE_PM_EDITABLE_STATUSES } from '@i9/types';
import { CustomerService } from '../customer/customer.service';
import { SampleStatus, UserRole , SAMPLE_STATUS_LABEL } from '@i9/types';
import { SysUser } from '../auth/sys-user.entity';
import {
  CreateSampleDto, PushPatternmakerDto, PatternmakerSaveDto, ShipSampleDto, ImportSampleRowDto,
} from './dto/create-sample.dto';
import { UpdateSampleDto } from './dto/update-sample.dto';
import { QuerySampleDto } from './dto/query-sample.dto';
import { todayLocal } from '../../common/utils/local-date';

// 业务日期取本地日历日(B061)：原来 toISOString() 是 UTC，北京时间 00:00–08:00 建单「单号是今天、制单/寄出日期是昨天」
const today = () => todayLocal();

@Injectable()
export class SampleService {
  constructor(
    @InjectRepository(SampleGarment) private readonly repo: Repository<SampleGarment>,
    @InjectRepository(SampleMaterial) private readonly materialRepo: Repository<SampleMaterial>,
    @InjectRepository(SampleVersion) private readonly versionRepo: Repository<SampleVersion>,
    @InjectRepository(SampleShipRound) private readonly shipRoundRepo: Repository<SampleShipRound>,
    @InjectRepository(Customer) private readonly customerRepo: Repository<Customer>,
    @InjectRepository(Quotation) private readonly quoteRepo: Repository<Quotation>,
    private readonly numbering: NumberingService,
    private readonly dataSource: DataSource,
    private readonly quoteService: QuoteService,
    private readonly customerService: CustomerService,
  ) {}

  private buildMaterials(sampleId: number, materials: CreateSampleDto['materials']): SampleMaterial[] {
    // 前端表格空值是空串：DATE/DECIMAL/bigint 列遇 '' 直接 500（2026-07-27 报错记录实证 qty），统一归一
    const num = (v: any) => (v === '' || v == null ? null : v);
    return (materials ?? []).map((m, idx) => this.materialRepo.create({
      sample_id: sampleId, sort_order: (m.sortOrder as any) === '' || m.sortOrder == null ? idx : m.sortOrder,
      arrange_date: m.arrangeDate || null, item_name: m.itemName, width: m.width, colors: m.colors,
      part: m.part, composition: m.composition, code_band: m.codeBand, zipper_length: m.zipperLength,
      puller: m.puller, zipper_teeth: m.zipperTeeth, // 拉齿(B073)：DTO/实体都有，唯独这里漏映射，填了保存就静默丢
      unit: m.unit, qty: num(m.qty), gram_weight: m.gramWeight || null, size: m.size, ref_price: num(m.refPrice), actual_usage: num(m.actualUsage),
      supplier_id: num(m.supplierId), supplier_name: m.supplierName, image: m.image, remark: m.remark,
    }));
  }

  // 报价同步只读这几列（与 QuoteService.syncOneQuote 取值一致）。前后签名一样 = 这次保存没动材料，不必同步。
  // 2026-09-22 真库往返实证：原来样衣「打开→原样保存」也整表重建关联报价，批次前的代码一次就把 48 张报价改了，
  // 其中议价行被冲成零价行（如报价 105 总额 144.34→96.07）。业务改寄样/状态/图片时每存一次都在悄悄改报价。
  private quoteSyncSignature(rows: SampleMaterial[]): string {
    const n = (v: unknown) => (v == null || v === '' ? '' : String(+(v as any)));
    const s = (v: unknown) => String(v ?? '');
    return rows.map((r, i) => ({ r, i }))
      .sort((a, b) => (Number(a.r.sort_order ?? 0) - Number(b.r.sort_order ?? 0)) || (a.i - b.i))
      .map(({ r }) => [s(r.item_name).trim(), s(r.part), s(r.width), s(r.colors), s(r.supplier_name), n(r.actual_usage), n(r.qty)].join('\u0001'))
      .join('\u0002');
  }

  // #218 方向B：只有「供应商」这一列真的变了才去同步草稿报价（其它材料字段由既有 syncFromSample 管）。
  // 行序与 buildMaterials 一致：品名+部位+供应商 拼签名，忽略空串行。
  private supplierSignature(rows: Array<{ item_name?: string; part?: string; supplier_name?: string }>): string {
    return rows
      .map((r) => [String(r.item_name ?? '').trim(), String(r.part ?? '').trim(), String(r.supplier_name ?? '').trim()].join('\u0001'))
      .join('\u0002');
  }

  private buildShipRounds(sampleId: number, rounds: CreateSampleDto['shipRounds']): SampleShipRound[] {
    return (rounds ?? [])
      .filter((r) => r.size || r.qty != null || r.shipDate || r.shipNo || r.laborUnitPrice != null || r.laborAmount != null)
      .map((r, idx) => {
        const qty = r.qty != null ? Number(r.qty) : null;
        const unit = r.laborUnitPrice != null ? Number(r.laborUnitPrice) : null;
        // 金额优先取传入值,否则由数量×单价派生
        const amount = r.laborAmount != null ? Number(r.laborAmount)
          : (qty != null && unit != null ? +(qty * unit).toFixed(2) : null);
        return this.shipRoundRepo.create({
          sample_id: sampleId, sort_order: r.sortOrder ?? idx, round_no: r.roundNo ?? idx + 1,
          size: r.size, qty, ship_date: r.shipDate || null, ship_no: r.shipNo,
          return_date: r.returnDate || null, labor_unit_price: unit, labor_amount: amount, remark: r.remark,
        });
      });
  }

  /** 多轮工价汇总 → 回填 sample 顶层 labor_amount/piece_count(供对账/结算按现有字段读取,不破下游)。 */
  private summarizeRounds(rounds: SampleShipRound[]) {
    const pieceCount = rounds.reduce((s, r) => s + (Number(r.qty) || 0), 0);
    const laborAmount = +rounds.reduce((s, r) => s + (Number(r.labor_amount) || 0), 0).toFixed(2);
    // 单价取加权均价(金额/件数),仅作展示回填;件数为 0 时留空
    const unit = pieceCount > 0 ? +(laborAmount / pieceCount).toFixed(2) : null;
    return {
      piece_count: pieceCount || null,
      labor_amount: laborAmount || null,
      labor_unit_price: unit,
    };
  }

  /**
   * 各轮里最后一次寄样的日期（#104 nina：「填写了寄样时间，但是不显示」）。
   *
   * 列表那一列读的是顶层 `ship_sample_date`，而她填的是**多轮寄样子表**里的日期——
   * 两边从来没打通，所以填了也永远显示「—」。取最后一轮而不是第一轮：那一列想回答的是
   * 「这单最近一次是什么时候寄出去的」。
   */
  private latestShipDate(rounds: Array<{ ship_date?: string | null }>): string | null {
    const dates = rounds.map((r) => (r.ship_date ?? '').trim()).filter(Boolean);
    return dates.length ? dates.sort().at(-1)! : null;
  }

  private async log(sampleId: number, version: number, action: string, operatorId: number, remark?: string) {
    await this.versionRepo.save(this.versionRepo.create({
      sample_id: sampleId, version, action, operator_id: operatorId, remark,
    } as any));
  }

  async create(dto: CreateSampleDto, createdBy: number): Promise<SampleGarment> {
    // 中间商可空（用户反馈：直接客户没有中间商）——未选时回落最终买家；两者皆空才拒绝
    const middlemanId = dto.middlemanId ?? dto.customerId ?? dto.buyerId;
    if (!middlemanId) throw new BadRequestException('请选择中间商或最终买家（直接客户选最终买家即可）');
    const middleman = await this.customerRepo.findOne({ where: { id: middlemanId, deleted: 0 } });
    if (!middleman) throw new BadRequestException(`客户 #${middlemanId} 不存在`);

    // 材料明细至少 1 行且品名必填（设计稿 §A 校验）
    const materials = (dto.materials ?? []).filter((m) => m.itemName || m.supplierId || m.composition);
    if (materials.length === 0) throw new BadRequestException('材料明细至少 1 行');
    if (materials.some((m) => !m.itemName)) throw new BadRequestException('材料明细「品名」必填');

    let buyerName: string | undefined; let buyerNo: string | undefined;
    if (dto.buyerId) {
      const buyer = await this.customerRepo.findOne({ where: { id: dto.buyerId, deleted: 0 } });
      buyerName = buyer?.name; buyerNo = buyer?.customer_no;
    }
    const sample_no = await this.numbering.next(NUM_PREFIX.SAMPLE);

    // 寄样多轮:先构造(sample_id 待创建后回填)以便派生顶层工价
    const rounds0 = this.buildShipRounds(0, dto.shipRounds);
    const sum = this.summarizeRounds(rounds0);
    const saved = await this.dataSource.transaction(async (manager) => {
      const created = await manager.save(SampleGarment, manager.create(SampleGarment, {
        ...companyWhere(),
        sample_no, categories: dto.categories, customer_id: middlemanId, middleman_name: middleman.name,
        style_no: dto.styleNo, sample_size: dto.sampleSize, sample_qty: dto.sampleQty,
        buyer_id: dto.buyerId, buyer_name: buyerName, buyer_no: buyerNo,
        patternmaker_id: dto.patternmakerId, patternmaker_name: dto.patternmakerName,
        maker: dto.maker, make_date: today(),
        // 顶层没填就用最后一轮的寄样日期兜底：列表「寄出日期」列读的是这一栏（#104）
        ship_sample_date: dto.shipSampleDate || this.latestShipDate(rounds0), recipient: dto.recipient, file_location: dto.fileLocation,
        garment_remark: dto.garmentRemark, image1: dto.image1, image2: dto.image2, image3: dto.image3,
        feedback_attachments: dto.feedbackAttachments,
        // 多轮工价汇总回填(有多轮数据时覆盖单值,供对账/结算读取)
        ...(rounds0.length ? sum : {}),
        status: SampleStatus.PENDING, version: 1, created_by: createdBy, deleted: 0,
      }));
      await manager.save(SampleMaterial, this.buildMaterials(created.id, materials));
      if (rounds0.length) {
        await manager.save(SampleShipRound, rounds0.map((r) => ({ ...r, sample_id: created.id })));
      }
      return created;
    });
    await this.log(saved.id, saved.version ?? 1, 'CREATE', createdBy, saved.sample_no);
    return saved;
  }

  async findAll(query: QuerySampleDto, user?: { id: number; role?: string }) {
    const {
      page = 1, size = 20, keyword, status, exclude_abandoned, customer_id, patternmaker_id,
      style_no, middleman_name, patternmaker_name, maker, categories,
      make_start, make_end, ship_start, ship_end,
    } = query;
    const dateRange = (start?: string, end?: string) =>
      start && end ? Between(start, end) : start ? MoreThanOrEqual(start) : end ? LessThanOrEqual(end) : undefined;
    const makeDateCond = dateRange(make_start, make_end);
    const shipDateCond = dateRange(ship_start, ship_end);
    const base: FindOptionsWhere<SampleGarment> = {
      ...(query.scope === 'shared' ? { company_id: IsNull() } : sampleCompanyWhere()),
      deleted: 0,
      ...(status !== undefined
        ? { status }
        : exclude_abandoned
          ? { status: Not(SampleStatus.ABANDONED) }
          : {}),
      ...(customer_id !== undefined && { customer_id }),
      ...(patternmaker_id !== undefined && { patternmaker_id }),
      // 高级筛选（设计稿 §C：款号/中间商/制版师/制单人/类别/日期范围）
      ...(style_no && { style_no: Like(`%${style_no}%`) }),
      ...(middleman_name && { middleman_name: Like(`%${middleman_name}%`) }),
      ...(patternmaker_name && { patternmaker_name: Like(`%${patternmaker_name}%`) }),
      ...(maker && { maker: Like(`%${maker}%`) }),
      ...(categories && { categories: Like(`%${categories}%`) }),
      ...(makeDateCond && { make_date: makeDateCond }),
      ...(shipDateCond && { ship_sample_date: shipDateCond }),
    };
    // 版师默认范围：只看自己名下 + 未指派（设计稿 §C）
    const bases: FindOptionsWhere<SampleGarment>[] =
      user?.role === 'PATTERNMAKER' && patternmaker_id === undefined
        ? [{ ...base, patternmaker_id: user.id }, { ...base, patternmaker_id: IsNull() }]
        : [base];
    // 智能搜索：样衣编号/客户款号/中间商名称/最终买家/制版师/制单人员（设计稿 §C）
    const searchable = ['sample_no', 'style_no', 'middleman_name', 'buyer_name', 'patternmaker_name', 'maker'];
    const conds: FindOptionsWhere<SampleGarment>[] = keyword
      ? bases.flatMap((b) => searchable.map((f) => ({ ...b, [f]: Like(`%${keyword}%`) })))
      : bases;
    const where: FindOptionsWhere<SampleGarment> | FindOptionsWhere<SampleGarment>[] =
      conds.length === 1 ? conds[0] : conds;

    const [items, total] = await this.repo.findAndCount({
      where, skip: (page - 1) * size, take: size, order: { id: 'DESC' },
    });
    await this.maskConfidentialNames(items, user);
    return { items, total, page, size };
  }

  // 机密客户名称快照遮蔽(P1#18/A2):未授权用户在样衣列表/详情看到 🔒
  private async maskConfidentialNames<T extends { customer_id?: number; buyer_id?: number; middleman_name?: string; buyer_name?: string }>(
    rows: T[], user?: { id: number; role?: string },
  ): Promise<void> {
    if (!user) return;
    const ids = await this.customerService.visibleCustomerIds(user);
    if (ids === null) return;
    const visible = new Set(ids);
    for (const r of rows) {
      if (r.customer_id && !visible.has(+r.customer_id)) r.middleman_name = '🔒 机密' as any;
      if (r.buyer_id && !visible.has(+r.buyer_id)) r.buyer_name = '🔒 机密' as any;
    }
  }

  async findOne(id: number, user?: { id: number; role?: string }) {
    const entity = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
    const materials = await this.materialRepo.find({ where: { sample_id: id }, order: { sort_order: 'ASC' } });
    let shipRounds = await this.shipRoundRepo.find({ where: { sample_id: id }, order: { sort_order: 'ASC' } });
    // 存量兼容:无多轮记录但有旧单值寄样/工价字段 → 合成「第一轮」供前端显示(不落库,首存时前端会回传)
    //
    // 【数量与寄样日期也要带出来】(#103 nina：「快递运单号是根据上面填的自动生成的，
    // 那数量和寄样时间是否也可以自动生成，这样就不用再填写一遍了」)——单号带了、尺码带了，
    // 偏偏数量取的是版师才填的 piece_count、日期取的是顶层寄样日期，业务建单时这两个都还是空的，
    // 于是页面上一行里三格有值两格空，只能照着上面再抄一遍。改为按「版师填的 → 业务填的」依次兜底。
    if (shipRounds.length === 0 && (entity.material_ship_no || entity.piece_count != null || entity.labor_amount != null || entity.return_no)) {
      shipRounds = [this.shipRoundRepo.create({
        sample_id: id, sort_order: 0, round_no: 1,
        size: entity.sample_size, qty: entity.piece_count ?? entity.sample_qty,
        ship_date: entity.ship_sample_date || entity.material_ship_date, ship_no: entity.material_ship_no,
        return_date: entity.return_date, labor_unit_price: entity.labor_unit_price,
        labor_amount: entity.labor_amount, remark: null as any,
      })];
    }
    await this.maskConfidentialNames([entity], user);
    return { ...entity, materials, shipRounds };
  }

  async update(id: number, dto: UpdateSampleDto, operatorId?: number): Promise<SampleGarment> {
    const entity = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
    // 允许状态与前端 SampleEditView 共用 @i9/types.SAMPLE_EDITABLE_STATUSES（页面在其它状态直接只读）
    if (!SAMPLE_EDITABLE_STATUSES.includes(entity.status)) {
      throw new BadRequestException('该状态样衣不允许修改基本信息');
    }
    // 中间商/最终买家改动:回填名称/编号快照(编辑态联动,设计稿页面事件)
    // 中间商可空（直接客户无中间商）：清空时回落最终买家；两者皆空才拒绝
    let mmName: string | undefined;
    if (dto.middlemanId !== undefined) {
      const effectiveId = dto.middlemanId ?? dto.buyerId ?? null;
      if (!effectiveId) throw new BadRequestException('请选择中间商或最终买家（直接客户选最终买家即可）');
      const mm = await this.customerRepo.findOne({ where: { id: effectiveId, deleted: 0 } });
      if (!mm) throw new BadRequestException(`客户 #${effectiveId} 不存在`);
      mmName = mm.name;
      if (dto.middlemanId == null) dto.middlemanId = effectiveId; // 落库统一为有效客户 id
    }
    let buyerName: string | null | undefined; let buyerNo: string | null | undefined;
    if (dto.buyerId !== undefined) {
      if (dto.buyerId) {
        const b = await this.customerRepo.findOne({ where: { id: dto.buyerId, deleted: 0 } });
        buyerName = b?.name ?? null; buyerNo = b?.customer_no ?? null;
      } else { buyerName = null; buyerNo = null; }
    }
    let quoteSupplierSynced = 0;
    const saved = await this.dataSource.transaction(async (manager) => {
      if (dto.categories !== undefined) entity.categories = dto.categories;
      if (dto.styleNo !== undefined) entity.style_no = dto.styleNo;
      if (dto.sampleSize !== undefined) entity.sample_size = dto.sampleSize;
      if (dto.sampleQty !== undefined) entity.sample_qty = (dto.sampleQty as any) === '' ? null : (dto.sampleQty as number); // '' 须归 NULL（举一反三 B7）
      if (dto.recipient !== undefined) entity.recipient = dto.recipient;
      if (dto.fileLocation !== undefined) entity.file_location = dto.fileLocation;
      if (dto.garmentRemark !== undefined) entity.garment_remark = dto.garmentRemark;
      if (dto.shipSampleDate !== undefined) entity.ship_sample_date = dto.shipSampleDate || null;
      // 事后可改：推送版师时录错的单号/日期，原先在界面上是只读的，改不了（#96）
      if (dto.materialShipNo !== undefined) entity.material_ship_no = dto.materialShipNo || null;
      if (dto.materialShipDate !== undefined) entity.material_ship_date = dto.materialShipDate || null;
      if (dto.image1 !== undefined) entity.image1 = dto.image1;
      if (dto.image2 !== undefined) entity.image2 = dto.image2;
      if (dto.image3 !== undefined) entity.image3 = dto.image3;
      if (dto.feedbackAttachments !== undefined) entity.feedback_attachments = dto.feedbackAttachments;
      // 此前静默丢弃的字段(设计稿:业务可改中间商/买家/制版师/制单人员)
      if (dto.middlemanId !== undefined) { entity.customer_id = dto.middlemanId; entity.middleman_name = mmName as string; }
      if (dto.buyerId !== undefined) { entity.buyer_id = dto.buyerId || null; entity.buyer_name = buyerName ?? null; entity.buyer_no = buyerNo ?? null; }
      if (dto.patternmakerId !== undefined) entity.patternmaker_id = (dto.patternmakerId as any) === '' ? null : dto.patternmakerId; // '' 须归 NULL（举一反三 B7）
      if (dto.patternmakerName !== undefined) entity.patternmaker_name = dto.patternmakerName;
      if (dto.maker !== undefined) entity.maker = dto.maker;
      // 寄样多轮:重存子表并把工价汇总回填顶层(供对账/结算),不破下游
      if (dto.shipRounds !== undefined) {
        const rounds = this.buildShipRounds(id, dto.shipRounds);
        const sum = this.summarizeRounds(rounds);
        entity.piece_count = sum.piece_count as any;
        entity.labor_amount = sum.labor_amount as any;
        entity.labor_unit_price = sum.labor_unit_price as any;
        // 顶层「寄样日期」空着时，用最后一轮的兜底——列表那一列读的是它（#104）
        if (!entity.ship_sample_date) entity.ship_sample_date = this.latestShipDate(rounds) as any;
      }
      const updated = await manager.save(SampleGarment, entity);
      if (dto.materials !== undefined) {
        const before = await manager.find(SampleMaterial, { where: { sample_id: id }, order: { sort_order: 'ASC', id: 'ASC' } });
        const rows = this.buildMaterials(id, dto.materials);
        await manager.delete(SampleMaterial, { sample_id: id });
        await manager.save(SampleMaterial, rows);
        // #218/#215 方向B：供应商变更 → 只同步 DRAFT/ADJUSTING 报价的供应商列（QUOTED/ORDERED 快照不覆盖），
        // 返回更新张数给前端提示「已同步更新 X 张草稿报价的供应商」。先于整表材料同步执行，
        // 否则 syncFromSample 会先把草稿行的供应商刷成新值、这里就数不出「本次同步了几张」。
        if (this.supplierSignature(before ?? []) !== this.supplierSignature(rows)) {
          quoteSupplierSynced = await this.quoteService.syncSupplierFromSample(id, manager);
        }
        // 样衣材料修改→同步未成单报价(P1#11 已拍板):品名匹配保留议价,已成单不动。
        // 放进同一事务(B075)：原来在提交之后裸调，同步中途失败就「样衣已改、报价改了一半、接口 500」，重试又再删一遍明细
        // 只在材料真的变了时同步（见 quoteSyncSignature）：拍板的是「样衣材料修改」触发，不是「样衣保存」触发
        if (this.quoteSyncSignature(before ?? []) !== this.quoteSyncSignature(rows)) {
          await this.quoteService.syncFromSample(id, manager);
        }
      }
      if (dto.shipRounds !== undefined) {
        await manager.delete(SampleShipRound, { sample_id: id });
        await manager.save(SampleShipRound, this.buildShipRounds(id, dto.shipRounds));
      }
      return updated;
    });
    await this.log(id, entity.version, 'UPDATE', operatorId ?? entity.created_by);
    // 只有本次真的提交了材料明细才返回同步张数（前端据此提示；没材料的普通保存不误导）
    if (dto.materials !== undefined) Object.assign(saved, { quoteSupplierSynced });
    return saved;
  }

  // 行级「生成材料订单」(样衣稿🟠按钮,B方案落地):为该材料行生成一张【无合同费用对账单】(打样材料),
  // 金额=数量×参考价格,供应商带入,直接进对账→付款链(打样采购小额零星,不走合同/门户全套)
  async purchaseMaterial(sampleId: number, materialId: number, userId: number) {
    const { rec, version, remark } = await this.dataSource.transaction(async manager => {
      const sample = await manager.findOne(SampleGarment, {
        where: { ...sampleCompanyWhere(), id: sampleId, deleted: 0 }, lock: { mode: 'pessimistic_write' },
      });
      if (!sample) throw new NotFoundException(`样衣 #${sampleId} 不存在`);
      const material = await manager.findOne(SampleMaterial, { where: { id: materialId, sample_id: sampleId } });
      if (!material) throw new NotFoundException(`材料行 #${materialId} 不属于该样衣`);
      const qty = +(material.qty ?? 0);
      const price = +(material.ref_price ?? 0);
      if (!(qty > 0) || !(price > 0)) throw new BadRequestException('该行需先填写 数量 与 参考价格 再生成采购');
      let factoryId = material.supplier_id ? +material.supplier_id : null;
      if (!factoryId && material.supplier_name) {
        const factory = await manager.findOne(Factory, { where: { name: material.supplier_name, deleted: 0 } });
        factoryId = factory ? +factory.id : null;
      }
      if (!factoryId) throw new BadRequestException('该行供应商未落工厂库,请先在行内从工厂库选择供应商');

      // 同一材料行在两家公司中仍是一笔采购。先锁样衣再按材料行编号查重，避免切换主体或同时操作后重复对账。
      const rowTag = `[行#${materialId}]`;
      const dup = await manager.findOne(Reconciliation, {
        where: {
          type: ReconcileType.NO_CONTRACT, sub_type: 'EXPENSE', description: Like(`%${rowTag}%`), deleted: 0,
        },
        select: ['id', 'reconcile_no', 'company_id'],
      });
      if (dup) {
        const company = currentCompanyId();
        const no = company === undefined || company === Number(dup.company_id) ? ' ' + dup.reconcile_no : '';
        throw new BadRequestException(`该材料行已生成过对账单${no}，请勿重复生成（如需重建请先删除原有草稿对账单）`);
      }
      const amount = +(qty * price).toFixed(4);
      const reconcile_no = await this.numbering.nextWithSegment(NUM_PREFIX.RECONCILIATION, sample.style_no || sample.sample_no || 'YY');
      const saved = await manager.save(Reconciliation, manager.create(Reconciliation, {
        ...companyWhere(), reconcile_no, type: ReconcileType.NO_CONTRACT, sub_type: 'EXPENSE',
        style_no: sample.style_no ?? null, factory_id: factoryId, total_amount: amount, status: ReconciliationStatus.DRAFT,
        // 结算按「打样材料」归集费用，[行#id] 标明原始材料行。
        description: `打样材料采购 · ${sample.sample_no} · ${material.item_name} × ${qty} @ ${price} ${rowTag}`,
        created_by: userId, deleted: 0,
      }));
      await manager.save(ReconciliationExpenseItem, manager.create(ReconciliationExpenseItem, {
        reconcile_id: saved.id, expense_name: `打样材料·${material.item_name ?? ''}`.slice(0, 100),
        amount, style_no: sample.style_no ?? null,
      }));
      return { rec: saved, version: sample.version, remark: `${material.item_name}×${qty} → ${reconcile_no}` };
    });
    await this.log(sampleId, version, 'PURCHASE', userId, remark);
    return rec;
  }

  // 废弃(P2#25/qc B4):不删改废弃——下游(报价/订单)引用留快照;已成单不可废弃;废弃后不可编辑(状态守卫天然拦截)
  async abandon(id: number, operatorId: number): Promise<SampleGarment> {
    const entity = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
    if (entity.status === SampleStatus.ORDERED) throw new BadRequestException('已成单样衣不可废弃');
    if (entity.status === SampleStatus.ABANDONED) throw new BadRequestException('该样衣已是废弃状态');
    entity.status = SampleStatus.ABANDONED;
    const saved = await this.repo.save(entity);
    await this.log(id, entity.version, 'ABANDON', operatorId);
    return saved;
  }

  // 推送版师：填材料寄出单号 / 指派制版师 → 打样中（设计稿页面事件）
  async pushPatternmaker(id: number, dto: PushPatternmakerDto, operatorId: number): Promise<SampleGarment> {
    const entity = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
    if (![SampleStatus.PENDING, SampleStatus.SAMPLING].includes(entity.status)) {
      throw new BadRequestException('当前状态不允许推送版师(仅待派单/打样中)');
    }
    if (dto.patternmakerId !== undefined) entity.patternmaker_id = dto.patternmakerId;
    if (dto.patternmakerName !== undefined) entity.patternmaker_name = dto.patternmakerName;
    if (dto.materialShipNo) {
      entity.material_ship_no = dto.materialShipNo;
      // 手填优先，没填才落当天：材料常常是先寄出、隔几天才有空录系统，
      // 一律写当天等于把寄出日期记错（#96 nina）。
      entity.material_ship_date = dto.materialShipDate || today();
    }
    entity.status = SampleStatus.SAMPLING;
    const saved = await this.repo.save(entity);
    await this.log(id, entity.version, 'PUSH', operatorId, dto.materialShipNo);
    return saved;
  }

  // 版师视图保存：实际耗用/拉链长度 + 寄回单号 + 件数 + 工时单价（工时金额自动）
  async patternmakerSave(id: number, dto: PatternmakerSaveDto, operatorId: number): Promise<SampleGarment> {
    const entity = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
    // 指派归属校验(L2):版师仅能写自己名下的样衣(实耗/工价直接驱动对账金额);管理员等角色按既有惯例放行
    // controller 仅传 operatorId,角色经 sys_user 回查(同 purchaseMaterial 跨模块取 Factory 的 dataSource 惯例)
    const operator = await this.dataSource.getRepository(SysUser).findOne({ where: { id: operatorId } });
    const isPatternmaker = operator?.role === UserRole.PATTERNMAKER;
    if (isPatternmaker && entity.patternmaker_id != null
      && Number(entity.patternmaker_id) !== Number(operatorId)) {
      throw new ForbiddenException('仅该样衣的指派制版师可保存实耗/工价');
    }
    if (!SAMPLE_PM_EDITABLE_STATUSES.includes(entity.status)) { // 与版师视图页面共用同一份允许状态
      throw new BadRequestException('当前状态不允许版师保存(样衣未在打样/寄回/对账阶段,或已成单/完成)');
    }
    // 未指派版师的样衣(B076)：原来任一版师账号都能写件数×单价直接生成对账金额。
    // 不直接拒（业务忘了指派、版师已经做完是常态），而是第一个来保存的版师把自己绑成指派版师，之后只有他能改；留一条变更记录
    let claimed = false;
    if (isPatternmaker && entity.patternmaker_id == null) {
      entity.patternmaker_id = Number(operatorId);
      if (operator?.real_name) entity.patternmaker_name = operator.real_name;
      claimed = true;
    }

    // 材料行只能改本样衣已有的行(B077)：原来 if (m.id) 让没 id 的行悄悄消失、别的样衣的 id 也悄悄不生效，
    // 版师以为存上了其实没有；这里先校验清楚再动库
    const materialRows = dto.materials ?? [];
    if (materialRows.length) {
      const noId = materialRows.findIndex((m) => !m.id);
      if (noId >= 0) throw new BadRequestException(`材料明细第 ${noId + 1} 行缺少行号，请刷新页面后重新保存`);
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      if (materialRows.length) {
        const ownRows = await manager.find(SampleMaterial, { where: { sample_id: id }, select: ['id', 'actual_usage'] as any });
        const own = new Map((ownRows ?? []).map((r) => [Number(r.id), r.actual_usage] as const));
        const alien = materialRows.find((m) => !own.has(Number(m.id)));
        if (alien) throw new BadRequestException(`材料行 #${alien.id} 不属于该样衣，请刷新页面后重新保存`);
        // 逐行 update 收进同一事务(B077)：原来第 5 行失败前 4 行已落库，且半截状态被推给报价
        for (const m of materialRows) {
          await manager.update(SampleMaterial, { id: m.id, sample_id: id }, { actual_usage: m.actualUsage, zipper_length: m.zipperLength });
        }
        // 版师实测耗用落库→同步未成单报价的报价耗用(P1#11:实耗替换预估)，与材料更新同一事务(B075)。
        // 只有实耗真的改了才同步：版师只填寄回单号/工价时页面也会把全部材料行带上，原来每存一次都重建报价
        const n = (v: unknown) => (v == null || v === '' ? '' : String(+(v as any)));
        if (materialRows.some((m) => m.actualUsage !== undefined && n(m.actualUsage) !== n(own.get(Number(m.id))))) {
          await this.quoteService.syncFromSample(id, manager);
        }
      }
      if (dto.returnNo) {
        entity.return_no = dto.returnNo;
        entity.return_date = today();
        entity.status = SampleStatus.RETURNED;
      }
      if (dto.feedbackAttachments !== undefined) entity.feedback_attachments = dto.feedbackAttachments;
      // 版师按轮填工价(#5 多轮):重存子表 + 汇总回填顶层 + 进对账态(自动生成对账单触发点)
      if (dto.shipRounds !== undefined) {
        const rounds = this.buildShipRounds(id, dto.shipRounds);
        const sum = this.summarizeRounds(rounds);
        await manager.delete(SampleShipRound, { sample_id: id });
        if (rounds.length) await manager.save(SampleShipRound, this.buildShipRounds(id, dto.shipRounds));
        entity.piece_count = sum.piece_count as any;
        entity.labor_unit_price = sum.labor_unit_price as any;
        entity.labor_amount = sum.labor_amount as any;
        if (sum.labor_amount) entity.status = SampleStatus.RECONCILED;
      } else if (dto.pieceCount !== undefined || dto.laborUnitPrice !== undefined) {
        // 兼容旧单值路径:版师填件数+单价 → 工时金额公式生效 + 状态已对账
        if (dto.pieceCount === undefined || dto.laborUnitPrice === undefined) {
          throw new BadRequestException('版师保存：件数与工时单价必须同时填写');
        }
        entity.piece_count = dto.pieceCount;
        entity.labor_unit_price = dto.laborUnitPrice;
        entity.labor_amount = +(dto.pieceCount * dto.laborUnitPrice).toFixed(2);
        entity.status = SampleStatus.RECONCILED;
      }
      return manager.save(SampleGarment, entity);
    });
    if (claimed) {
      await this.log(id, entity.version, 'PATTERNMAKER_CLAIM', operatorId,
        `样衣未指派版师，由 ${operator?.real_name ?? `#${operatorId}`} 保存时自动绑定为指派版师`);
    }
    await this.log(id, entity.version, 'PATTERNMAKER_SAVE', operatorId, dto.returnNo);
    return saved;
  }

  async markShipped(id: number, dto: ShipSampleDto, operatorId?: number): Promise<SampleGarment> {
    // 事务内锁行再判状态(B065，同 payment.service markPaid 范式)：原来先查后 save 无锁，两人同时点后写的盖掉先写的
    const saved = await this.dataSource.transaction(async (manager: EntityManager) => {
      const entity = await manager.findOne(SampleGarment, { where: { ...sampleCompanyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
      if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
      if (![SampleStatus.SAMPLING, SampleStatus.SHIPPED].includes(entity.status)) {
        throw new BadRequestException('当前状态不允许标记寄出');
      }
      entity.ship_sample_date = dto.shipSampleDate || today();
      entity.status = SampleStatus.SHIPPED;
      return manager.save(SampleGarment, entity);
    });
    await this.log(id, saved.version, 'SHIP', operatorId ?? saved.created_by, saved.ship_sample_date);
    return saved;
  }

  /**
   * 撤销「已寄出」，退回打样中（2026-08-13 #95 Nina：「误点这个已寄出怎么取消？」）。
   *
   * 【为什么必须有这个】原来状态一进「已寄出」就锁死：基本信息改不了、也推不了版师，
   * 界面上没有任何回头路。系统报错里同一天就留下 5 条——她试了改（4 次「该状态样衣不允许
   * 修改基本信息」）、又试了推版师（1 次「当前状态不允许推送版师」）。**误点一下就卡住，
   * 这不是状态机严谨，是没给出口。**
   *
   * 【只允许从 SHIPPED 退回】再往后（已寄回/已对账/已完成）就牵扯版师填的数据和对账单，
   * 不能一键抹掉；那种情况仍然走人工。寄出日期一并清掉，否则退回后还挂着个假日期。
   */
  async undoShipped(id: number, operatorId?: number): Promise<SampleGarment> {
    const entity = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
    if (entity.status !== SampleStatus.SHIPPED) {
      throw new BadRequestException(
        `只有「已寄出」可以撤销（当前 ${SAMPLE_STATUS_LABEL[entity.status] ?? entity.status}）；`
        + '已寄回之后的状态牵扯版师填的数据与对账单，请联系管理员处理',
      );
    }
    entity.status = SampleStatus.SAMPLING;
    entity.ship_sample_date = null as any;   // 退回后别留着一个假的寄出日期
    const saved = await this.repo.save(entity);
    await this.log(id, entity.version, 'UNDO_SHIP', operatorId ?? entity.created_by);
    return saved;
  }

  async complete(id: number, operatorId?: number): Promise<SampleGarment> {
    const entity = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
    if (![SampleStatus.RECONCILED, SampleStatus.DONE].includes(entity.status)) {
      throw new BadRequestException('当前状态不允许标记完成(需先对账)');
    }
    entity.status = SampleStatus.DONE;
    const saved = await this.repo.save(entity);
    await this.log(id, entity.version, 'COMPLETE', operatorId ?? entity.created_by);
    return saved;
  }

  // 被客户报价转销售合同后自动置已成单（B1，供报价/合同模块调用）
  async markOrdered(id: number): Promise<void> {
    await this.repo.update({ ...sampleCompanyWhere(), id, deleted: 0 }, { status: SampleStatus.ORDERED });
  }

  // 复制：基本信息+材料明细复制；寄样跟踪/状态/制单日期不复制；新单待派单（设计稿加强复制）
  async copy(id: number, createdBy: number): Promise<SampleGarment> {
    const src = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!src) throw new NotFoundException(`样衣 #${id} 不存在`);
    const srcMaterials = await this.materialRepo.find({ where: { sample_id: id }, order: { sort_order: 'ASC' } });
    const sample_no = await this.numbering.next(NUM_PREFIX.SAMPLE);
    const newSample = await this.dataSource.transaction(async (manager) => {
      const saved = await manager.save(SampleGarment, manager.create(SampleGarment, {
        ...companyWhere(),
        sample_no, categories: src.categories, customer_id: src.customer_id, middleman_name: src.middleman_name,
        style_no: src.style_no, sample_size: src.sample_size, sample_qty: src.sample_qty,
        buyer_id: src.buyer_id, buyer_name: src.buyer_name, buyer_no: src.buyer_no,
        patternmaker_id: src.patternmaker_id, patternmaker_name: src.patternmaker_name,
        maker: src.maker, make_date: today(), recipient: src.recipient, file_location: src.file_location,
        garment_remark: src.garment_remark, status: SampleStatus.PENDING, version: 1, created_by: createdBy, deleted: 0,
      }));
      const copied = srcMaterials.map((m, idx) => manager.create(SampleMaterial, {
        sample_id: saved.id, sort_order: idx, arrange_date: m.arrange_date, item_name: m.item_name,
        width: m.width, colors: m.colors, part: m.part, composition: m.composition, code_band: m.code_band,
        zipper_length: m.zipper_length, puller: m.puller, zipper_teeth: m.zipper_teeth, qty: m.qty, unit: m.unit,
        gram_weight: m.gram_weight, // 克重与拉齿一并复制(B078)：复制面料样衣克重列变空，导入报价/工艺单缺值
        size: m.size, ref_price: m.ref_price,
        supplier_id: m.supplier_id, supplier_name: m.supplier_name, image: m.image, remark: m.remark,
      }));
      if (copied.length) await manager.save(SampleMaterial, copied);
      return saved;
    });
    await this.log(newSample.id, newSample.version ?? 1, 'COPY', createdBy, `复制自 ${src.sample_no ?? `#${id}`}`);
    return newSample;
  }

  // 历史样衣批量导入：中间商按名称精确匹配；材料串按分号拆为品名行；复用 create（含类别/材料校验）
  async importBatch(rows: ImportSampleRowDto[], createdBy: number) {
    let ok = 0;
    const failures: Array<{ row: number; reason: string }> = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      try {
        const middleman = await this.customerRepo.findOne({ where: { name: r.middlemanName, deleted: 0 } });
        if (!middleman) throw new BadRequestException(`中间商「${r.middlemanName}」不存在（需与客户资料名称完全一致）`);
        const materials = String(r.materials ?? '')
          .split(/[;；]/).map((s) => s.trim()).filter(Boolean)
          .map((itemName) => ({ itemName }));
        if (!materials.length) throw new BadRequestException('材料品名为空（分号分隔，至少 1 个）');
        await this.create({
          categories: r.categories, middlemanId: middleman.id, styleNo: r.styleNo,
          patternmakerName: r.patternmakerName || undefined, maker: r.maker || undefined,
          materials,
        } as CreateSampleDto, createdBy);
        ok += 1;
      } catch (e: any) {
        failures.push({ row: i + 1, reason: e?.message ?? '未知错误' });
      }
    }
    return { ok, fail: failures.length, failures };
  }

  async getVersionHistory(id: number): Promise<SampleVersion[]> {
    await this.findOne(id);
    return this.versionRepo.find({ where: { sample_id: id }, order: { created_at: 'ASC' } });
  }

  // ★ v1.3 删除规则（A6）：仅待派单可删；被客户报价单引用则阻止删除
  async remove(id: number): Promise<void> {
    const entity = await this.repo.findOne({ where: { ...sampleCompanyWhere(), id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`样衣 #${id} 不存在`);
    if (entity.status !== SampleStatus.PENDING) {
      throw new BadRequestException('仅「待派单」状态的样衣可删除');
    }
    const refQuotes = await this.quoteRepo.find({ where: { sample_id: id, deleted: 0 }, select: ['quote_no', 'company_id'], take: 5 });
    if (refQuotes.length > 0) {
      const company = currentCompanyId();
      const nos = refQuotes.filter(q => company === undefined || Number(q.company_id) === company).map(q => q.quote_no);
      throw new BadRequestException(`已被报价单${nos.length ? ' ' + nos.join('、') : ''} 引用，无法删除`);
    }
    entity.deleted = 1;
    await this.repo.save(entity);
  }
}
