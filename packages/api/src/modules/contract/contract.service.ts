import { companyWhere, companySql, currentCompanyId } from '../../common/company-scope';
import { userNames } from '../../common/utils/user-names';
import {
  Injectable, NotFoundException, BadRequestException, ForbiddenException, Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, FindOptionsWhere, Like, DataSource, In, EntityManager, Not, IsNull } from 'typeorm';
import { Contract, ContractStatus } from './contract.entity';
import { ContractMaterial } from './contract-material.entity';
import { ContractShipment } from './contract-shipment.entity';
import { ContractShipmentItem } from './contract-shipment-item.entity';
import { ContractPortalLog, PortalOperatorType } from './contract-portal-log.entity';
import { OrderMaterial } from '../order/order-material.entity';
import { OrderMain } from '../order/order-main.entity';
import { OrderSizeMatrix } from '../order/order-size-matrix.entity';
import { Factory } from '../factory/factory.entity';
import { SupplierAccount } from '../auth/supplier-account.entity';
import { Reconciliation } from '../reconciliation/reconciliation.entity';
import { ReconciliationShipment } from '../reconciliation/reconciliation-shipment.entity';
import { Prepayment } from '../payment/prepayment.entity';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { ChangeLogService } from '../../common/changelog/change-log.service';
import { SysConfigService } from '../../common/config/sys-config.service';
import { todayLocal, toLocalDateStr, dateColToStr } from '../../common/utils/local-date';
import {
  ContractPortalStatus, ContractType, OrderStatus, ApprovalStatus, APPROVAL_THRESHOLD_KEYS, isAdminRole,
  findSplitDupConflicts, perColorRowErrors, matrixColorsOf,
} from '@i9/types';

// 账期规则（06-对账付款设计稿 v1.4「v1.3 业务定」+ 补充确认清单 C）：材料 = 发货日+90天，加工 = 发货日+45天（可人工改）
const DEFAULT_ACCOUNT_PERIOD_DAYS: Record<ContractType, number> = {
  [ContractType.MATERIAL]: 90,
  [ContractType.PROCESS]: 45,
  [ContractType.SUPPLEMENT]: 90,
};
import { CreateContractDto } from './dto/create-contract.dto';
import { UpdateContractDto } from './dto/update-contract.dto';
import { QueryContractDto } from './dto/query-contract.dto';
import { PaperStampContractDto } from './dto/paper-stamp-contract.dto';

// 加工合同价格包含项默认勾选（设计稿 04 v1.3：取自真实加工合同「以上价格包含…」写法；胶袋默认不含）
const DEFAULT_PRICE_INCLUDES = ['工缴', '裁剪', '线', '后道', '运费', '纸箱', '拷贝纸', '干燥剂', '运杂费', '进仓费'];

// 交货期限默认偏移（设计稿 合同 A7：加工=订单交期−10天 / 材料=−45天，可改）
const DELIVERY_OFFSET_DAYS: Record<ContractType, number> = {
  [ContractType.MATERIAL]: 45,
  [ContractType.PROCESS]: 10,
  [ContractType.SUPPLEMENT]: 45,
};

function minusDays(date: Date | string | null | undefined, days: number): string | null {
  if (!date) return null;
  // B061：业务日期取本地日历日。DATE 列经 mysql2 出来是本地零点的 Date，走 toISOString 会退回前一天，
  // 减完再 toISOString 又退一天——凌晨/任何时段都差一天。先归一成 'YYYY-MM-DD' 再按本地日期减
  const s = dateColToStr(date);
  if (!s) return null;
  const d = new Date(`${s.slice(0, 10)}T00:00:00`);
  if (isNaN(d.getTime())) return null;
  d.setDate(d.getDate() - days);
  return toLocalDateStr(d);
}

// 占位工厂只认名字（见 generateFromOrder 的 getPlaceholder）：推送/回填供应商都要把它排除在「真实供应商」之外
const PLACEHOLDER_FACTORY_NAME = '待定供应商';

// 整数类单位（设计稿 订单⑤：损耗后向上取整）
const INT_UNITS = ['个', '条', '只', '件', '粒', '套', '对', 'pcs', 'PCS', 'PC'];

// MySQL 唯一索引冲突判定（2026-07-19 排查 L11）：contract_no 是合同表唯一业务键，
// 并发建补料撞号时 mysql2 抛 ER_DUP_ENTRY(errno 1062)，捕获后重试/转业务异常，不裸 500
function isDuplicateContractNo(e: any): boolean {
  const code = e?.code ?? e?.driverError?.code;
  return code === 'ER_DUP_ENTRY' || e?.errno === 1062 || e?.driverError?.errno === 1062;
}

@Injectable()
export class ContractService {
  private readonly logger = new Logger(ContractService.name);

  constructor(
    @InjectRepository(Contract) private readonly repo: Repository<Contract>,
    @InjectRepository(ContractMaterial) private readonly materialRepo: Repository<ContractMaterial>,
    @InjectRepository(ContractShipment) private readonly shipmentRepo: Repository<ContractShipment>,
    @InjectRepository(ContractPortalLog) private readonly logRepo: Repository<ContractPortalLog>,
    @InjectRepository(OrderMaterial) private readonly orderMaterialRepo: Repository<OrderMaterial>,
    @InjectRepository(OrderMain) private readonly orderRepo: Repository<OrderMain>,
    @InjectRepository(OrderSizeMatrix) private readonly matrixRepo: Repository<OrderSizeMatrix>,
    @InjectRepository(Factory) private readonly factoryRepo: Repository<Factory>,
    @InjectRepository(SupplierAccount) private readonly supplierRepo: Repository<SupplierAccount>,
    private readonly numbering: NumberingService,
    private readonly changeLog: ChangeLogService,
    private readonly config: SysConfigService,
    private readonly dataSource: DataSource,
  ) {}

  // 分色/分码出行（设计稿 合同 A4 / 订单 v1.0）：材料按订单【尺码数量搭配】矩阵拆行——
  // 分色→各颜色一行、分码→各尺码一行；某色(码)该料量 = 该色(码)件数 × 单件耗用 × (1+损耗率)，
  // 无耗用数据时按件数占比分摊最终采购量；整数类单位向上取整。不拆分则单行(采购量含损耗)。
  private expandMaterialLines(
    om: OrderMaterial,
    matrixRows: any[],
    styleNo: string | null,
    deliveryDate: string | null,
  ): Array<Record<string, any>> {
    const base = {
      item_name: om.item_name,
      spec: [om.width, om.composition].filter(Boolean).join(' / ') || undefined,
      // 拉链三件套是合同快照的一部分：供应商合同按真实版式要各自成列印出来，
      // 拼进 spec 就没法单独排版了（2026-08-08 用户给的真实合同格式）
      puller: om.puller || undefined,
      zipper_teeth: om.zipper_teeth || undefined,
      code_band: om.code_band || undefined,
      unit: om.unit,
      unit_price: +om.unit_price || 0,
      style_no: styleNo || undefined,
      delivery_date: deliveryDate || undefined,
      // 行级溯源：一条订单材料可能分色/分码展开成多条合同行，它们都指回同一条订单材料，
      // 订单编辑页据此精确标出「这一行已生成合同」（用户反馈 2026-08-03）
      order_material_id: om.id,
    };
    const mode = om.split_mode;
    // 按色单行（#122）：这一行本来就只代表一个颜色，量已按该色件数算好——原样成一行，
    // 颜色就是行上选的矩阵颜色；不同供应商由外层按供应商分单，自然落到不同合同
    // 颜色不在矩阵里的按色单行在进入这里之前就被 assertPerColorRowsValid 拦下（B055 同类），不会带出 qty 0 的行
    if (mode === 'PER_COLOR') {
      return [{
        ...base,
        color: om.color || undefined,
        qty: (+om.final_purchase! > 0 ? +om.final_purchase! : +om.total_purchase!) || 0,
        qty_source: '采购量·按色单行',
      }];
    }
    // BY_BOTH = 颜色×尺码同时拆（用户反馈 2026-08-07 King：「材料拆分有的要按颜色按尺码都分」）。
    // 【为什么叫 BY_BOTH 不叫 BY_COLOR_SIZE】split_mode 是 VARCHAR(10)，BY_COLOR_SIZE 有 13 个字符，
    // 插进去就是 Data too long → 保存订单必 500。这正是 CLAUDE.md 里记着的「组合值超列宽」那一类，
    // 用 7 个字符的 BY_BOTH 规避，不动表结构。**要改名先看列宽。**
    if ((mode === 'BY_COLOR' || mode === 'BY_SIZE' || mode === 'BY_BOTH') && matrixRows?.length) {
      const keyOf = (r: any): { key: string; color: string; size: string } => {
        const color = String(r?.color ?? '').trim();
        const size = String(r?.size ?? '').trim();
        if (mode === 'BY_COLOR') return { key: color, color, size: '' };
        if (mode === 'BY_SIZE') return { key: size, color: '', size };
        // 颜色与尺码都要有才成组，缺一个就说明这行矩阵数据不完整，跳过比拼出"黑色|"这种空维度好
        // 【别用 `${color} ${size}` 这类拼串】颜色里本来就带空格（导入的色号形如
        // 「10 White 增白色」），拼出来会有歧义；更别用不可见分隔符——曾误写成裸 NUL 字节，
        // 结果整个文件被 git/grep 判成二进制、diff 和搜索全废。JSON 化最稳且仍是纯文本。
        return { key: color && size ? JSON.stringify([color, size]) : '', color, size };
      };
      const groups = new Map<string, number>();
      const dims = new Map<string, { color: string; size: string }>();
      for (const r of matrixRows) {
        const { key, color, size } = keyOf(r);
        // 新矩阵结构 qtys=各PO数量数组；旧平铺行 qty 单值
        const qty = Array.isArray(r?.qtys)
          ? r.qtys.reduce((s: number, n: any) => s + (+n || 0), 0)
          : +r?.qty || 0;
        if (!key || !qty) continue;
        groups.set(key, (groups.get(key) ?? 0) + qty);
        if (!dims.has(key)) dims.set(key, { color, size });
      }
      if (groups.size) {
        const per = +om.net_usage || 0;
        const loss = 1 + (+om.loss_rate || 0) / 100;
        const totalGroupQty = [...groups.values()].reduce((a, b) => a + b, 0);
        // 【0 不是有效值】生产 543/800 行 final_purchase 存的是 0 而非 NULL，?? 跳不过 0——
        // 视 0 为「未微调」退到 total_purchase（与 updateMatrix 里 wasAuto 的语义一致）
        const fallbackBase = (+om.final_purchase! > 0 ? +om.final_purchase! : +om.total_purchase!) || 0;
        const round = om.round_up === 1
          || (om.round_up == null && INT_UNITS.includes(om.unit ?? ''));
        // B032【DECISION 不改算量，只把口径写清楚】per>0 时按「矩阵组数×单件耗用×损耗」算，
        // 业务人工调过的最终采购量（final_purchase）在这条路上是**不参与**的——同一张单于是出现两种口径
        // （NONE/PER_COLOR 行用 final_purchase）。改算量要老板拍板，这里先让合同上看得出来这行没用微调量。
        const ignoredManualQty = per > 0 && +om.final_purchase! > 0;
        const tag = (s: string) => (ignoredManualQty ? `${s}(未用微调量)` : s); // qty_source 是 varchar(20)，最长 15 字
        return [...groups].map(([key, groupQty]) => {
          let qty = per > 0
            ? groupQty * per * loss
            : (totalGroupQty ? (fallbackBase * groupQty) / totalGroupQty : 0);
          // B050 同类：整数单位先抹掉浮点尾差再进一（300×0.07 = 21.000000000000004，直接 ceil 会多买 1 个）；
          // 与订单侧 calcPurchase 同样取 8 位，否则两边算出的数对不上
          qty = round ? Math.ceil(+qty.toFixed(8)) : +qty.toFixed(2);
          const d = dims.get(key) ?? { color: '', size: '' };
          // 各码尺寸（拉链/织带按码不同尺寸）：size 列写 S(50) 直观带出，工厂按码裁料。
          // BY_BOTH 时按尺码维度取（size_specs 本就是按尺码建的表）
          const sizeKey = mode === 'BY_COLOR' ? '' : (mode === 'BY_SIZE' ? key : d.size);
          const spec = sizeKey ? (om.size_specs?.[sizeKey] || '').trim() : '';
          return {
            ...base,
            color: mode === 'BY_SIZE' ? (om.color || undefined) : (d.color || key),
            size: sizeKey ? (spec ? `${sizeKey}(${spec})` : sizeKey) : undefined,
            qty,
            qty_source: tag(mode === 'BY_COLOR' ? '采购量·分色'
              : (mode === 'BY_SIZE' ? '采购量·分码' : '采购量·分色分码')),
          };
        });
      }
    }
    // 标了拆分却走到这里 = 矩阵没分出组（缺矩阵/维度不全），整单一行兜底。
    // qty_source 必须留痕区分——否则「按整单计的兜底」和「本来就不拆」在合同上长得一模一样，
    // 业务看不出这行其实没拆成（#120 审计：无声降级是比报错更糟的失败方式）
    const degraded = mode === 'BY_COLOR' || mode === 'BY_SIZE' || mode === 'BY_BOTH';
    return [{
      ...base,
      color: om.color || undefined,
      qty: (+om.final_purchase! > 0 ? +om.final_purchase! : +om.total_purchase!) || 0,
      qty_source: degraded ? '采购量含损耗·矩阵未分组' : '采购量含损耗',
    }];
  }

