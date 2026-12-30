// ============================================================
// I9 服装制造管理系统 — 共享类型定义
// ============================================================

// ---------- 通用 ----------
export interface ApiResponse<T = unknown> {
  code: number;
  msg: string;
  data: T;
  total?: number;
}

export interface PageParams {
  page: number;
  size: number;
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
}

// ---------- 枚举 ----------
export enum UserRole {
  ADMIN = 'ADMIN',
  BUSINESS = 'BUSINESS',
  FINANCE = 'FINANCE',
  CASHIER = 'CASHIER',           // 出纳（仅负责银行流水配单、固定工资确认与实发回单核对）
  PATTERNMAKER = 'PATTERNMAKER',
  SUPERVISOR = 'SUPERVISOR',     // 业务主管（2026-07-22 用户拍板：权限视同 ADMIN，见 isAdminRole）
  SAMPLE_MAKER = 'SAMPLE_MAKER', // 打样间
  SHIPPING = 'SHIPPING',         // 船务（出货相关：订单/合同/对账）
}

/** 管理级角色判定：SUPERVISOR 与 ADMIN 权限相同（鉴权/可见性/前端按钮统一走此口径） */
export const isAdminRole = (role?: string | null): boolean =>
  role === UserRole.ADMIN || role === UserRole.SUPERVISOR;

// ---------- 菜单权限（账号级；未配置按角色默认，配置后按配置，ADMIN 恒全量） ----------
export interface MenuDef {
  key: string;
  label: string;
  /** 管理员专属项（SUPERVISOR 权限视同 ADMIN，默认同样可见） */
  adminOnly?: boolean;
}

// key 与 web 侧栏菜单 / 路由 meta.menu 一一对应
export const MENU_REGISTRY: MenuDef[] = [
  { key: 'dashboard', label: '工作台' },
  { key: 'factories', label: '工厂管理' },
  { key: 'customers', label: '客户管理' },
  { key: 'company-profiles', label: '本司主体' },
  { key: 'dicts', label: '字典维护', adminOnly: true },
  { key: 'samples', label: '样衣管理' },
  { key: 'quotes', label: '客户报价' },
  { key: 'orders', label: '订单管理' },
  { key: 'contracts', label: '合同管理' },
  { key: 'reconciliations', label: '对账管理' },
  { key: 'payments', label: '付款管理' },
  { key: 'settlements', label: '结算清单' },
  { key: 'export-invoices', label: '出口发票' },
  { key: 'export-tax', label: '出口退税' },
  { key: 'finance-dashboard', label: '财务工作台' },
  { key: 'finance-bank', label: '银行流水与出纳' },
  { key: 'finance-invoice', label: '发票与抵扣' },
  { key: 'finance-wage', label: '工资与个税' },
  { key: 'finance-reimburse', label: '员工报销' },
  { key: 'finance-voucher', label: '会计凭证' },
  { key: 'finance-ledger', label: '会计账簿' },
  { key: 'finance-close', label: '月末结账' },
  { key: 'finance-report', label: '财务报表' },
  { key: 'finance-setup', label: '账套与科目' },
  { key: 'reports', label: '报表统计' },
  { key: 'ai-tools', label: 'AI工具集' },
  { key: 'feedbacks', label: '反馈管理', adminOnly: true },
  { key: 'error-logs', label: '系统报错', adminOnly: true },
  { key: 'accounts', label: '账号管理', adminOnly: true },
];

const ALL_MENUS = MENU_REGISTRY.map((m) => m.key);
const BIZ_MENUS = ALL_MENUS.filter((k) => !MENU_REGISTRY.find((m) => m.key === k)?.adminOnly);

const FINANCE_MENUS = [
  'finance-dashboard', 'finance-bank', 'finance-invoice', 'finance-wage',
  'finance-reimburse', 'finance-voucher', 'finance-ledger', 'finance-close',
  'finance-report', 'finance-setup',
];

// 各岗位默认可见菜单（财务核算模块全部 10 个菜单仅对管理员、主管、财务开放）
export const ROLE_DEFAULT_MENUS: Record<UserRole, string[]> = {
  [UserRole.ADMIN]: ALL_MENUS,
  [UserRole.SUPERVISOR]: ALL_MENUS, // 主管权限视同 ADMIN
  [UserRole.BUSINESS]: BIZ_MENUS.filter((k) => !FINANCE_MENUS.includes(k)),
  // 客户管理：2026-08-12 业务拍板「财务默认开通客户权限，其他角色仍需主管配置」。
  [UserRole.FINANCE]: ['dashboard', 'customers', 'reconciliations', 'payments', 'settlements', 'export-invoices', 'export-tax', 'reports', ...FINANCE_MENUS],
  [UserRole.CASHIER]: ['dashboard', 'payments'],
  [UserRole.PATTERNMAKER]: ['dashboard', 'factories', 'customers', 'samples', 'orders', 'contracts', 'reconciliations', 'payments', 'settlements', 'export-invoices'],
  [UserRole.SAMPLE_MAKER]: ['dashboard', 'factories', 'customers', 'samples', 'orders', 'contracts', 'reconciliations', 'payments', 'settlements', 'export-invoices'],
  // 船务默认带上 ai-tools：清关三件套（箱单/发票/装柜计划）本来就是船务的活
  [UserRole.SHIPPING]: ['dashboard', 'orders', 'contracts', 'reconciliations', 'ai-tools'],
};

const FINANCE_ONLY_MENU_SET = new Set(FINANCE_MENUS);
const FINANCE_ALLOWED_ROLES = new Set<string>([UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE]);