  /**
   * 把合同的供应商回填到订单用料核算（2026-08-10 King：「生成了材料合同，可以在订单中自动带入供应商？」）。
   *
   * 【只填空的，绝不覆盖】订单上的供应商是**业务自己选的、且决定了合同怎么拆单**。
   * 如果一个已填供应商的行被合同反向改掉，等于系统悄悄改了业务的决策依据——
   * 下次重新生成合同会拆成另一个样，且无人知道是谁改的。所以只补 NULL/空串的行。
   */
  private async backfillOrderSupplier(
    m: EntityManager,
    materials: Array<{ order_material_id?: number | null }>,
    factoryId: number | null | undefined,
  ): Promise<void> {
    if (!factoryId) return;
    const ids = [...new Set(materials.map((x) => x.order_material_id).filter((v): v is number => v != null))];
    if (!ids.length) return;
    const factory = await m.findOne(Factory, { where: { id: factoryId } });
    const name = factory?.name?.trim();
    // 占位工厂不是真实供应商（B119 接入时补）：回填「待定供应商」等于把占位符写进业务决策字段
    if (!name || name === PLACEHOLDER_FACTORY_NAME) return;
    await m.createQueryBuilder()
      .update(OrderMaterial)
      .set({ supplier: name })
      .where('id IN (:...ids)', { ids })
      .andWhere('(supplier IS NULL OR supplier = :empty)', { empty: '' })
      .execute();
  }

  /**
   * 本订单下已进过任一未删除合同的材料行 id——与订单页「已订」标记（OrderService.findOne）同一条 SQL 口径。
   * generateFromOrder 的按行幂等（B004，事务内锁后查）、手建合同带出（B034）、按品名认回（B033）三处共用，
   * 口径只此一份，别再各写一条。
   * 【按料行所属订单查，不按合同挂的订单查】（2026-11-03）：跨订单带入的合并合同只挂第一张订单，
   * 原来按 c.order_id 查，其余订单的这些行算「未订」，「为未下单的材料生成」会再下一次（生产 157 行、54 张订单）。
   */
  private async contractedOrderMaterialIds(runner: EntityManager | DataSource, orderId: number): Promise<Set<number>> {
    const rows: Array<{ omid: string | number }> = (await runner.query(
      `SELECT DISTINCT cm.order_material_id AS omid
         FROM contract_material cm
         JOIN contract c ON c.id = cm.contract_id
         JOIN order_material om ON om.id = cm.order_material_id
        WHERE om.order_id = ? AND c.deleted = 0`,
      [orderId],
    )) ?? [];
    return new Set(rows.map((r) => +r.omid));
  }

  private async getMatrixRows(orderId: number | null | undefined): Promise<any[]> {
    if (!orderId) return [];
    const matrix = await this.matrixRepo.findOne({ where: { order_id: orderId } });
    return ((matrix?.matrix_data as any)?.rows ?? []) as any[];
  }

  /** 请求体里自带的溯源 id（只校验这些：服务端从本订单行展开出来的 id 按构造就属于本订单） */
  private clientSuppliedOmIds(materials?: Array<{ order_material_id?: number | null }>): Set<number> {
    return new Set((materials ?? [])
      .map((x) => x.order_material_id)
      .filter((v): v is number => v != null)
      .map(Number));
  }

  /**
   * B036：手建/编辑合同带上来的 `order_material_id` 必须是真实存在、所属订单没删的订单材料行。
   * 不要求属于本合同挂的那张订单（9-22 放开，原因见函数体注释）；跨订单带入的行在它自己的订单上
   * 照样算「已订」（11-03 起 contractedOrderMaterialIds / OrderService.findOne 按料行所属订单查）。
   * 编造或已删除的 id 直接 400 点名，不做静默纠正——静默是比报错更糟的失败方式。
   * 合同没挂订单时（挂卡/销样面料）根本无从校验，一律清空该字段。
   */
  private async assertOwnOrderMaterials(
    m: EntityManager,
    _orderId: number | null,
    rows: Array<{ item_name?: string; order_material_id?: number | null }>,
    clientSupplied: Set<number>,
  ): Promise<void> {
    // 【只校验「这行订单材料真实存在、所属订单没删」，不要求属于本合同的订单】
    // 2026-09-22 真库往返测试发现：生产上 19 张合同、93 行明细挂的是**别的订单**的材料——一张衣架/芯片标合同
    // 同时给好几张订单供货（合同页「选订单款号带入」本来就支持跨订单带入，合同的 order_id 只是主订单）。
    // 9-21 这里按「必须属于本合同订单」拦，这 19 张合同一保存就被拒。现在只挡编造/已删除的 ID。
    if (!clientSupplied.size) return;
    const mine = (r: { order_material_id?: number | null }) =>
      r.order_material_id != null && clientSupplied.has(+r.order_material_id);
    const found: Array<{ id: string | number }> = await m.query(
      `SELECT om.id FROM order_material om JOIN order_main o ON o.id = om.order_id
        WHERE om.id IN (?) AND o.deleted = 0${companySql('o')} FOR UPDATE`,
      [[...clientSupplied]],
    );
    const okIds = new Set(found.map((o) => +o.id));
    const bad = rows.filter((r) => mine(r) && !okIds.has(+r.order_material_id!));
    if (bad.length) {
      const names = [...new Set(bad.map((r) => r.item_name ?? ''))].filter(Boolean).slice(0, 3).join('、');
      throw new BadRequestException(
        `材料明细里有已不存在（或所属订单已删除）的订单用料行${names ? `（${names}）` : ''}，请重新从订单带出明细后再保存`,
      );
    }
  }

  /**
   * B055 同类（订单侧 updateMatrix 已同规则）：按色单行的颜色必须还在数量搭配矩阵里。
   * 矩阵改过（该色删了/改名）后这行的量算出来是 0，此前合同照样把 qty 0 的行带出去、不报——
   * 在两扇带出的门（generateFromOrder / 手建合同自动带出）都拦下，点名材料与颜色让业务回订单改
   */
  private assertPerColorRowsValid(rows: OrderMaterial[], matrixRows: any[]): void {
    const matrixColors = matrixColorsOf(matrixRows);
    // 【矩阵一个颜色都没有就不拦】那是「矩阵还没填」，不是「颜色对不上矩阵」——存量订单里确有这种行
    // （拆分走兜底单行、qty_source 已留痕）。拦下来等于让一批老订单突然生成不了合同，超出本次修复范围
    if (!matrixColors.length) return;
    const errors = perColorRowErrors(
      rows.map((m) => ({ color: m.color ?? '', mode: m.split_mode ?? 'NONE' })),
      matrixColors,
    );
    if (!errors.length) return;
    const detail = errors.slice(0, 3)
      .map((e) => `材料「${rows[e.rowNo - 1]?.item_name ?? ''}」：${e.reason}`)
      .join('；');
    throw new BadRequestException(
      `${detail}${errors.length > 3 ? `（共 ${errors.length} 行）` : ''}。请先回订单核对该行颜色（矩阵改过后颜色要重新选），再生成合同`,
    );
  }

  // 供应商拆单：按订单材料的供应商分组，每个供应商生成一张材料合同（设计稿 合同 A1）
  /**
   * 手工建的材料合同也认回订单行（2026-08-12 #89）。
   *
   * 【问题】订单编辑页那一排绿底「已订」标记，认的是 `contract_material.order_material_id`。
   * 走「生成合同→按供应商拆单」时这个字段是自动带的；但业务**一张张手工建合同**时
   * 前端根本没有这个信息，字段就是 NULL，于是合同明明签了、订单里一行绿的都没有。
   * 生产实证：订单 43 的 7 张材料合同分别建于 15:03~16:45（拆单生成是一个事务、时间几乎相同），
   * 30 行 `order_material_id` 全是 NULL。King 报的「咋还是不行呢」就是这个。
   *
   * 【怎么匹配】只在合同挂了订单时做，按**品名**匹配（颜色/尺码在合同侧可能被拆开，
   * 订单侧是一行，所以不能带进键里）。同名多行的按顺序一一对上，多出来的不猜——
   * 宁可少标一行，也不能标错行：标错了业务会以为某个料已经订了而漏订。
   *
   * 顺带把**最终采购量**补上（King 同一条反馈里的「带入实际订单数量」）：只在原值为空或 0 时写，
   * 不覆盖人工填过的数。
   */
  private async linkOrderMaterials(
    m: EntityManager,
    orderId: number | null,
    rows: Array<{ item_name?: string; qty?: number; order_material_id?: number | null }>,
  ): Promise<void> {
    if (!orderId) return;
    const pending = rows.filter((r) => r.order_material_id == null && r.item_name);
    if (!pending.length) return;

    const oms = await m.find(OrderMaterial, { where: { order_id: orderId }, order: { sort_order: 'ASC' } });
    if (!oms.length) return;
    // B033：已被合同行溯源的订单行不再是候选。否则订单面料两行、第一行已由拆单合同溯源，
    // 手建第二张「面料」合同又对到第一行——第二行永远不绿、再「为未下单的材料生成」会重买。
    // 本合同刚存下的带 order_material_id 的行也算在内（它们已占了那条订单行）
    const taken = await this.contractedOrderMaterialIds(m, orderId);
    const byName = new Map<string, OrderMaterial[]>();
    for (const om of oms) {
      if (taken.has(+om.id)) continue;
      const k = String(om.item_name ?? '').trim();
      if (!k) continue;
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k)!.push(om);
    }