/**
 * 可以「挂水单 / 登记回款」的岗位（2026-09-09 #130 qiao：让业务自己传收付款水单，老板拍板范围=业务+船务+财务+管理员/主管，
 * 版师、打样间不开；2026-12-29 增补独立出纳岗位 CASHIER）。只管附件与收汇登记：付款的金额与状态仍由财务「确认付款」定，结算确认仍归财务/管理员。
 * 后端 @Roles 与前端按钮共用这一份，别各写一套。
 */
export const PAYMENT_SLIP_ROLES: readonly UserRole[] = [
  UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER, UserRole.BUSINESS, UserRole.SHIPPING,
];

/** 解析某账号最终可见菜单：管理级角色（ADMIN/SUPERVISOR）恒全量；财务菜单仅对管理员、主管与财务开放 */
export function resolveMenuKeys(role: UserRole | string, menuKeys?: string[] | null): string[] {
  if (isAdminRole(role)) return ALL_MENUS;
  const base = menuKeys == null ? (ROLE_DEFAULT_MENUS[role as UserRole] ?? ['dashboard']) : menuKeys.filter((k) => ALL_MENUS.includes(k));
  if (FINANCE_ALLOWED_ROLES.has(String(role))) return base;
  return base.filter((k) => !FINANCE_ONLY_MENU_SET.has(k));
}

const transferDocumentMenus: Readonly<Record<string, string>> = {
  sample_garment: 'samples', quotation: 'quotes', order_main: 'orders', contract: 'contracts',
  reconciliation: 'reconciliations', payment_request: 'payments', prepayment: 'payments',
  settlement: 'settlements', export_invoice: 'export-invoices', customs_doc: 'ai-tools',
};
const financeTransferMenus = new Set(['reconciliations', 'payments', 'settlements', 'export-invoices']);
const personalBusinessTransfers = new Set(['reconciliation', 'payment_request', 'export_invoice']);

/** 主体更正沿用模块的办理岗位和经办人范围。服务端对整组单据逐张复查。 */
export function canTransferDocument(kind: string, actor: {id: number; role: UserRole; menu_keys?: string[] | null}, createdBy?: number | string | null): boolean {
  const menu = transferDocumentMenus[kind];
  if (!menu || !resolveMenuKeys(actor.role, actor.menu_keys).includes(menu)) return false;
  if (isAdminRole(actor.role)) return true;
  if (actor.role !== UserRole.BUSINESS && actor.role !== UserRole.FINANCE) return false;
  const own = actor.id > 0 && actor.id === Number(createdBy);
  if (kind === 'customs_doc') return own;
  if (actor.role === UserRole.FINANCE) return financeTransferMenus.has(menu);
  return !personalBusinessTransfers.has(kind) || own;
}

// 工厂/厂商类型（基础资料设计稿 §1.1：面料/辅料/委外/货代/测试/出口/其他）
export enum FactoryType {
  FABRIC = 'FABRIC',       // 面料供应商
  ACCESSORY = 'ACCESSORY', // 辅料供应商
  OUTSOURCE = 'OUTSOURCE', // 委外加工商
  FORWARDER = 'FORWARDER', // 货代
  TESTING = 'TESTING',     // 测试公司
  EXPORT = 'EXPORT',       // 出口公司
  OTHER = 'OTHER',         // 其他
}

export const FACTORY_TYPE_LABEL: Record<FactoryType, string> = {
  [FactoryType.FABRIC]: '面料供应商',
  [FactoryType.ACCESSORY]: '辅料供应商',
  [FactoryType.OUTSOURCE]: '委外加工商',
  [FactoryType.FORWARDER]: '货代',
  [FactoryType.TESTING]: '测试公司',
  [FactoryType.EXPORT]: '出口公司',
  [FactoryType.OTHER]: '其他',
};

// 客户类型（基础资料设计稿 §2.1：中间商 / 最终买家；#221 支持同时兼任两者）
export enum CustomerType {
  MIDDLEMAN = 'MIDDLEMAN', // 中间商
  BUYER = 'BUYER',         // 最终买家
  BOTH = 'BOTH',           // 中间商/最终买家
}

export const CUSTOMER_TYPE_LABEL: Record<CustomerType, string> = {
  [CustomerType.MIDDLEMAN]: '中间商',
  [CustomerType.BUYER]: '最终买家',
  [CustomerType.BOTH]: '中间商/最终买家',
};

// 信用等级（客户资料「信用等级」字典字段）
export enum CustomerGrade {
  A = 'A',
  B = 'B',
  C = 'C',
}

// 样衣状态机（样衣设计稿 §C：待派单/打样中/已寄出/已寄回/已对账/已完成/已成单）
export enum SampleStatus {
  PENDING = 'PENDING',       // 待派单
  SAMPLING = 'SAMPLING',     // 打样中（材料寄出单号填入/推送版师）
  SHIPPED = 'SHIPPED',       // 已寄出
  RETURNED = 'RETURNED',     // 已寄回（版师填寄回单号）
  RECONCILED = 'RECONCILED', // 已对账（件数+单价填完自动生成对账单）
  DONE = 'DONE',             // 已完成
  ORDERED = 'ORDERED',       // 已成单（被客户报价转销售合同后自动置，列表绿色加粗 B1）
  ABANDONED = 'ABANDONED',   // 已废弃（qc B4:不删改废弃,下游留快照,P2#25）
}

export const SAMPLE_STATUS_LABEL: Record<SampleStatus, string> = {
  [SampleStatus.PENDING]: '待派单',
  [SampleStatus.SAMPLING]: '打样中',
  [SampleStatus.SHIPPED]: '已寄出',
  [SampleStatus.RETURNED]: '已寄回',
  [SampleStatus.RECONCILED]: '已对账',
  [SampleStatus.DONE]: '已完成',
  [SampleStatus.ORDERED]: '已成单',
  [SampleStatus.ABANDONED]: '已废弃',
};

// 样衣类别（7 类，可多选）
/**
 * 业务视图可改基本信息/材料/寄样的样衣状态。后端 SampleService.update 与前端 SampleEditView 共用这一份：
 * 页面据此在不可编辑状态直接置只读并说明，而不是让人填完点保存才报「该状态样衣不允许修改基本信息」
 * （2026-08-13～09-04 一个月被撞 21 次）。
 */
export const SAMPLE_EDITABLE_STATUSES: readonly SampleStatus[] = [SampleStatus.PENDING, SampleStatus.SAMPLING];
/** 版师视图可保存实耗/工价的样衣状态（SampleService.updateByPatternmaker 同一份闸） */
export const SAMPLE_PM_EDITABLE_STATUSES: readonly SampleStatus[] = [
  SampleStatus.SAMPLING, SampleStatus.SHIPPED, SampleStatus.RETURNED, SampleStatus.RECONCILED,
];

export const SAMPLE_CATEGORIES = ['销样', '头样', '二样', '三样', '产前样', '船样', '拍照样'];

// 报价状态机（客户报价设计稿 §B：草稿/已报价/客户调整/已成单）
export enum QuoteStatus {
  DRAFT = 'DRAFT',         // 草稿
  QUOTED = 'QUOTED',       // 已报价
  VOID = 'VOID', // 作废副本
  ADJUSTING = 'ADJUSTING', // 客户调整
  ORDERED = 'ORDERED',     // 已成单（转销售合同后）
}

export const QUOTE_STATUS_LABEL: Record<QuoteStatus, string> = {
  [QuoteStatus.DRAFT]: '草稿',
  [QuoteStatus.QUOTED]: '已报价',
  [QuoteStatus.ADJUSTING]: '客户调整',
  [QuoteStatus.VOID]: '已作废',
  [QuoteStatus.ORDERED]: '已成单',
};

/**
 * 可编辑的报价单状态。后端 QuoteService.update 与前端 QuoteEditView 共用：已报价/已成单的报价页面直接只读，
 * 要改价走「客户调整」（此前页面照样让填、点保存才报 400，一个月被撞 47 次）。
 */
export const QUOTE_EDITABLE_STATUSES: readonly QuoteStatus[] = [QuoteStatus.DRAFT, QuoteStatus.ADJUSTING];

// 费用明细新建自动带 6 行（客户报价设计稿 §费用明细）
export const DEFAULT_QUOTE_FEES = ['加工费', '线', '包装', '样衣费', '测试费', '运费'];

// 订单状态机（订单设计稿 §B：草稿/已下单/已生成合同/生产中/已完成）
export { quotePrice } from './quote-price';
export enum OrderStatus {
  DRAFT = 'DRAFT',           // 草稿
  CONFIRMED = 'CONFIRMED',   // 已下单
  CONTRACTED = 'CONTRACTED', // 已生成合同
  PRODUCING = 'PRODUCING',   // 生产中
  DONE = 'DONE',             // 已完成
}

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  [OrderStatus.DRAFT]: '草稿',
  [OrderStatus.CONFIRMED]: '已下单',
  [OrderStatus.CONTRACTED]: '已生成合同',
  [OrderStatus.PRODUCING]: '生产中',
  [OrderStatus.DONE]: '已完成',
};

// 材料拆分模式（订单设计稿 §用料核算）。**列是 varchar(10)，新增取值别超 10 字符**
export enum OrderSplitMode {
  NONE = 'NONE',         // 不拆：一行 = 全订单量
  BY_SIZE = 'BY_SIZE',   // 按尺码：一行 → 生成合同时按矩阵尺码自动拆行
  BY_COLOR = 'BY_COLOR', // 按颜色：一行 → 按矩阵颜色自动拆行
  BY_BOTH = 'BY_BOTH',   // 颜色×尺码
  /**
   * 按色单行（2026-09-02，#122 daisy：「同一种料不同颜色会有不同供应商/单价」）：
   * 一行只代表矩阵里的**一个**颜色，采购量 = 该色件数 × 单耗 × (1+损耗)，供应商/单价按行填，
   * 生成合同时本行单独成一行（不同供应商自然分到不同合同）。同名多行须颜色互异，且不能与其它拆分方式混用。
   */
  PER_COLOR = 'PER_COLOR',
}
export const ORDER_SPLIT_MODES: string[] = Object.values(OrderSplitMode);
export const ORDER_SPLIT_MODE_LABEL: Record<string, string> = {
  NONE: '不拆', BY_SIZE: '按尺码', BY_COLOR: '按颜色', BY_BOTH: '颜色+尺码', PER_COLOR: '按色单行',
};