    const qtyByOm = new Map<number, number>();
    for (const r of pending) {
      const list = byName.get(String(r.item_name).trim());
      if (!list?.length) continue;      // 合同里有订单上没有的料（临时加料）——不猜
      const om = list.shift()!;          // 同名多行按出现顺序一一对上
      (r as any).order_material_id = om.id;
      qtyByOm.set(+om.id, +(qtyByOm.get(+om.id) ?? 0) + (+(r.qty ?? 0) || 0));
    }
    const linked = pending.filter((r) => r.order_material_id != null);
    if (!linked.length) return;
    await m.save(ContractMaterial, linked as any);

    // 最终采购量：只补空值，不覆盖人工填过的
    for (const [omId, qty] of qtyByOm) {
      if (!(qty > 0)) continue;
      await m.createQueryBuilder().update(OrderMaterial)
        .set({ final_purchase: +qty.toFixed(4) as any })
        .where('id = :id AND (final_purchase IS NULL OR final_purchase = 0)', { id: omId })
        .execute();
    }
  }

  /**
   * 材料合同的「发货地址」＝**该款加工厂的地址**（#87 Grace，2026-08-12）。
   *
   * 【为什么不是供应商自己的地址】材料合同上甲方（供方）就是那家材料供应商，他是**发货方**。
   * 他问的是「布该送到哪儿」——答案是做这件衣服的**加工厂**，不是他自己。
   * 原来前端那个默认值取的正是 `selectedFactory.address`（＝材料供应商本人），取错了对象；
   * 而且只在「手动切换工厂」时才触发，材料合同基本都是从订单一键生成的，压根不会触发——
   * 生产实证：24 张材料合同里 22 张这一栏是空的，打印出来是个「—」，供应商只能回来问。
   *
   * 【找法】同一订单下的加工合同 → 它的工厂 → 工厂档案地址。
   * 找不到（还没建加工合同、或工厂没填地址）就**留空**，不拿别的地址凑数——
   * 填错地址比留空危险得多，留空至少业务能看出来要补。
   */
  private async resolveShipToAddress(
    m: EntityManager,
    orderId: number | null,
    styleNos: string | null,
  ): Promise<string | null> {
    // 【按款号找，别按订单找】(2026-08-13 #94 Grace 用截图纠正)
    // 上一版用 order_id 关联，生产上一张都命中不了：**一张加工合同常常合并多个款**
    // （HT-20260811-002 一张覆盖 CHA271M502/503/500），它只挂在其中一个订单上；
    // 而材料合同是按「订单 + 供应商」拆的，挂的是另一个订单。
    // 同一个款号 CHA271M502 就这样挂在订单 33 和 34 两边，按订单永远对不上。
    // 款号才是这两类合同真正的共同点。
    const keys = String(styleNos ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!keys.length && orderId) {
      const order = await m.findOne(OrderMain, { where: { ...companyWhere(), id: orderId, deleted: 0 } });
      if (order?.style_no) keys.push(String(order.style_no).trim());
    }
    if (!keys.length) return null;

    const rows: Array<{ style_nos: string | null; address: string | null }> = await m.query(
      `SELECT DISTINCT c.style_nos style_nos, f.address address
         FROM contract c
         JOIN factory f ON f.id = c.factory_id AND f.deleted = 0
        WHERE c.type = ? AND c.deleted = 0${companySql('c')}
          AND f.address IS NOT NULL AND f.address <> ''
          AND (${keys.map(() => 'FIND_IN_SET(?, c.style_nos)').join(' OR ')})`,
      [ContractType.PROCESS, ...keys],
    ).catch((e: any) => {
      // B120：查库出错仍不阻断建合同（发货地址只是锦上添花，UT-ADDR-07），但不能再无声吞掉——
      // 此前 DB 报错与「加工厂没填地址」长得一样，业务以为是自己没填
      this.logger.warn(`发货地址回查失败（合同照常创建、地址留空）款号=${keys.join(',')}: ${e?.message ?? e}`);
      return [];
    });

    const addrs = [...new Set(rows.map((r) => (r.address ?? '').trim()).filter(Boolean))];
    // 命中多个不同加工厂时**不猜**：这批料真要分送两家，系统表达不了，
    // 留空让业务自己写清楚，比替他选一家安全。
    // 【每个款号都要有着落】（2026-11-04 老板拍板修）：多款号合一张材料合同时，原来只要命中一个地址就用——
    // 款 A 定了甲厂、款 B 还没定或在乙厂，整张合同（含款 B 的料）都发往甲厂。现在每个款号都得查到地址、且是同一个才填
    const covered = keys.every((k) => rows.some((r) => (r.address ?? '').trim()
      && String(r.style_nos ?? '').split(',').includes(k)));
    return addrs.length === 1 && covered ? addrs[0] : null;
  }

  /**
   * 分批下合同（2026-09-07 daisy #128「面料批了辅料没批，只想先下面料」；老板 9-09 拍板按默认做）。
   * - `materialIds` 传了就只为这些行生成（订单页勾选生成）；不传 = 为**尚未下过合同**的材料行生成；
   * - 幂等守卫从「订单已有合同就整批拒绝」改为**按行**：已进过任一未删除合同的行（认
   *   `contract_material.order_material_id`，与订单页绿色「已订」标记同一口径）跳过并在 `skipped` 报回，
   *   全部都下过才报错——连点两次生成仍然幂等（第二次全被跳过 → 报错，不会重复建单）；
   * - 同一供应商分两批会得到两张合同，这正是分批的含义。
   * - 只认本订单的行：别的订单的 id 混进来一律无视（越权/误传都不该有副作用）。
   */
  async generateFromOrder(orderId: number, createdBy: number, materialIds?: number[]) {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id: orderId, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${orderId} 不存在`);
    const allRows = await this.orderMaterialRepo.find({ where: { order_id: orderId }, order: { sort_order: 'ASC' } });
    if (!allRows.length) throw new BadRequestException('订单无用料核算记录，无法生成合同');

    const wanted = materialIds?.length ? new Set(materialIds.map(Number)) : null;
    const chosen = wanted ? allRows.filter((m) => wanted.has(+m.id)) : allRows;
    if (wanted && !chosen.length) throw new BadRequestException('所选材料行不属于该订单');

    // 【#120 防线·后端闸】同名材料多行且标了拆分：每行都会把矩阵拆一遍，行数×组数翻倍
    // （订单 73 因此多签 20.2 万）。前端保存时已有同一规则的提示，但**出事的动作是生成合同**：
    // 存量脏数据、复制出来的订单、API 直写都不经过前端保存——必须在这里再拦一次。
    // 规则与前端共用 @i9/types.findSplitDupConflicts：按部位分摊（部位互异非空+颜色全空，
    // 如订单 42 的面料三段式净耗）是正当用法，放行；誊行式（颜色互异或部位相同）才拦。
    // 【必须查 allRows，不是过滤后的 materials】（2026-09-20 审查发现的回归：#128 分批下合同后这里错用了
    // 过滤集）：翻倍是"同名多行各自把矩阵拆一遍"，两行分两批下、每批看起来都只有一行，闸就空了——
    // 订单 73 版型勾第一行生成、再勾第二行生成，结果与一次性生成完全一样，都是多签一倍。
    const dupConflicts = findSplitDupConflicts(allRows.map((m) => ({
      name: m.item_name ?? '', part: m.part ?? '', color: m.color ?? '', mode: m.split_mode ?? 'NONE',
    })));
    if (dupConflicts.length) {
      const g = dupConflicts[0];
      throw new BadRequestException(
        `材料「${g.name}」有 ${g.rowNos.length} 行且标了拆分（第 ${g.rowNos.join('、')} 行）：${g.reason}。`
        + '生成合同会按行数翻倍，请先在订单里删掉多余行或改为「不拆」',
      );
    }

    // 分色/分码按订单尺码矩阵拆行（设计稿 合同 A4）
    const matrixRows = await this.getMatrixRows(orderId);
    // B121：行交期与合同头（create 里的 delivery_deadline）读同一个系统参数，不再写死 45 天——
    // 否则把 contract.delivery_offset_material 配成 30，合同头 −30 天、明细行 −45 天
    const lineOffsetDays = await this.config.getNumber(
      'contract.delivery_offset_material', DELIVERY_OFFSET_DAYS[ContractType.MATERIAL],
    );
    const lineDelivery = minusDays(order.delivery_date as any, lineOffsetDays);

    // 整体事务（L1）：任一供应商建单失败则整批回滚，不留半成品合同
    return this.dataSource.transaction(async (manager) => {
      // 【B004 并发闸】按行幂等检查必须在事务内、且先锁订单行：此前查在事务外无锁，
      // 同一订单两次「生成合同」并发到达（双击/两人同时点）→ 两边都算出 contracted=∅ →
      // 同一批材料行生成两套合同、金额翻倍。锁住订单行后，第二个请求要等第一个提交才能查，
      // 查到的就是已带 order_material_id 的新合同行 → 全部跳过 → 报错，不重复建单（范式同 payment.markPaid）
      const lockedOrder = await manager.findOne(OrderMain, {
        where: { ...companyWhere(), id: orderId, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedOrder) throw new NotFoundException(`订单 #${orderId} 不存在`);
      // 行级「已下过合同」：与 OrderService.findOne 打「已订」标记用同一条 SQL 口径（事务内用 manager 查）
      const contracted = await this.contractedOrderMaterialIds(manager, orderId);
      const skipped = chosen
        .filter((m) => contracted.has(+m.id))
        .map((m) => ({ id: +m.id, item_name: m.item_name ?? '', reason: '已生成过合同' }));
      const materials = chosen.filter((m) => !contracted.has(+m.id));
      if (!materials.length) {
        throw new BadRequestException(wanted
          ? '勾选的材料都已生成过合同（订单页绿色「已订」的行），请勾选还没下单的行'
          : '该订单的材料都已生成过合同，没有可下单的行（如需重建请先删除原有草稿合同）');
      }
      // 只查真要生成的行：已下过合同而被跳过的行，颜色旧了也不该拦住别的行（B055 同类）
      this.assertPerColorRowsValid(materials, matrixRows);

      // 按供应商名分组
      const groups = new Map<string, OrderMaterial[]>();
      for (const m of materials) {
        const key = (m.supplier || '').trim() || '未指定供应商';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(m);
      }

      const created: Contract[] = [];
      const unmatched: string[] = [];
      // 待定供应商占位(P3#41/CON C2):未匹配供应商也生成合同,挂「待定供应商」占位工厂,后续改绑
      let placeholder: Factory | null = null;
      const getPlaceholder = async (): Promise<Factory> => {
        if (placeholder) return placeholder;
        placeholder = await manager.findOne(Factory, { where: { name: '待定供应商', deleted: 0 } });
        if (!placeholder) {
          // 占位工厂惯用 S000（排在工厂下拉最前面），但 uk_factory_no 对软删行同样生效，而生产库里
          // S000 早被一家真实厂商占着——占位工厂从没建成功过，凡有供应商没匹配到工厂库就整批 500
          //（2026-09-07 Dean 一小时内连撞 8 次，error_log 里 8-31 起就在撞）。被占就走正常发号；
          // 占位身份只认名字「待定供应商」，不认编号。
          const taken = await manager.findOne(Factory, { where: { factory_no: 'S000' } });
          const factory_no = taken ? await this.numbering.nextGlobal(NUM_PREFIX.FACTORY) : 'S000';
          placeholder = await manager.save(Factory, manager.create(Factory, {
            factory_no, name: '待定供应商', type: 'OTHER', status: 1, deleted: 0,
            contact_name: '-', contact_phone: '-',
          } as any) as any) as Factory;
        }
        return placeholder;
      };
      for (const [supplier, mats] of groups) {
        // 供应商名匹配工厂库（供应商须落工厂库，设计稿 订单 B9）
        let factory = supplier === '未指定供应商'
          ? null
          : await manager.findOne(Factory, { where: { name: supplier, deleted: 0 } });
        if (!factory) {
          unmatched.push(supplier);
          factory = await getPlaceholder();
        }
        const isPlaceholder = factory.name === '待定供应商';
        const contract = await this.create(
          {
            type: ContractType.MATERIAL,
            factory_id: factory.id,
            order_id: orderId,
            // 【别改回 order.currency】材料合同是**对国内供应商的采购合同**，一律人民币
            // （2026-08-05 用户明确口径）。而 order.currency 是**对外销售**的外销币种、默认 USD——
            // 继承过来就会生成「币种 USD、金额却是人民币数字」的合同：金额取自订单用料核算的
            // unit_price（人民币采购单价，见 order_material.unit_price 的 COMMENT），不做任何换算。
            // 这批单据会一路流到对账/付款/结算，且合同是要盖章的法律文件。
            // 实测隐患就在一步之外：生产现有 3 张 USD 订单，对其中任一张点「生成材料合同」即触发。
            currency: 'CNY',
            remark: isPlaceholder ? `供应商待定（用料填写:${supplier}）——确定后在草稿改绑真实供应商` : undefined,
            materials: mats.flatMap((m) =>
              this.expandMaterialLines(m, matrixRows, order.style_no ?? null, lineDelivery)) as any,
          } as CreateContractDto,
          createdBy,
          manager,
          { trustedOrderMaterialIds: true }, // 明细是本订单行展开出来的（B036）
        );
        created.push(contract);
      }
      return { orderId, created: created.length, contracts: created, unmatched, skipped };
    });
  }

  async create(
    dto: CreateContractDto,
    createdBy: number,
    manager?: EntityManager,
    // B036：generateFromOrder 把自己从本订单行展开出来的明细当 dto 传进来，那些 order_material_id
    // 按构造就属于本订单，不必也不该再当「请求体自带的 id」去校验
    opts: { trustedOrderMaterialIds?: boolean } = {},
  ): Promise<Contract> {
    // 补料合同号在事务内生成（见下方 run），这里只做前置校验；
    // 非补料合同走 Redis 发号服务，撞号概率为零，维持事务外取号（事务失败跳号与现状一致）
    let contract_no: string | null = null;
    if (dto.type !== ContractType.SUPPLEMENT) {
      contract_no = await this.numbering.next(NUM_PREFIX.CONTRACT);
    }

    // #127（9-07 业务）：默认 0/0/100——材料合同基本都是货到/账期付，30/40/30 每张都得改。
    // 与前端 ContractEditView 的表单默认保持一致；generateFromOrder 不传比例也走这里
    const deposit_ratio = dto.deposit_ratio ?? 0;
    const mid_ratio = dto.mid_ratio ?? 0;
    const final_ratio = dto.final_ratio ?? 100;
    // 付款条款验证（系统开发手册·核心业务规则）：定金% + 中期% + 尾款% 必须 = 100%
    if (Math.abs(deposit_ratio + mid_ratio + final_ratio - 100) > 0.01) {
      throw new BadRequestException(
        `定金比例 + 中期比例 + 尾款比例必须等于 100%（当前为 ${deposit_ratio + mid_ratio + final_ratio}%）`,
      );
    }

    // 无订单材料合同（2026-08-11 King #75：公司挂卡/销样面料本来就没有订单）。
    // 【只放开材料合同】加工合同的数量取自订单大货数、补料合同挂在母合同+订单上，
    // 这两类没有订单就无从建起，放开等于放进一批半残单据。
    if (!dto.order_id && dto.type !== ContractType.MATERIAL) {
      throw new BadRequestException('加工合同与补料合同必须关联订单；只有材料合同可以不关联（如挂卡、销样面料）');
    }

    // 关联订单（编辑页默认值来源：款号/交期偏移；订单不存在不阻断——历史数据兼容）
    const order = dto.order_id
      ? await this.orderRepo.findOne({ where: { ...companyWhere(), id: dto.order_id, deleted: 0 } })
      : null;
    if (currentCompanyId() && dto.order_id && !order) throw new BadRequestException('请选择当前公司的订单');
    if (currentCompanyId() && dto.company_id != null && +dto.company_id !== currentCompanyId()) {
      throw new BadRequestException('合同签约公司与当前主体不一致，请切换公司后办理');
    }
    // 交货期限默认（设计稿 合同 A7）：加工=订单交期−10天 / 材料·补料=−45天。
    // 偏移天数可在系统参数配置（sys_config: contract.delivery_offset_material / _process），逐单仍可改
    const offsetKey = dto.type === ContractType.PROCESS
      ? 'contract.delivery_offset_process' : 'contract.delivery_offset_material';
    const offsetDays = await this.config.getNumber(offsetKey, DELIVERY_OFFSET_DAYS[dto.type]);
    const deliveryDeadline = dto.delivery_deadline
      ?? minusDays(order?.delivery_date as any, offsetDays);

    // 快照机制（系统开发手册）：报价→合同时锁定费用明细/单价。材料合同若未手工提供
    // materials，自动从该订单已核算的用料清单（quote_item→order_material 链路，
    // total_purchase/unit_price 已按报价损耗率算好）带出，避免业务员凭空重新誊抄。
    let materialInputs: Array<Record<string, any>> = dto.materials ?? [];
    // 材料合同：从订单用料核算带出，数量=采购量(含损耗)（设计稿 合同 A5/C3）；
    // 分色/分码材料按订单尺码矩阵拆行（设计稿 合同 A4）
    // 【dto.order_id 必须先判空】TypeORM 里 where: { order_id: undefined } 等于**不加这个条件**，
    // 会把全库订单材料一股脑捞回来拼进合同——无订单合同正好会走到这里，不判就是一颗雷
    if (materialInputs.length === 0 && dto.type === ContractType.MATERIAL && dto.order_id) {
      const orderMaterials = await this.orderMaterialRepo.find({
        where: { order_id: dto.order_id },
        order: { sort_order: 'ASC' },
      });
      // 【#120 防线】同 generateFromOrder：手建材料合同选了订单自动带出，也是一扇钱的门，
      // 同名多行+拆分在这里一样会按行数翻倍，用同一把闸
      const dup = findSplitDupConflicts(orderMaterials.map((m) => ({
        name: m.item_name ?? '', part: m.part ?? '', color: m.color ?? '', mode: m.split_mode ?? 'NONE',
      })));
      if (dup.length) {
        const g = dup[0];
        throw new BadRequestException(
          `订单材料「${g.name}」第 ${g.rowNos.join('、')} 行重复且标了拆分：${g.reason}。请先在订单里删掉多余行或改为「不拆」`,
        );
      }
      // B034：与 generateFromOrder 同口径——已进过未删除合同的行不再带出（订单页绿色「已订」的行）。
      // 此前手建路径不跳：已分批下过面料，再手建一张挂该订单、不填明细 → 面料再次进合同
      const contracted = await this.contractedOrderMaterialIds(this.dataSource, dto.order_id);
      const pendingRows = orderMaterials.filter((om) => !contracted.has(+om.id));
      // 只在「订单有材料、且全都进过合同」时拦（2026-09-22 复查）：订单本来就没有材料行时批次前可以照建一张空明细合同、
      // 事后再填，B034 把这种也拦了，提示还说成「都已生成过合同」
      if (orderMaterials.length && !pendingRows.length) {
        throw new BadRequestException('该订单的材料都已生成过合同，没有可带出的行（如需重建请先删除原有草稿合同，或手工填写明细）');
      }
      const matrixRows = await this.getMatrixRows(dto.order_id);
      this.assertPerColorRowsValid(pendingRows, matrixRows); // B055 同类：手建带出这扇门同样拦
      materialInputs = pendingRows.flatMap((om) =>
        this.expandMaterialLines(om, matrixRows, order?.style_no ?? null, deliveryDeadline));
    }
    // 加工合同：数量取订单大货数（设计稿 合同 A4）；单价由业务填写
    if (materialInputs.length === 0 && dto.type === ContractType.PROCESS) {
      if (order && +order.qty_total) {
        materialInputs = [{
          item_name: order.style_name || '加工费',
          style_no: order.style_no || undefined,
          delivery_date: deliveryDeadline || undefined,
          unit: '件',
          unit_price: 0,
          qty: +order.qty_total,
          qty_source: '大货数',
          sort_order: 0,
        }];
      }
    }
    if (materialInputs.length === 0) {
      // 无订单合同走到这里时，"该订单无可带出的用料核算记录"是句听不懂的话——本来就没订单
      throw new BadRequestException(dto.order_id
        ? '材料明细不能为空（该订单无可带出的用料核算记录，请手动填写 materials）'
        : '材料明细不能为空（未关联订单的合同没有可带出的用料，请手工添加明细行）');
    }

    const run = async (m: EntityManager): Promise<Contract> => {
      // 与订单草稿删除共用行锁。旧单号早于系统建档时仍可按原有规则保存。
      if (dto.order_id && !manager) {
        const sourceOrder = await m.findOne(OrderMain, { where: { ...companyWhere(), id: dto.order_id }, lock: { mode: 'pessimistic_write' } });
        if ((currentCompanyId() && !sourceOrder) || sourceOrder?.deleted) throw new BadRequestException('来源订单已删除，请重新选择订单');
      }
      // 补料合同用「补料-原合同号-序号」独立标识，不占 HT 主序号（设计稿 合同 D1/Q23）。
      // count+1 必须移入事务内（2026-07-19 排查 L11）：配合 contract_no 唯一索引兜底 +
      // 下方冲突重试，并发建补料不再撞号裸 500
      let no = contract_no;
      if (dto.type === ContractType.SUPPLEMENT) {
        if (!dto.parent_id) throw new BadRequestException('补料合同必须指定原合同（parent_id）');
        const parent = await m.findOne(Contract, { where: { ...companyWhere(), id: dto.parent_id, deleted: 0 } });
        if (!parent) throw new NotFoundException(`原合同 #${dto.parent_id} 不存在`);
        const seq = await m.count(Contract, { where: { parent_id: dto.parent_id, type: ContractType.SUPPLEMENT } });
        no = `补料-${parent.contract_no}-${String(seq + 1).padStart(2, '0')}`;
      }

      // B035：合同总额 = Σ「已按 4 位舍入的行金额」，与下面每行落库的 amount、以及 update 里的重算口径完全一致。
      // 此前是「Σ未舍入再舍」：3 行 1.2345×1.5 就能让总额≠明细之和，原样保存一次漂移 >0.0001 → 已过的审批被清掉
      const totalAmount = materialInputs.reduce((sum, m2) => sum + +(m2.unit_price * m2.qty).toFixed(4), 0);

      const contract = await m.save(Contract, m.create(Contract, {
        contract_no: no!,
        type: dto.type,
        parent_id: dto.parent_id,
        factory_id: dto.factory_id,
        order_id: dto.order_id ?? null,
        total_amount: +totalAmount.toFixed(4),
        currency: dto.currency ?? 'CNY',
        deposit_ratio,
        mid_ratio,
        final_ratio,
        last_ship_date: dto.last_ship_date as any,
        ship_to_address: dto.ship_to_address,
        account_period_days: dto.account_period_days ?? DEFAULT_ACCOUNT_PERIOD_DAYS[dto.type],
        remark: dto.remark,
        // 编辑页扩展字段（设计稿 04 v1.3）
        sign_place: dto.sign_place,
        sign_date: (dto.sign_date ?? todayLocal()) as any, // B061：本地日历日，不是 UTC
        company_id: currentCompanyId() ?? dto.company_id,
        company_rep: dto.company_rep,
        guarantor: dto.guarantor,
        guarantor_id_photo: dto.guarantor_id_photo,
        delivery_deadline: deliveryDeadline as any,
        style_nos: dto.style_nos ?? order?.style_no ?? null,
        price_includes: dto.price_includes
          ?? (dto.type === ContractType.PROCESS ? DEFAULT_PRICE_INCLUDES : null),
        vat_rate: dto.vat_rate ?? (dto.type === ContractType.PROCESS ? 13 : null),
        price_other: dto.price_other,
        terms_json: dto.terms_json ?? null,
        created_by: createdBy,
        portal_status: ContractPortalStatus.DRAFT,
        status: ContractStatus.ACTIVE,
      }));

      const materials = materialInputs.map((mi, idx) => m.create(ContractMaterial, {
        contract_id: contract.id,
        sort_order: mi.sort_order ?? idx,
        item_name: mi.item_name,
        spec: mi.spec,
        color: mi.color ?? null,
        size: mi.size ?? null,
        style_no: mi.style_no ?? null,
        delivery_date: (mi.delivery_date ?? null) as any,
        photo_url: mi.photo_url ?? null,
        unit: mi.unit,
        unit_price: mi.unit_price,
        qty: mi.qty,
        amount: +(mi.unit_price * mi.qty).toFixed(4),
        qty_source: mi.qty_source ?? null,
        remark: mi.remark,
        order_material_id: mi.order_material_id ?? null,
        // 拉链三件套（8-08 加列时漏了这里和下面 update 的映射：DTO 收、订单生成也组装了，却一直没落库，
        // 生产 1150 行合同明细三列全空；合同打印、门户 Excel 这三列因此一直是空的。2026-11-03 补上）
        puller: mi.puller || null,
        zipper_teeth: mi.zipper_teeth || null,
        code_band: mi.code_band || null,
      }));
      // B036：落库前校验请求体自带的溯源 id 确实存在、所属订单没删（可以是别的订单的行，见函数注释）
      await this.assertOwnOrderMaterials(
        m, dto.order_id ?? null, materials,
        opts.trustedOrderMaterialIds ? new Set<number>() : this.clientSuppliedOmIds(dto.materials),
      );
      await m.save(ContractMaterial, materials);
      await this.linkOrderMaterials(m, dto.order_id ?? null, materials);
      // B119：文档承诺的「合同供应商回填订单」此前从未被调用（只有测试在调）。材料合同才是材料供应商；
      // 加工合同的工厂是加工厂，不能回填到用料的供应商列。只补空的，占位工厂不填（见 backfillOrderSupplier）
      if (dto.type === ContractType.MATERIAL) {
        await this.backfillOrderSupplier(m, materials, dto.factory_id);
      }
      // 发货地址（#87）：材料合同没指定时自动带该款加工厂地址；已填的不覆盖
      if (dto.type === ContractType.MATERIAL && !dto.ship_to_address) {
        const addr = await this.resolveShipToAddress(m, dto.order_id ?? null, contract.style_nos ?? null);
        if (addr) await m.update(Contract, { id: contract.id }, { ship_to_address: addr });
      }
      // 反过来：**加工合同往往比材料合同后建**（先订料、后定加工厂），
      // 那时材料合同的发货地址还没处可取。所以建加工合同时回头把**同款号**下
      // 仍然空着的材料合同补上——同样按款号，不按订单（见 resolveShipToAddress 的说明）。
      if (dto.type === ContractType.PROCESS && dto.factory_id) {
        const f = await m.findOne(Factory, { where: { id: dto.factory_id, deleted: 0 } });
        const addr = f?.address?.trim();
        const keys = String(contract.style_nos ?? '').split(',').map((x) => x.trim()).filter(Boolean);
        if (addr && keys.length) {
          // B037：只补**草稿**材料合同。已推送/已盖章的是供应商看过、签过的文件，地址为空也不能事后改写（无留痕）
          // 11-04：多款号的材料合同不再一律填这家——逐张按它全部款号重查（resolveShipToAddress，本加工合同已在事务里存下），
          // 每个款号都落在同一个地址才填；否则留空，等业务手填
          try {
            const cands: Array<{ id: string | number; style_nos: string | null }> = await m.query(
              `SELECT id, style_nos FROM contract
                WHERE type = ? AND deleted = 0${companySql()} AND portal_status = ?
                  AND (ship_to_address IS NULL OR ship_to_address = '')
                  AND (${keys.map(() => 'FIND_IN_SET(?, style_nos)').join(' OR ')})`,
              [ContractType.MATERIAL, ContractPortalStatus.DRAFT, ...keys],
            );
            for (const c of cands) {
              const a = await this.resolveShipToAddress(m, null, c.style_nos);
              if (a) await m.update(Contract, { id: c.id }, { ship_to_address: a });
            }
          } catch (e: any) {
            // B120：回填失败不阻断建加工合同，但要留日志，不能再无声吞掉
            this.logger.warn(`材料合同发货地址回填失败（加工合同照常创建）款号=${keys.join(',')}: ${e?.message ?? e}`);
          }
        }
      }

      // 最近交易日期回写（基础资料稿 §1.2：列表按最近交易超期标红——此前该字段无任何写入方，规则恒不触发）
      await m.update(Factory, { id: dto.factory_id }, { last_trade_date: todayLocal() as any }); // B061

      // 生成合同后订单自动置「已生成合同」（设计稿 合同 A9）：仅从「已下单」推进，补料合同不改订单态
      if (dto.order_id && dto.type !== ContractType.SUPPLEMENT) {
        const linkedOrder = await m.findOne(OrderMain, { where: { ...companyWhere(), id: dto.order_id, deleted: 0 } });
        if (linkedOrder && linkedOrder.status === OrderStatus.CONFIRMED) {
          linkedOrder.status = OrderStatus.CONTRACTED;
          await m.save(OrderMain, linkedOrder);
        }
      }

      return contract;
    };

    // 外层事务（generateFromOrder 整批生成）内直接复用其 manager：失败由外层整批回滚
    if (manager) return run(manager);

    // 补料合同并发撞 contract_no 唯一索引（L11）：整事务回滚后按最新 count 重试；
    // 重试仍冲突则转明确业务异常，任何路径都不再裸 500
    const maxAttempts = dto.type === ContractType.SUPPLEMENT ? 3 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.dataSource.transaction(run);
      } catch (e: any) {
        if (isDuplicateContractNo(e) && attempt < maxAttempts) continue;
        if (isDuplicateContractNo(e)) {
          throw new BadRequestException('补料合同号生成冲突（存在并发建补料），请重试');
        }
        throw e;
      }
    }
    throw new BadRequestException('补料合同号生成冲突（存在并发建补料），请重试');
  }

  // 加工价历史同款提示(P3#41/CON C3半):同款号+同品名最近一次合同单价
  async priceHint(styleNo: string, itemName?: string) {
    // style_no 必填（2026-07-19 排查 M3）：空串会 LIKE '%%' 捞出任意合同最近 5 条成本价
    const s = (styleNo ?? '').trim();
    if (!s) throw new BadRequestException('style_no 为必填参数');
    const qb = this.materialRepo.createQueryBuilder('m')
      .innerJoin(Contract, 'c', 'c.id = m.contract_id AND c.deleted = 0' + companySql('c'))
      .select(['m.item_name AS item_name', 'm.unit_price AS unit_price', 'c.contract_no AS contract_no', 'c.type AS type'])
      .where('(m.style_no = :styleNo OR c.style_nos LIKE :like)', { styleNo: s, like: `%${s}%` })
      .orderBy('m.id', 'DESC')
      .limit(5);
    if (itemName) qb.andWhere('m.item_name = :itemName', { itemName });
    return qb.getRawMany();
  }

  // 按款号列出合同(对账/付款「搜款号→选合同」:选中后前端据此带出工厂/合同ID,免手填数字ID)。
  // 匹配口径同 priceHint:合同 style_nos 命中 或 任一材料行 style_no 命中(补料/加工皆可)。
  async contractsByStyle(styleNo: string) {
    const s = (styleNo ?? '').trim();
    if (!s) return [];
    return this.repo.createQueryBuilder('c')
      .leftJoin(Factory, 'f', 'f.id = c.factory_id')
      .leftJoin(ContractMaterial, 'm', 'm.contract_id = c.id')
      .select([
        'c.id AS id', 'c.contract_no AS contract_no', 'c.type AS type',
        'c.factory_id AS factory_id', 'f.name AS factory_name',
        'c.total_amount AS total_amount', 'c.style_nos AS style_nos',
      ])
      .distinct(true)
      .where('c.deleted = 0' + companySql('c'))
      .andWhere('(c.style_nos LIKE :like OR m.style_no = :s)', { like: `%${s}%`, s })
      .orderBy('c.id', 'DESC')
      .limit(50)
      .getRawMany();
  }

  /**
   * 一次搜多个号找合同（2026-10 #135 daisy「申请预付款需要同时能搜不同订单号」）。
   * 关键字用空格/逗号/顿号分开，任一命中即可：合同号、款号（合同或材料行）、订单号、客户 PO 号。
   * 给了工厂就只看这家的（预付款挂合同须同一家）；作废的合同不列。
   */
  async searchContractsMulti(q: string, factoryId?: number) {
    const kws = [...new Set(String(q ?? '').split(/[\s,，、;；]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 30);
    if (!kws.length) return [];
    const qb = this.repo.createQueryBuilder('c')
      .leftJoin(Factory, 'f', 'f.id = c.factory_id')
      .leftJoin(ContractMaterial, 'm', 'm.contract_id = c.id')
      .leftJoin(OrderMain, 'o', 'o.id = c.order_id' + companySql('o'))
      .select([
        'c.id AS id', 'c.contract_no AS contract_no', 'c.type AS type', 'c.status AS status',
        'c.factory_id AS factory_id', 'f.name AS factory_name',
        'c.total_amount AS total_amount', 'c.style_nos AS style_nos',
        'o.order_no AS order_no', 'o.customer_po AS customer_po',
      ])
      .distinct(true)
      .where('c.deleted = 0' + companySql('c'))
      .andWhere("c.status <> 'CANCELLED'");
    if (factoryId) qb.andWhere('c.factory_id = :fid', { fid: factoryId });
    const ors: string[] = [];
    const params: Record<string, string> = {};
    kws.forEach((k, i) => {
      params[`k${i}`] = k;
      params[`l${i}`] = `%${k}%`;
      ors.push(`c.contract_no = :k${i}`, `c.style_nos LIKE :l${i}`, `m.style_no = :k${i}`, `o.order_no = :k${i}`, `o.customer_po LIKE :l${i}`);
    });
    qb.andWhere(`(${ors.join(' OR ')})`, params);
    return qb.orderBy('c.id', 'DESC').limit(200).getRawMany();
  }

  async findAll(query: QueryContractDto) {
    const { page = 1, size = 20, keyword, type, portal_status, factory_id, order_id } = query;
    const base: FindOptionsWhere<Contract> = {
      ...companyWhere(),
      deleted: 0,
      ...(type !== undefined && { type }),
      ...(portal_status !== undefined && { portal_status }),
      ...(factory_id !== undefined && { factory_id }),
      ...(order_id !== undefined && { order_id }),
    };
    // 关键词搜索：合同号 / 关联款号 / 供应商名（用户反馈 2026-08-07 King：「合同号记不住」）。
    // 供应商名不在 contract 表上（只有 factory_id），先按名字查一遍工厂拿 id 再并进 OR——
    // 这样不必把整个 findAndCount 改写成 QueryBuilder，分页/排序的既有行为一个字不动。
    let where: FindOptionsWhere<Contract> | FindOptionsWhere<Contract>[] = base;
    if (keyword) {
      const kw = String(keyword).trim();
      const branches: FindOptionsWhere<Contract>[] = [
        { ...base, contract_no: Like(`%${kw}%`) },
        { ...base, style_nos: Like(`%${kw}%`) },
      ];
      // 空关键词已被外层 if 挡掉；这里再挡一次纯空白，否则 LIKE '%%' 会把全表工厂捞进来
      if (kw) {
        const factories = await this.dataSource.getRepository(Factory).find({
          where: { name: Like(`%${kw}%`), deleted: 0 },
          select: ['id'],
          take: 200, // 关键词太泛时别把 IN 列表撑爆
        });
        if (factories.length) branches.push({ ...base, factory_id: In(factories.map((f) => f.id)) });
      }
      where = branches;
    }

    const [items, total] = await this.repo.findAndCount({
      where,
      skip: (page - 1) * size,
      take: size,
      order: { id: 'DESC' },
    });
    const names = await userNames(this.dataSource, items.map(row => row.created_by));
    return { items: items.map(row => ({ ...row, created_by_name: names.get(Number(row.created_by)) ?? null })), total, page, size };
  }

  async findOne(id: number) {
    const contract = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);
    const materials = await this.materialRepo.find({
      where: { contract_id: id },
      order: { sort_order: 'ASC' },
    });
    const shipments = await this.shipmentRepo.find({ where: { contract_id: id }, order: { id: 'ASC' } });
    // 批次物料行(P3#30)
    if (shipments.length) {
      const lines = await this.dataSource.getRepository(ContractShipmentItem)
        .find({ where: { shipment_id: In(shipments.map((b) => b.id)) } });
      const byShip = new Map<number, ContractShipmentItem[]>();
      lines.forEach((it) => {
        const k = +it.shipment_id;
        if (!byShip.has(k)) byShip.set(k, []);
        byShip.get(k)!.push(it);
      });
      (shipments as any[]).forEach((b) => { (b as any).items = byShip.get(+b.id) ?? []; });
    }
    // 合同量 vs 累计实发 vs 差额（对账付款串流程 C12）
    const contractQty = +materials.reduce((s, m) => s + +m.qty, 0).toFixed(4);
    const shippedQty = +(+(contract.shipped_qty ?? 0)).toFixed(4);
    const qtyStats = { contractQty, shippedQty, diffQty: +(contractQty - shippedQty).toFixed(4) };
    // 变更标记(P2#20):源订单在合同生成后被内容级修改 → 提示核对材料明细
    let source_order_changed = false;
    // 上游单据号（关联单据 chip 显示单据号而非裸 ID）：源订单号；关联单据已删→降级 null，不影响详情
    let order_no: string | null = null;
    if (contract.order_id) {
      const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id: contract.order_id, deleted: 0 } }); // B122：已删订单不带出
      order_no = order?.order_no ?? null;
      if (order?.content_updated_at) {
        source_order_changed = new Date(order.content_updated_at) > new Date(contract.created_at);
      }
    }
    // 补料合同 → 母合同号
    let parent_contract_no: string | null = null;
    if (contract.parent_id) {
      const parent = await this.repo.findOne({ where: { ...companyWhere(), id: +contract.parent_id, deleted: 0 } }); // B122
      parent_contract_no = parent?.contract_no ?? null;
    }
    const names = await userNames(this.dataSource, [contract.created_by]);
    return { ...contract, created_by_name: names.get(Number(contract.created_by)) ?? null, materials, shipments, qtyStats, source_order_changed, order_no, parent_contract_no };
  }

  // 合同编辑（设计稿 04 v1.3 编辑页 + E5 锁定规则）：
  // 草稿可全改；推送/盖章后锁定关键字段，仅备注可改（要改需先撤销推送回草稿）
  async update(id: number, dto: UpdateContractDto): Promise<Contract> {
    const contract = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);

    if (currentCompanyId() && dto.company_id !== undefined && Number(dto.company_id) !== currentCompanyId()) {
      throw new BadRequestException('合同所属公司不能通过修改合同变更');
    }
    if (contract.portal_status !== ContractPortalStatus.DRAFT) {
      const locked = Object.keys(dto).filter(
        (k) => (dto as any)[k] !== undefined && k !== 'remark',
      );
      if (locked.length) {
        throw new BadRequestException(
          `合同已推送/盖章，仅可修改备注（修改其他字段请先撤销推送回草稿）；被锁定字段：${locked.join('、')}`,
        );
      }
      if (dto.remark !== undefined) contract.remark = dto.remark;
      return this.repo.save(contract);
    }

    // 付款比例校验（与 create 同规则）：合并后 定金+中期+尾款 = 100%
    const deposit = dto.deposit_ratio ?? +contract.deposit_ratio;
    const mid = dto.mid_ratio ?? +contract.mid_ratio;
    const fin = dto.final_ratio ?? +contract.final_ratio;
    if (Math.abs(deposit + mid + fin - 100) > 0.01) {
      throw new BadRequestException(
        `定金比例 + 中期比例 + 尾款比例必须等于 100%（当前为 ${deposit + mid + fin}%）`,
      );
    }

    // B123：变更日志改到事务提交之后再写。ChangeLogService 用自己的仓储、且 catch 吞错，
    // 放在事务里等于「日志先落库、后面 manager.save 失败回滚」→ 留痕与数据不符
    let pendingLog: Array<{ field: string; old: any; new: any }> | null = null;
    const saved = await this.dataSource.transaction(async (manager) => {
      const assignable: Array<keyof UpdateContractDto> = [
        'factory_id', 'currency', 'deposit_ratio', 'mid_ratio', 'final_ratio',
        'last_ship_date', 'ship_to_address', 'account_period_days', 'remark',
        'sign_place', 'sign_date', 'company_id', 'company_rep',
        'guarantor', 'guarantor_id_photo', 'delivery_deadline', 'style_nos',
        'price_includes', 'vat_rate', 'price_other', 'terms_json',
      ];
      // NOT NULL 列：el-input-number 清空给 null，裸写会 500(cannot be null)——跳过保持旧值（举一反三 B1/B10）
      const NON_NULL = new Set<string>(['factory_id', 'currency', 'deposit_ratio', 'mid_ratio', 'final_ratio', 'account_period_days']);
      for (const k of assignable) {
        const v = (dto as any)[k];
        if (v === undefined) continue;
        if (v === null && NON_NULL.has(k)) continue;
        (contract as any)[k] = v;
      }

      if (dto.materials) {
        if (!dto.materials.length) throw new BadRequestException('货物明细不能为空');
        // 数量微调留痕(P2#21/qc C6):记录总数量/总金额 原值→新值
        const oldRows = await manager.find(ContractMaterial, { where: { contract_id: id }, order: { sort_order: 'ASC' } });
        const oldQty = +oldRows.reduce((sum, r) => sum + +r.qty, 0).toFixed(4);
        const newQty = +dto.materials.reduce((sum, m) => sum + +m.qty, 0).toFixed(4);
        const oldAmount = +contract.total_amount;
        // 明细是「整表删了重建」，若不接力 order_material_id，编辑一次合同就把订单侧的
        // 「已生成合同」标记冲没了。按 品名|颜色|尺码 从旧行接力（前端不回传该字段时）。
        // B038：同键可能对应**不同**订单行——订单 42 版型同名面料按部位分两行、各 BY_COLOR，
        // 生成的合同里两组「面料|米白|」指向不同订单行；原来 Map 同键覆盖，编辑一次全指向最后一行，
        // 另一订单行「已订」消失、再生成会重买。改成按出现顺序排队一一接力；新行比旧行多时沿用同键上一个
        const srcKey = (r: { item_name?: string; color?: string | null; size?: string | null }) =>
          `${r.item_name ?? ''}|${r.color ?? ''}|${r.size ?? ''}`;
        const prevSrc = new Map<string, number[]>();
        for (const r of oldRows) {
          if (r.order_material_id == null) continue;
          const k = srcKey(r);
          if (!prevSrc.has(k)) prevSrc.set(k, []);
          prevSrc.get(k)!.push(r.order_material_id);
        }
        const lastUsed = new Map<string, number>();
        const inherit = (r: { item_name?: string; color?: string | null; size?: string | null }): number | null => {
          const k = srcKey(r);
          const next = prevSrc.get(k)?.shift();
          if (next != null) { lastUsed.set(k, next); return next; }
          return lastUsed.get(k) ?? null;
        };
        await manager.delete(ContractMaterial, { contract_id: id });
        const rows = dto.materials.map((m, idx) => manager.create(ContractMaterial, {
          contract_id: id,
          sort_order: m.sort_order ?? idx,
          item_name: m.item_name,
          spec: m.spec,
          color: m.color ?? null,
          size: m.size ?? null,
          style_no: m.style_no ?? null,
          delivery_date: (m.delivery_date ?? null) as any,
          photo_url: m.photo_url ?? null,
          unit: m.unit,
          unit_price: m.unit_price,
          qty: m.qty,
          amount: +(m.unit_price * m.qty).toFixed(4),
          qty_source: m.qty_source ?? null,
          remark: m.remark,
          order_material_id: m.order_material_id ?? inherit(m),
          puller: m.puller || null, // 拉链三件套，同 create（原来漏映射，编辑保存一次就清空）
          zipper_teeth: m.zipper_teeth || null,
          code_band: m.code_band || null,
        }));
        // B036：同 create——只校验请求体自带的 id，从旧行接力回来的那些本来就是本订单的
        await this.assertOwnOrderMaterials(
          manager, contract.order_id ?? null, rows as any, this.clientSuppliedOmIds(dto.materials),
        );
        await manager.save(ContractMaterial, rows);
        // 手工合同在编辑时才补齐明细的情况同样要认回订单行（#89），口径与新建一致
        await this.linkOrderMaterials(manager, contract.order_id ?? null, rows as any);
        // B119：编辑时补齐明细同样回填供应商（只补空的，口径与新建一致）
        if (contract.type === ContractType.MATERIAL) {
          await this.backfillOrderSupplier(manager, rows as any, contract.factory_id);
        }
        const newTotal = +rows.reduce((s, r) => s + +r.amount, 0).toFixed(4);
        // 金额变化则重置已通过的审批（防"审批后改金额"绕过阈值管控，同付款申请口径）
        if (Math.abs(newTotal - +contract.total_amount) > 0.0001
            && contract.approval_status === ApprovalStatus.APPROVED) {
          contract.approval_status = ApprovalStatus.NONE;
          contract.approved_by = null as any;
          contract.approved_at = null as any;
        }
        contract.total_amount = newTotal;
        pendingLog = [
          { field: 'qty_total', old: oldQty, new: newQty },
          { field: 'total_amount', old: oldAmount, new: newTotal },
        ];
      }

      return manager.save(Contract, contract);
    });
    if (pendingLog) await this.changeLog.record('CONTRACT', id, pendingLog); // 提交成功才留痕（B123）
    return saved;
  }

  // 推送给供应商门户 (DRAFT → PUSHED)
  async push(id: number, operatorUsername: string): Promise<Contract> {
    const contract = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);
    if (contract.portal_status !== ContractPortalStatus.DRAFT) {
      throw new BadRequestException('只有草稿状态才可推送');
    }
    // B124：占位合同不能推送——「待定供应商」不是真实供应商，推送会为它开出一个所有待定单共用的门户登录。
    // 工厂档案在这里查一次，下面自动开号也用它（别查两遍：测试桩按调用顺序排值）
    const factory = await this.factoryRepo.findOne({ where: { id: contract.factory_id, deleted: 0 } });
    if (factory?.name === PLACEHOLDER_FACTORY_NAME) {
      throw new BadRequestException('供应商待定的合同不能推送，请先在草稿里改绑真实供应商');
    }
    // 金额阈值审批：合同金额超阈值需主管审批后方可推送（设计稿 审批矩阵，阈值可配）
    if (contract.approval_status !== ApprovalStatus.APPROVED) {
      const threshold = await this.config.getNumber(APPROVAL_THRESHOLD_KEYS.CONTRACT);
      if (threshold > 0 && +contract.total_amount > threshold) {
        if (contract.approval_status !== ApprovalStatus.PENDING) {
          contract.approval_status = ApprovalStatus.PENDING;
          await this.repo.save(contract);
        }
        throw new BadRequestException(`合同金额 ${contract.total_amount} 超过审批阈值 ${threshold}，需主管审批后方可推送`);
      }
    }
    // 首次推送自动开通门户账号(P3#41/CON B3):无账号时按工厂编号自动建(默认密码 Factory@123,提示改密)
    let account = await this.supplierRepo.findOne({ where: { factory_id: contract.factory_id, status: 1 } });
    // B124：停用过的账号也算「已有」——此前只找启用的，停用过的供应商再推合同就建出同工厂第二个账号。
    // 停用是管理员的决定，这里不替他重新启用，只在日志里提醒去「账号管理」处理
    const disabledAccount = account
      ? null
      : await this.supplierRepo.findOne({ where: { factory_id: contract.factory_id } });
    let autoOpened: string | null = null;
    if (!account && !disabledAccount) {
      const base = (factory?.factory_no || `f${contract.factory_id}`).toLowerCase();
      let username = base;
      for (let i = 0; i < 5; i++) {
        const exists = await this.supplierRepo.findOne({ where: { account: username } });
        if (!exists) break;
        username = `${base}${i + 1}`;
      }
      const bcrypt = await import('bcryptjs');
      account = await this.supplierRepo.save(this.supplierRepo.create({
        account: username,
        password: await bcrypt.hash('Factory@123', 10),
        factory_id: contract.factory_id,
        status: 1,
      } as any) as any) as any;
      autoOpened = username;
    }
    contract.portal_status = ContractPortalStatus.PUSHED;
    contract.pushed_at = new Date();
    await this.repo.save(contract);

    await this.logRepo.save(this.logRepo.create({
      contract_id: id,
      action: 'PUSH',
      operator: operatorUsername,
      operator_type: PortalOperatorType.INTERNAL,
      // B003：日志 remark 不再写初始密码——日志接口凡有合同菜单的人都能看，写进去等于把供应商门户登录发给全员
      remark: autoOpened
        ? `首次推送自动开通门户账号:${autoOpened}，请管理员在「账号管理」告知供应商初始密码并提醒其登录后修改`
        : (disabledAccount
          ? `该供应商门户账号 ${disabledAccount.account} 已停用，供应商暂无法登录处理合同；如需启用请到「账号管理」`
          : undefined),
    }));

    return { ...(contract as any), auto_opened_account: autoOpened } as any;
  }

  // 撤销推送（PUSHED → DRAFT）：供应商尚未盖章前可撤回修改，修改后重推门户提示「合同已更新」
  async recall(id: number, operatorUsername: string): Promise<Contract> {
    const contract = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);
    if (contract.portal_status !== ContractPortalStatus.PUSHED) {
      throw new BadRequestException('只有已推送（供应商未盖章）状态才可撤销推送');
    }
    contract.portal_status = ContractPortalStatus.DRAFT;
    contract.revised = 1; // 标记为已修订，重推后门户提示供应商合同已更新
    await this.repo.save(contract);

    await this.logRepo.save(this.logRepo.create({
      contract_id: id,
      action: 'RECALL',
      operator: operatorUsername,
      operator_type: PortalOperatorType.INTERNAL,
    }));

    return contract;
  }

  // 主管审批（超阈值合同）：待审批 → 已审批，放行推送
  async approveContract(id: number, approverId: number): Promise<Contract> {
    const contract = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);
    if (contract.approval_status !== ApprovalStatus.PENDING) {
      throw new BadRequestException('该合同无待审批项（未超阈值或已审批）');
    }
    contract.approval_status = ApprovalStatus.APPROVED;
    contract.approved_by = approverId;
    contract.approved_at = new Date();
    return this.repo.save(contract);
  }

  // 供应商盖章 — 创建快照快照锁定 (PUSHED → STAMPED)
  async stamp(id: number, supplierAccount: string): Promise<Contract> {
    const contract = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);
    if (contract.portal_status !== ContractPortalStatus.PUSHED) {
      throw new ForbiddenException('合同状态不允许盖章');
    }

    // 获取当前材料明细，锁入快照
    const materials = await this.materialRepo.find({
      where: { contract_id: id },
      order: { sort_order: 'ASC' },
    });

    const snapshot = {
      contract_no: contract.contract_no,
      type: contract.type,
      factory_id: contract.factory_id,
      order_id: contract.order_id,
      total_amount: contract.total_amount,
      currency: contract.currency,
      deposit_ratio: contract.deposit_ratio,
      mid_ratio: contract.mid_ratio,
      final_ratio: contract.final_ratio,
      account_period_days: contract.account_period_days,
      materials: materials.map((m) => ({
        item_name: m.item_name,
        spec: m.spec,
        unit: m.unit,
        unit_price: m.unit_price,
        qty: m.qty,
        amount: m.amount,
      })),
      stamped_at: new Date().toISOString(),
    };

    contract.portal_status = ContractPortalStatus.STAMPED;
    contract.stamped_at = new Date();
    contract.stamped_by_supplier = supplierAccount;
    contract.snapshot_json = snapshot;
    await this.repo.save(contract);

    await this.logRepo.save(this.logRepo.create({
      contract_id: id,
      action: 'STAMP',
      operator: supplierAccount,
      operator_type: PortalOperatorType.SUPPLIER,
    }));

    return contract;
  }

  // PC 端补传纸质盖章件（2026-12-09 单票核对业务闭环 §2.1）：历史/线下签约合同没走供应商门户电子章，
  // 此前后台没有补录入口，单票核对「合同签章」成死胡同。零改表：复用 stamp_mode / stamp_paper_url /
  // stamped_at / stamped_by_supplier / revised / snapshot_json / contract_portal_log 现有列。
  // 事务 + 行锁 + companyWhere 跨公司隔离；DRAFT 合同复刻 push() 的占位工厂/超阈值审批两道闸门（只拦不写 PENDING 副作用）；
  // 已推进到 STAMPED 之后的合同绝不回退 portal_status（只补盖章件与缺失快照）。
  async paperStamp(id: number, dto: PaperStampContractDto, actor: { id?: number; username?: string; real_name?: string }): Promise<Contract> {
    const url = String(dto?.stamp_paper_url ?? '').trim();
    return await this.dataSource.transaction(async (manager) => {
      const contract = await manager.findOne(Contract, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!contract) throw new NotFoundException('合同不存在');
      if (contract.status === ContractStatus.CANCELLED) throw new BadRequestException('已作废合同不能补传盖章件');
      if (!contract.company_id) throw new BadRequestException('请先确认合同所属公司');
      // 强制单文件凭证留痕（§2.1）：空串/超列宽（stamp_paper_url VARCHAR(500)）/ 非本站上传路径一律拒绝
      if (!url) throw new BadRequestException('请上传纸质盖章件');
      if (url.length > 500) throw new BadRequestException('纸质盖章件地址超过 500 字符，请重新上传');
      if (!url.startsWith('/uploads/') && !url.startsWith('/api/v1/uploads/')) {
        throw new BadRequestException('纸质盖章件必须上传到本站（拒绝外部链接），请使用页面上的上传按钮');
      }
      if (contract.portal_status === ContractPortalStatus.DRAFT) {
        // 复刻 push() 的两道风控闸门：占位供应商不能补传、超阈值未审批不能借补传绕过主管审批
        const factory = await manager.findOne(Factory, { where: { id: contract.factory_id, deleted: 0 } });
        if (factory?.name === PLACEHOLDER_FACTORY_NAME) {
          throw new BadRequestException('供应商待定的合同不能补传盖章件，请先在草稿里改绑真实供应商');
        }
        if (contract.approval_status !== ApprovalStatus.APPROVED) {
          const threshold = await this.config.getNumber(APPROVAL_THRESHOLD_KEYS.CONTRACT);
          if (threshold > 0 && +contract.total_amount > threshold) {
            throw new BadRequestException('合同金额超过审批阈值，请先由主管审批通过后再补传盖章件');
          }
        }
      }
      const stampedAt = new Date();
      const operator = actor?.real_name || actor?.username || '内部用户';
      contract.stamp_mode = 'PAPER';
      contract.stamp_paper_url = url;
      contract.stamped_at = stampedAt;
      contract.stamped_by_supplier = ('PC补录:' + operator).slice(0, 100); // stamped_by_supplier VARCHAR(100)
      contract.revised = 0; // 已补最新盖章件，清除「改版待重签」
      const advance = contract.portal_status === ContractPortalStatus.DRAFT || contract.portal_status === ContractPortalStatus.PUSHED;
      // 快照结构对齐 portal.service.stamp()：后续发货/对账按快照口径衔接。
      // DRAFT/PUSHED → 推进为 STAMPED 并写快照；已推进（STAMPED/SHIPPING/RECONCILED/COMPLETED）→ 状态不动，仅缺快照时补写
      if (advance || !contract.snapshot_json) {
        const materials = await manager.find(ContractMaterial, { where: { contract_id: id }, order: { sort_order: 'ASC' } });
        contract.snapshot_json = {
          company_id: contract.company_id,
          contract_no: contract.contract_no,
          type: contract.type,
          factory_id: contract.factory_id,
          order_id: contract.order_id,
          total_amount: contract.total_amount,
          currency: contract.currency,
          deposit_ratio: contract.deposit_ratio,
          mid_ratio: contract.mid_ratio,
          final_ratio: contract.final_ratio,
          account_period_days: contract.account_period_days,
          materials: materials.map((m) => ({
            item_name: m.item_name,
            spec: m.spec,
            unit: m.unit,
            unit_price: m.unit_price,
            qty: m.qty,
            amount: m.amount,
          })),
          stamped_at: stampedAt.toISOString(),
        };
        if (advance) contract.portal_status = ContractPortalStatus.STAMPED;
      }
      const saved = await manager.save(Contract, contract);
      await manager.save(ContractPortalLog, manager.create(ContractPortalLog, {
        contract_id: contract.id,
        action: 'PAPER_STAMP',
        operator,
        operator_type: PortalOperatorType.INTERNAL,
        remark: ['PC 端补传纸质盖章件', dto.remark?.trim()].filter(Boolean).join(' · '),
      }));
      return saved;
    });
  }

  // 合同业务状态机（2026-07-19 排查 L6）：仅白名单内流转；误完结/误作废可回退 ACTIVE；
  // 跨档跳转（如 COMPLETED→CANCELLED）拒绝，避免绕过下游对账/付款口径
  private static readonly STATUS_FLOW: Record<ContractStatus, ContractStatus[]> = {
    [ContractStatus.ACTIVE]: [ContractStatus.COMPLETED, ContractStatus.CANCELLED],
    [ContractStatus.COMPLETED]: [ContractStatus.ACTIVE],
    [ContractStatus.CANCELLED]: [ContractStatus.ACTIVE],
  };

  async updateStatus(id: number, status: ContractStatus): Promise<Contract> {
    const contract = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);
    // 兜底校验（正常由 UpdateContractStatusDto 在入口 400）：非法值不落到 MySQL enum 报 500
    if (!Object.values(ContractStatus).includes(status)) {
      throw new BadRequestException(`非法合同状态：${status}`);
    }
    if (contract.status === status) return contract; // 同状态幂等空操作
    if (!ContractService.STATUS_FLOW[contract.status]?.includes(status)) {
      throw new BadRequestException(`合同状态不允许从 ${contract.status} 流转为 ${status}`);
    }
    if (status === ContractStatus.CANCELLED) {
      // 已有对账/付款关联的合同禁止直接作废（L6）：对账主表挂合同、批次被对账占用、
      // 对账明细行（一单多合同主表 contract_id 为空）、预付款挂合同，任一命中即拦截
      const reconCount = await this.dataSource.getRepository(Reconciliation)
        .count({ where: { contract_id: id, deleted: 0 } });
      const heldShipments = await this.shipmentRepo
        .count({ where: { contract_id: id, reconcile_id: Not(IsNull()) } });
      const reconDetailCount = await this.dataSource.getRepository(ReconciliationShipment)
        .createQueryBuilder('rs')
        .innerJoin(Reconciliation, 'r', 'r.id = rs.reconcile_id AND r.deleted = 0')
        .where('rs.contract_id = :id', { id })
        .getCount();
      const prepayCount = await this.dataSource.getRepository(Prepayment)
        .count({ where: { contract_id: id } });
      if (reconCount + heldShipments + reconDetailCount + prepayCount > 0) {
        throw new BadRequestException(
          `该合同已存在对账/付款关联（对账单 ${reconCount} 张、被占用发货批次 ${heldShipments} 个、对账明细 ${reconDetailCount} 行、预付款 ${prepayCount} 笔），不可直接作废；请先处理关联单据`,
        );
      }
    }
    contract.status = status;
    return this.repo.save(contract);
  }

  async remove(id: number, user: { id: number; role: string }): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const contract = await manager.findOne(Contract, { where: { ...companyWhere(), id, deleted: 0 } });
      if (!contract) throw new NotFoundException(`合同 #${id} 不存在`);
      // #174：管理员不限；其余（业务）只能删自己建的。从订单生成的合同 created_by 是点「生成合同」的人。
      // 管理员按 isAdminRole 判：主管视同管理员（RolesGuard、前端 hasRole(ADMIN) 同一口径）。原来直接比 ADMIN，
      // 主管在别人的草稿上看得到「删除」、点了却被拒（2026-11-03 排查发现）
      if (!isAdminRole(user.role) && Number(contract.created_by) !== Number(user.id)) {
        throw new ForbiddenException('只能删除自己建的草稿合同');
      }
      if (contract.portal_status !== ContractPortalStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态的合同可以删除');
      }
      contract.deleted = 1;
      await manager.save(Contract, contract);

      // B039 状态机回退：订单是因为这张合同才进的「已生成合同」，合同删光了就退回「已下单」。
      // 此前不退：下单→生成合同→发现错了删掉草稿→订单既不能编辑也不能撤回（revert 只认 CONFIRMED），
      // 提示「先处理下游合同」但已无合同可处理，只能改库。锁订单行，避免与并发生成合同交错
      if (contract.order_id) {
        const order = await manager.findOne(OrderMain, {
          where: { ...companyWhere(), id: contract.order_id, deleted: 0 },
          lock: { mode: 'pessimistic_write' },
        });
        if (order && order.status === OrderStatus.CONTRACTED) {
          const remaining = await manager.count(Contract, { where: { order_id: contract.order_id, deleted: 0 } });
          if (remaining === 0) {
            order.status = OrderStatus.CONFIRMED;
            await manager.save(OrderMain, order);
          }
        }
      }
    });
  }

  /**
   * 按「未驳回」的批次重算合同累计已发。幂等——多次调用结果一致，不会累加出错。
   * 公开给门户侧复用（B060 同类：portal.withdrawShipment 目前是做减法，撤回已被驳回的批次会二次扣减）
   */
  async recalcShippedQty(contractId: number): Promise<number> {
    const rows = await this.shipmentRepo.find({ where: { contract_id: contractId } });
    const total = +rows
      .filter((r) => r.approval_status !== 'REJECTED')
      .reduce((s, r) => s + (+r.qty || 0), 0)
      .toFixed(4);
    await this.repo.update({ id: contractId }, { shipped_qty: total });
    return total;
  }

  // 发货批次业务审批（设计稿 门户 B2：每次发货提交走业务审批；对账只可勾选已审批批次）
  async approveShipment(contractId: number, shipmentId: number, approverId: number, approve: boolean): Promise<ContractShipment> {
    await this.requireScopedContract(contractId);
    const shipment = await this.shipmentRepo.findOne({ where: { id: shipmentId, contract_id: contractId } });
    if (!shipment) throw new NotFoundException(`发货批次 #${shipmentId} 不存在`);
    if (shipment.reconcile_id) throw new BadRequestException('该批次已被对账单引用，不可改审批状态');
    shipment.approval_status = approve ? 'APPROVED' : 'REJECTED';
    shipment.approved_by = approverId;
    shipment.approved_at = new Date();
    const saved = await this.shipmentRepo.save(shipment);
    // 【驳回必须冲回累计已发】(2026-08-10 King 反馈引出，生产实证 HT-20260810-001：
    // 唯一批次已被驳回，contract.shipped_qty 仍挂着 1895)。此前这里只改批次状态，
    // 累计已发只增不减 → 被驳回的货永远算在已发里，数量差额/超发闸门全部失真，
    // 用户只能想歪招（他试过在门户填「本次实发 -46」去冲，被后端挡下）。
    // **按未驳回批次重算而不是做加减**：重算是幂等的，反复审批/驳回同一批次都不会算歪。
    await this.recalcShippedQty(contractId);
    await this.logRepo.save(this.logRepo.create({
      contract_id: contractId,
      action: approve ? 'SHIP_APPROVE' : 'SHIP_REJECT',
      operator: String(approverId),
      operator_type: PortalOperatorType.INTERNAL,
      remark: `发货批次 ${shipment.ship_no ?? shipmentId} ${approve ? '审批通过' : '驳回'}`,
    }));
    return saved;
  }

  private async requireScopedContract(id: number): Promise<void> {
    if (currentCompanyId() && !await this.repo.existsBy({ ...companyWhere(), id, deleted: 0 })) {
      throw new NotFoundException('当前公司下未找到该合同');
    }
  }

  async getLogs(id: number): Promise<ContractPortalLog[]> {
    await this.requireScopedContract(id);
    return this.logRepo.find({
      where: { contract_id: id },
      order: { created_at: 'ASC' },
    });
  }

  // 从快照获取单价（对账时使用，快照锁定后不允许变化）
  async getSnapshotUnitPrice(contractId: number, itemName: string): Promise<number | null> {
    const contract = await this.repo.findOne({ where: { ...companyWhere(), id: contractId, deleted: 0 } });
    if (!contract?.snapshot_json) return null;
    const snap = contract.snapshot_json as any;
    const item = (snap.materials ?? []).find((m: any) => m.item_name === itemName);
    return item?.unit_price ?? null;
  }
}