/** 矩阵一行的件数：新结构 qtys=各 PO 数量数组；旧平铺行 qty 单值 */
export function matrixRowPieces(r: any): number {
  return Array.isArray(r?.qtys) ? r.qtys.reduce((s: number, n: any) => s + (+n || 0), 0) : +r?.qty || 0;
}
/** 矩阵里出现过的颜色（去空去重，按录入顺序） */
export function matrixColorsOf(rows: any[]): string[] {
  const out: string[] = [];
  for (const r of rows ?? []) {
    const c = String(r?.color ?? '').trim();
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}
/** 某个颜色在矩阵里的件数（跨 PO、跨尺码合计）——按色单行的算量基数 */
export function colorPiecesOf(rows: any[], color: string): number {
  const want = String(color ?? '').trim();
  if (!want) return 0;
  return (rows ?? []).reduce((s: number, r: any) => s + (String(r?.color ?? '').trim() === want ? matrixRowPieces(r) : 0), 0);
}
/**
 * 按色单行的行级校验：颜色必须是矩阵里的颜色（下拉只给矩阵颜色，对不上说明矩阵改过），
 * 空颜色也不行——这行代表哪个色都不知道，算不出量。
 */
export function perColorRowErrors(rows: Array<{ color: string; mode: string }>, matrixColors: string[]): Array<{ rowNo: number; reason: string }> {
  const out: Array<{ rowNo: number; reason: string }> = [];
  rows.forEach((r, i) => {
    if ((r.mode ?? 'NONE') !== 'PER_COLOR') return;
    const c = String(r.color ?? '').trim();
    if (!c) out.push({ rowNo: i + 1, reason: '按色单行必须选一个颜色' });
    else if (!matrixColors.includes(c)) out.push({ rowNo: i + 1, reason: `颜色「${c}」不在数量搭配矩阵里` });
  });
  return out;
}

/**
 * 「从报价导入」在新建订单页要先静默建一张草稿订单的请求体（2026-09-02 巡查发现）。
 *
 * 【为什么要放在共享包】前端原来在页面里手写这个字面量，漏了后端 `CreateOrderDto` 里**必填**的
 * `qty_total`，于是新建页点「从报价导入」必然 400（生产 error_log #29：daisy 9-01 连点 3 次，
 * 只看到一句英文 `qty_total must not be less than 0`）。前端 mock 掉 create 的单测看不见 DTO 校验，
 * 所以把请求体挪到这里一份，由 api 侧的契约用例拿真 DTO 校验它——两边再漂移就会当场变红。
 *
 * `qty_total: 0`：草稿此刻还没有件数，件数由尺码矩阵回填（与「报价转合同自动建订单」同口径）。
 */
export function draftOrderFromQuotePayload(q: { quote_id: number; customer_id?: number; style_no?: string }) {
  return {
    quote_id: q.quote_id,
    customer_id: q.customer_id,
    style_no: q.style_no || undefined,
    qty_total: 0,
  };
}

export enum ContractType {
  MATERIAL = 'MATERIAL',
  PROCESS = 'PROCESS',
  SUPPLEMENT = 'SUPPLEMENT',
}

export enum ContractPortalStatus {
  DRAFT = 'DRAFT',
  PUSHED = 'PUSHED',
  STAMPED = 'STAMPED',
  SHIPPING = 'SHIPPING',
  RECONCILED = 'RECONCILED',
  COMPLETED = 'COMPLETED', // 已完成（供应商宣布发货完成 + 开票后闭环，门户C3/E2）
}

export enum ReconcileType {
  CONTRACT = 'CONTRACT',
  NO_CONTRACT = 'NO_CONTRACT',
  LABOR = 'LABOR', // 样衣打样工时对账（版师/打样间，多款合并；独立于供应商对账）
}

// 无合同空白对账单子类型（补充确认v1.1：费用/现金无票 共用一张空白对账单，用类型区分）
export enum ReconcileSubType {
  EXPENSE = 'EXPENSE',                 // 费用
  CASH_NO_INVOICE = 'CASH_NO_INVOICE', // 现金无票
  /**
   * @deprecated 2026-08-22 停用：系统里「预付款」有两套且互不相通——
   * 付款管理的预付款有余额、能在付款申请里冲抵；而这里的只是一张对账单，
   * **冲抵时根本算不进余额**（`getAvailablePrepayBalance` 只读 prepayment 表），
   * 业务却会以为能抵。已拍板只保留「付款管理 → 预付款管理」那条路。
   * 枚举值保留**仅为显示历史数据**，新建时不再可选（见 RECONCILE_SUBTYPE_OPTIONS）。
   */
  PREPAY = 'PREPAY',
}

export const RECONCILE_SUBTYPE_LABEL: Record<ReconcileSubType, string> = {
  [ReconcileSubType.EXPENSE]: '费用',
  [ReconcileSubType.CASH_NO_INVOICE]: '现金无票',
  [ReconcileSubType.PREPAY]: '预付款（已停用）',
};

/** 新建时可选的子类型：PREPAY 已停用，不在此列（前端下拉与后端校验共用这一份） */
export const RECONCILE_SUBTYPE_OPTIONS: ReconcileSubType[] = [
  ReconcileSubType.EXPENSE,
  ReconcileSubType.CASH_NO_INVOICE,
];

export enum PaymentApprovalStatus {
  DRAFT = 'DRAFT',
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  PAID = 'PAID',
  VOIDED = 'VOIDED',
}

// 金额阈值审批（报价/订单/合同金额超阈值需主管审批，阈值可配；设计稿 样衣确认清单·审批矩阵 rec:0）
export enum ApprovalStatus {
  NONE = 'NONE',         // 未触发审批（金额未超阈值或阈值未配）
  PENDING = 'PENDING',   // 超阈值，待主管审批
  APPROVED = 'APPROVED', // 主管已审批，放行
}

// 阈值配置键（存于 sys_config）
export const APPROVAL_THRESHOLD_KEYS = {
  QUOTE: 'approval.quote.threshold',
  ORDER: 'approval.order.threshold',
  CONTRACT: 'approval.contract.threshold',
} as const;

export enum SettlementStatus {
  DRAFT = 'DRAFT',
  CONFIRMED = 'CONFIRMED',
}

// ---------- 工厂 / 厂商资料（基础资料设计稿 §1，35 字段 + 联系人子表） ----------
export interface FactoryContact {
  id?: number;
  name?: string;
  department?: string;
  title?: string;
  phone?: string;
  mobile?: string;
  email?: string;
  remark?: string;
  sortOrder?: number;
}

export interface Factory {
  id: number;
  factoryNo: string;             // 厂商编号 S001（自动生成、大写、唯一）
  type: FactoryType;             // 工厂类型（必填）
  canInvoice: boolean;           // 能否开票（默认是）
  name: string;                  // 厂商名称（必填、唯一）
  shortName?: string;
  contactName?: string;          // 主联系人（保存时自动取联系人子表首行）
  contactPhone?: string;         // 主联系电话（同上）
  province?: string;             // 所在省份
  city?: string;                 // 所在城市（随省份联动）
  address?: string;              // 详细地址
  businessScope?: string;        // 业务范围
  developDate?: string;          // 开发时间（默认今天）
  // 财务信息
  bankName?: string; bankAccount?: string; taxNo?: string; invoicePhone?: string; invoiceAddress?: string;
  // 财务信息(2)
  bankName2?: string; bankAccount2?: string; taxNo2?: string; invoicePhone2?: string; invoiceAddress2?: string;
  // 备注信息
  legalRep?: string;             // 法人代表
  registeredCapital?: number;    // 注册资金
  establishedDate?: string;      // 设立时间
  annualSales?: number;          // 年销售额
  representativeCustomers?: string; // 代表客户
  qualityCerts?: string;         // 质量证书
  remark?: string;
  lastTradeDate?: string;        // 最后交易日期（列表超期标红）
  status: 0 | 1;
  contacts?: FactoryContact[];
  createdAt: string;
}

export interface CreateFactoryDto {
  type: FactoryType;
  canInvoice?: boolean;
  name: string;
  shortName?: string;
  province?: string;
  city?: string;
  address?: string;
  businessScope?: string;
  developDate?: string;
  bankName?: string; bankAccount?: string; taxNo?: string; invoicePhone?: string; invoiceAddress?: string;
  bankName2?: string; bankAccount2?: string; taxNo2?: string; invoicePhone2?: string; invoiceAddress2?: string;
  legalRep?: string;
  registeredCapital?: number;
  establishedDate?: string;
  annualSales?: number;
  representativeCustomers?: string;
  qualityCerts?: string;
  remark?: string;
  contacts?: FactoryContact[];
}

// ---------- 客户资料（基础资料设计稿 §2，机密单据，47 字段 + 联系人/开户银行/快件三子表） ----------
export interface CustomerContact {
  id?: number;
  name?: string;
  department?: string;
  gender?: string;      // M(男)/F(女)
  title?: string;
  phone?: string;
  mobile?: string;
  mobile1?: string;
  mobile2?: string;
  email?: string;
  remark?: string;
  sortOrder?: number;
}

export interface CustomerBank {
  id?: number;
  accountName?: string; // 开户名称（自动=客户名称）
  bankName?: string;
  bankAccount?: string;
  bankAddress?: string;
  currency?: string;
  swiftCode?: string;
  remark?: string;
  sortOrder?: number;
}

export interface CustomerExpress {
  id?: number;
  company?: string;     // 快件公司（来自工厂资料）
  account?: string;
  payMethod?: string;   // 到付 / 预付
  remark?: string;
  sortOrder?: number;
}

export interface Customer {
  id: number;
  customerNo: string;              // 客户编号 CN001（自动生成、唯一）
  name: string;                    // 客户名称（唯一）
  type: CustomerType;              // 客户类型（必填）中间商/最终买家
  relatedMiddleman?: string;       // 关联中间商（type=BUYER 时显示必填；存中间商客户ID逗号串）
  tradeCountry?: string;           // 贸易国别
  countryRegion?: string;          // 国家区域（随贸易国别自动带出）
  city?: string;
  homepage?: string;
  address?: string;
  priceTerms?: string;             // 价格条款（字典）
  settlementMethod?: string;       // 结汇方式（字典）
  grade?: CustomerGrade;           // 信用等级（字典 A/B/C）
  cooperationLevel?: string;       // 合作等级（字典）
  customerSource?: string;         // 客户来源（字典）
  paymentDays?: number;            // 付款期限（天）
  businessScope?: string;
  salesperson?: string;            // 外销员（默认当前登录人）
  developDate?: string;
  spare1?: string; spare2?: string; spare3?: string;
  deliveryAddress?: string;        // 收货地址
  frontMark?: string;              // 正面唛头
  sideMark?: string;               // 侧面唛头
  innerBoxText?: string;           // 内盒文字
  customerRemark?: string;         // 客户备注
  currency?: string;               // 主结算币种（下游报价/订单默认取值）
  status: 0 | 1;
  contacts?: CustomerContact[];
  banks?: CustomerBank[];
  expresses?: CustomerExpress[];
  createdAt: string;
}

export interface CreateCustomerDto {
  name?: string;
  type: CustomerType;
  relatedMiddleman?: string;
  tradeCountry?: string;
  countryRegion?: string;
  city?: string;
  homepage?: string;
  address?: string;
  priceTerms?: string;
  settlementMethod?: string;
  grade?: CustomerGrade;
  cooperationLevel?: string;
  customerSource?: string;
  paymentDays?: number;
  businessScope?: string;
  salesperson?: string;
  developDate?: string;
  spare1?: string; spare2?: string; spare3?: string;
  deliveryAddress?: string;
  frontMark?: string;
  sideMark?: string;
  innerBoxText?: string;
  customerRemark?: string;
  currency?: string;
  contacts?: CustomerContact[];
  banks?: CustomerBank[];
  expresses?: CustomerExpress[];
}

// ---------- 样衣（样衣设计稿：14 主字段 + 材料明细子表 + 寄样跟踪） ----------
export interface SampleMaterial {
  id?: number;
  sortOrder?: number;
  arrangeDate?: string;   // 安排日期
  itemName?: string;      // 品名（每款单独录入，不从面料库选）
  width?: string;         // 门幅
  colors?: string;        // 颜色（动态多列，逗号分隔）
  part?: string;          // 部位
  composition?: string;   // 成份
  codeBand?: string;      // 码带
  zipperLength?: string;  // 拉链长度（版师填）
  puller?: string;        // 拉头
  unit?: string;          // 计量单位
  qty?: number;           // 数量
  size?: string;          // 尺寸(长×宽)
  refPrice?: number;      // 参考价格
  actualUsage?: number;   // 实际耗用（版师填）
  supplierId?: number;    // 供应商编号（工厂资料）
  supplierName?: string;  // 供应商名称（自动带出）
  image?: string;         // 图片
  remark?: string;
}

export interface SampleGarment {
  id: number;
  sampleNo: string;                // S-YYYYMMDD-序号
  categories?: string;             // 样衣类别（7 类多选，逗号分隔）
  middlemanId?: number;            // 中间商编号（客户资料·中间商）
  middlemanName?: string;          // 中间商名称（自动带出）
  styleNo: string;                 // 客户款号（必填，业务直接录入）
  buyerId?: number;                // 关联最终买家
  buyerName?: string;
  buyerNo?: string;                // 关联最终买家编号（自动带出）
  patternmakerId?: number;         // 制版师
  patternmakerName?: string;
  maker?: string;                  // 制单人员（默认当前登录人）
  makeDate?: string;               // 制单日期（今天）
  shipSampleDate?: string;         // 寄样日期
  recipient?: string;              // 收件人
  fileLocation?: string;           // 文件位置
  garmentRemark?: string;          // 成衣备注
  image1?: string; image2?: string; image3?: string;
  // 寄样跟踪
  materialShipNo?: string;         // 材料寄出单号（触发推送版师）
  materialShipDate?: string;       // 材料寄出日期（自动）
  returnNo?: string;               // 寄回快递单号（版师填）
  returnDate?: string;             // 寄回日期（自动）
  pieceCount?: number;             // 件数（版师填）
  laborUnitPrice?: number;         // 版师工时单价 CNY（版师填）
  laborAmount?: number;            // 工时金额 CNY = 件数 × 单价
  status: SampleStatus;
  customerId?: number;             // 兼容：主客户（=中间商）
  version: number;
  createdBy: number;
  createdAt: string;
  materials?: SampleMaterial[];
}

export interface CreateSampleDto {
  categories?: string;
  middlemanId?: number;
  customerId?: number;
  styleNo: string;
  buyerId?: number;
  patternmakerId?: number;
  maker?: string;
  shipSampleDate?: string;
  recipient?: string;
  fileLocation?: string;
  garmentRemark?: string;
  image1?: string; image2?: string; image3?: string;
  materials?: SampleMaterial[];
}

export interface SampleVersion {
  id: number;
  sampleId: number;
  version: number;
  action: string;
  operatorId: number;
  operatorName?: string;
  remark?: string;
  createdAt: string;
}

// ---------- 客户报价（设计稿：18 主字段 + 报价明细/费用明细双子表 + 报价合计3字段） ----------
// 报价明细（从样衣导入）12 字段
export interface QuotationItem {
  id?: number;
  sortOrder?: number;
  part?: string;          // 部位
  itemName: string;       // 品名（必填）
  width?: string;         // 门幅
  color?: string;         // 颜色
  supplier?: string;      // 供应商（PDF 默认隐藏）
  unit?: string;          // 计量单位
  quoteUsage?: number;    // 报价耗用（从样衣实际耗用带入，可改，独立快照）
  rmbPrice?: number;      // 人民币单价
  usdPrice?: number;      // 美金单价（自动=人民币单价/汇率）
  lossRate?: number;      // 损耗%（默认 3）
  lossAmount?: number;    // 含损金额（自动=人民币单价×报价耗用×(1+损耗)）
  remark?: string;
}

// 费用明细 4 字段
export interface QuotationFee {
  id?: number;
  sortOrder?: number;
  feeName: string;        // 费用名称
  rmbPrice?: number;      // 人民币单价
  usdPrice?: number;      // 美金单价（自动=人民币单价/汇率）
  quoteUsage?: number;    // 报价耗用（默认 1）
}

export interface Quotation {
  id: number;
  quoteNo: string;                 // Q-YYYYMMDD-序号
  inquiryDate?: string;            // 询价日期（默认今天）
  sampleId?: number;               // 关联样衣
  sampleNo?: string;
  middlemanId: number;             // 中间商（客户资料）
  middlemanName?: string;          // 自动带出
  buyerId?: number;                // 最终买家
  buyerName?: string;
  buyerNo?: string;                // 自动带出
  styleNo?: string;                // 客户款号
  middlemanContact?: string;       // 中间商联系人
  settlementCategory?: string;     // 结算类别（自动）
  currency: string;                // 外销币种（默认 USD）
  exchangeRate?: number;           // 汇率（>0）
  tradeCountry?: string;           // 贸易国别
  settlementMethod?: string;       // 结汇方式
  priceTerms?: string;             // 价格条款
  salesperson?: string;            // 外销员（默认当前登录人）
  profitRate?: number;             // 利润率%
  quoteQty?: number;               // 报价数量
  image1?: string; image2?: string;
  rmbTotal?: number;               // 报价人民币价格（含利润率，自动）
  usdTotal?: number;               // 报价美元价格（自动）
  totalRemark?: string;            // 备注说明
  customerId?: number;             // 兼容：主客户(=中间商)
  status: QuoteStatus;
  items?: QuotationItem[];
  fees?: QuotationFee[];
  createdAt: string;
}

// ---------- 合同 ----------
export interface ContractMaterial {
  id?: number;
  sortOrder: number;
  itemName: string;
  spec?: string;
  unit?: string;
  unitPrice: number;
  qty: number;
  amount: number;
  remark?: string;
}

export interface Contract {
  id: number;
  contractNo: string;
  type: ContractType;
  parentId?: number;
  factoryId: number;
  factoryName?: string;
  orderId: number;
  orderNo?: string;
  totalAmount: number;
  currency: string;
  depositRatio: number;
  midRatio: number;
  finalRatio: number;
  lastShipDate?: string;
  accountPeriodDays: number;
  dueDate?: string;
  portalStatus: ContractPortalStatus;
  pushedAt?: string;
  stampedAt?: string;
  snapshotJson?: Record<string, unknown>;
  materials: ContractMaterial[];
  createdAt: string;
}

// ---------- 对账/付款 ----------
export interface Reconciliation {
  id: number;
  reconcileNo: string;
  type: ReconcileType;
  contractId?: number;
  factoryId: number;
  factoryName?: string;
  totalAmount: number;
  taxRate?: number;
  invoiceNo?: string;
  invoiceAmount?: number;
  invoiceDiff?: number;
  hasInvoice: boolean;
  status: 'DRAFT' | 'CONFIRMED' | 'PAID';
  createdAt: string;
}

export interface PaymentRequest {
  id: number;
  prNo: string;
  type: ReconcileType;
  reconcileId?: number;
  factoryId: number;
  amount: number;
  prepayOffset: number;
  actualPay?: number;
  slipUrl?: string;
  approvalStatus: PaymentApprovalStatus;
  submittedAt?: string;
  approvedAt?: string;
  rejectReason?: string;
  createdAt: string;
}

// ---------- 结算 ----------
export interface SettlementProfit {
  grossProfit: number;        // 毛利=结算金额−总货款不含税
  grossMargin?: number;       // 毛利率%
  financeFee: number;         // 财务及管理费=结算金额×7%
  taxRefund: number;          // 出口退税
  netProfit: number;          // 净利(含退税)=净利+退税
  netProfitExRefund: number;  // 净利(不含退税)=毛利−期间费用−财务费7%
}

export type SettlementScope = 'SINGLE' | 'CROSS_COMPANY';

export interface Settlement {
  id: number;
  jsNo: string;               // 结算单号
  settlement_scope?: SettlementScope; // SINGLE 单主体 / CROSS_COMPANY 跨公司合并
  cost_company_id?: number | null;    // 跨公司合并的成本主体
  orderId: number;
  styleNo?: string;           // 款号
  orderNo?: string;
  shippedQty: number;         // 出货件数（船务）
  currency: string;
  exchangeRate?: number;      // 结算汇率
  // 成本明细（对账付款汇总）
  goodsAmountTax: number;     // 总货款(含税)
  goodsAmountExtax: number;   // 总货款(不含税)
  costPerUnitTax?: number;    // 成本单价(含税)
  costPerUnitExtax?: number;  // 成本单价(不含税)
  // 财务收汇
  invoiceAmountUsd: number;   // 发票金额(USD)
  receiptUsd: number;         // 实际收汇金额(USD)
  usdUnitPrice?: number;      // 美金单价=发票金额÷出货件数
  // 期间费用（进净利扣减）
  freightFee: number;         // 运杂费
  expressFee: number;         // 快邮费
  sampleFee: number;          // 打样费
  otherFee: number;           // 其它费用
  // 毛利对比
  settleAmount: number;       // 结算金额(RMB)=实际收汇×结算汇率
  breakevenRateTax?: number;  // 保本汇率(含税)
  breakevenRateExtax?: number;// 保本汇率(不含税)
  profit: SettlementProfit;
  status: SettlementStatus;
  confirmedAt?: string;
  createdAt: string;
}

// ---------- 门户步骤 ----------
export interface PortalContractStep {
  step: 1 | 2 | 3 | 4;
  label: string;
  status: 'done' | 'active' | 'locked';
  completedAt?: string;
}

// ---------- 材料拆分行的重复判定（#120 事故防线，前后端共用这一份） ----------
/**
 * 「同名材料多行 + 标了拆分」什么时候是事故、什么时候是正当用法（2026-09-02 审计定型）：
 *
 * 【事故形态·订单73】同一整单耗用被按颜色誊成多行（米白一行、咖色一行，net_usage 相同），
 * 每行生成合同时都把整张矩阵拆一遍 → 行数×色数翻倍，多签过 20.2 万。特征：颜色非空且互异，
 * 或部位相同/为空（誊行的人不会改部位）。
 *
 * 【正当形态·订单42】同一种面料按【部位】分摊净耗（前胸后背 0.83 / 大袖 0.35 / 前下片 0.31），
 * 每行各自按矩阵分色在数学上完全正确、不翻倍。特征：各行部位互异且非空、颜色全空。
 *
 * 规则：同名且任一行拆分时——各行部位互异非空 且 颜色全空 → 放行；否则拦。
 * 拦截必须做在「生成合同」的后端入口（钱的最后一道门，覆盖存量脏数据/复制订单/API 直写），
 * 前端保存拦截只是第一道提示。
 */
export interface SplitDupRow { name: string; part: string; color: string; mode: string }
export interface SplitDupConflict { name: string; rowNos: number[]; reason: string }

export function findSplitDupConflicts(rows: SplitDupRow[]): SplitDupConflict[] {
  const byName = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const name = (r.name ?? '').trim();
    if (!name) return;
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name)!.push(i);
  });
  const out: SplitDupConflict[] = [];
  for (const [name, idxs] of byName) {
    if (idxs.length < 2) continue;
    if (!idxs.some((i) => (rows[i].mode ?? 'NONE') !== 'NONE')) continue;   // 全不拆：一料两部位正常
    const parts = idxs.map((i) => (rows[i].part ?? '').trim());
    const colors = idxs.map((i) => (rows[i].color ?? '').trim());
    // 按色单行（PER_COLOR）：同名多行正是它的用法——但必须全是按色单行，且一色一行
    const perColorCount = idxs.filter((i) => rows[i].mode === 'PER_COLOR').length;
    if (perColorCount > 0) {
      if (perColorCount !== idxs.length) {
        out.push({ name, rowNos: idxs.map((i) => i + 1), reason: '「按色单行」不能与其它拆分方式混用——同名的行要么都按色单行，要么都不是' });
      } else if (colors.some((c) => !c) || new Set(colors).size !== colors.length) {
        out.push({ name, rowNos: idxs.map((i) => i + 1), reason: '按色单行要一色一行：每行选一个颜色，且颜色不能重复' });
      }
      continue;
    }
    const partsDistinctNonEmpty = parts.every(Boolean) && new Set(parts).size === parts.length;
    const colorsAllEmpty = colors.every((c) => !c);
    if (partsDistinctNonEmpty && colorsAllEmpty) continue;                  // 订单42：按部位分摊，放行
    out.push({
      name,
      rowNos: idxs.map((i) => i + 1),
      reason: colorsAllEmpty
        ? '各行部位相同或为空——看起来是同一份耗用誊了多行'
        : (new Set(colors.filter(Boolean)).size > 1
          ? '各行填了不同颜色——拆分料的颜色由矩阵自动分，一色一行会按行数翻倍'
          : '各行颜色相同——看起来是同一份耗用誊了多行'),
    });
  }
  return out;
}

// ===== 上传文件大小上限（2026-09-30 #164 Helen：「订单管理里不能上传PDF附件」）=====
// 真因是 PDF 超过上限被拒（生产 9-30 订单 134 连续 4 次 413），页面只弹「网络错误 / 上传失败」，看不出是文件太大。
// 后端 multer、后台与门户的上传前检查共用这一个数；nginx client_max_body_size 比它大 10M 给表单包头留余量，
// 要调上限得三处一起改（这里、infra/nginx.conf、服务器 /etc/nginx/conf.d/i9.conf——发版脚本不覆盖 nginx 配置）。
// 10-01 老板拍板从 20MB 提到 100MB（Helen 的客户 PDF 超过 25MB）；前端上传超时同步放到 10 分钟。
export const UPLOAD_MAX_MB = 100;
export const UPLOAD_MAX_BYTES = UPLOAD_MAX_MB * 1024 * 1024;

/** 附件地址由上传接口生成，多份在单据上以逗号分隔。历史单据可只有一个地址。 */
export function attachmentUrls(value?: string | null): string[] {
  return (value ?? '').split(',').map(url => url.trim()).filter(Boolean);
}

export interface PurchaseInvoicePart {
  invoice_no: string;
  invoice_amount: number;
  invoice_url?: string | null;
}
/** 超限提示：说清哪个文件、多大、上限多少、怎么办（上传前就拦，不发请求） */
export function uploadOversizeMsg(name: string | undefined, size: number): string {
  return `「${name || '文件'}」有 ${(size / 1024 / 1024).toFixed(1)} MB，超过 ${UPLOAD_MAX_MB} MB 的上限，没有上传。请压缩后再传，或拆成几个文件。`;
}
/** 服务器回 413（文件太大）时的提示；拦截器与各上传处用同一句，提示去重后只弹一次 */
export const UPLOAD_413_MSG = `文件超过 ${UPLOAD_MAX_MB} MB 的上限，没有上传。请压缩后再传，或拆成几个文件。`;
export * from './cost-sheet';

/** 发票预付款与银行结汇的金额保留到分。两个因子均最多四位小数，避免 1.005 的二进制舍入误差。 */
export function invoiceMoneyProduct(first: number, second: number, percent = false): number {
  const scaled = (value: number) => BigInt(Math.round(Number(value) * 10000));
  const divisor = BigInt(percent ? 100000000 : 1000000);
  return Number((scaled(first) * scaled(second) + divisor / BigInt(2)) / divisor) / 100;
}

export * from './invoice-fees';
export * from './tax-declaration';

export type * from './invoice-check';
export * from './finance';
