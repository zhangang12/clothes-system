import { BadRequestException } from '@nestjs/common';
import type { Cell } from '../tax-workbook';
import {
  extractContractNo, normalizeGoodsName, parseInvoiceDate, parseInvoiceGrid, parseMoney, parseTaxRate,
  planInvoiceImport, type InvoiceExistingLine, type InvoiceImportContext, type InvoicePlanRecord,
} from '../tax-invoice-workbook';

// 基准：电子税务局「全量发票查询导出结果」真实表头（S26DTX0107 两行数电进项专票）
const HEADERS = [
  '序号', '发票代码', '发票号码', '数电发票号码', '销方识别号', '销方名称', '购方识别号', '购买方名称',
  '开票日期', '税收分类编码', '特定业务类型', '货物或应税劳务名称', '规格型号', '单位', '数量', '单价',
  '金额', '税率', '税额', '价税合计', '发票来源', '发票票种', '发票状态', '是否正数发票', '发票风险等级',
  '开票人', '备注',
];

type Row = Record<string, Cell>;
const DEFAULTS: Row = {
  序号: '1', 发票代码: null, 发票号码: null, 数电发票号码: '26322000010192954636',
  销方识别号: '91320115MAKPWA2U6U', 销方名称: '江苏滔远体育户外用品有限公司',
  购方识别号: '91320102593536520X', 购买方名称: '南京达泰服装有限公司',
  开票日期: '2026-12-04 16:08:00', 税收分类编码: '1040201110000000000',
  货物或应税劳务名称: '*服装*女上衣', 单位: '件', 数量: '3300', 单价: '35.3982300884956',
  金额: 116814.16, 税率: '13%', 税额: 15185.84, 价税合计: 132000,
  发票状态: '正常', 是否正数发票: '是', 备注: 'S26DTX0107',
};
function row(overrides: Row = {}): Cell[] {
  const merged = { ...DEFAULTS, ...overrides };
  return HEADERS.map(header => (header in merged ? merged[header] : null));
}
const FEMALE = row();
const MALE = row({
  数电发票号码: '26322000010192954636', 货物或应税劳务名称: '*服装*男上衣', 税收分类编码: '1040201120000000000',
  数量: '1012', 单价: '39.8230088495575', 金额: 40300.88, 税额: 5239.12, 价税合计: 45540, 序号: '113',
});
const FILENAME = '全量发票查询导出结果.xlsx';
const COMPANY = { name: '南京达泰服装有限公司', taxNo: '91320102593536520X' };

function context(overrides: Partial<InvoiceImportContext> = {}): InvoiceImportContext {
  return {
    companyId: 1, company: COMPANY, refundRate: 13, knownContracts: ['S26DTX0107'], matchedContracts: [], existing: [],
    ...overrides,
  };
}
function stored(preview: InvoicePlanRecord, overrides: Partial<InvoiceExistingLine> = {}): InvoiceExistingLine {
  return {
    invoice_no: preview.invoiceNo, line_seq: preview.lineSeq, contract_no: preview.contractNo,
    match_source: preview.matchSource, invoice_status: preview.invoiceStatus,
    is_positive: preview.isPositive ? 1 : 0, issue_date: preview.issueDate,
    seller_name: preview.sellerName, seller_tax_no: preview.sellerTaxNo, buyer_tax_no: preview.buyerTaxNo,
    buyer_name: preview.buyerName, goods_name: preview.goodsName, unit: preview.unit,
    quantity: preview.quantity, unit_price: preview.unitPrice, amount: preview.amount,
    tax_rate: preview.taxRate, tax_amount: preview.taxAmount, total_amount: preview.totalAmount,
    remark: preview.remark, ...overrides,
  };
}
const parse = (rows: Cell[][] = [HEADERS, FEMALE, MALE]) => parseInvoiceGrid(rows, FILENAME);

describe('全量进项发票解析（§4.3）', () => {
  it('S26DTX0107 两行：20 位发票号不丢精度、品名归一化、备注抽出合同号、应退合计 20424.96', () => {
    const grid = parse();
    expect(grid.rows).toHaveLength(2);
    expect(grid.rows[0].invoiceNo).toBe('26322000010192954636');
    expect(grid.rows[0].lineSeq).toBe(1);
    expect(grid.rows[1].lineSeq).toBe(2); // 同发票第二行
    expect(grid.rows.map(item => item.goodsNameNorm)).toEqual(['女上衣', '男上衣']);
    expect(grid.rows[0].quantity).toBe(3300);
    expect(grid.rows[0].taxRate).toBe(13);

    const plan = planInvoiceImport(grid, context());
    expect(plan.kind).toBe('invoice');
    expect(plan.counts).toMatchObject({ total: 2, add: 2, update: 0, unchanged: 0, skippedOtherCompany: 0 });
    expect(plan.rows.map(item => item.contractNo)).toEqual(['S26DTX0107', 'S26DTX0107']);
    expect(plan.rows.map(item => item.matchSource)).toEqual(['AUTO_REMARK', 'AUTO_REMARK']);
    expect(plan.rows.map(item => item.refundableAmount)).toEqual([15185.84, 5239.12]);
    const refund = +plan.rows.reduce((sum, item) => sum + item.refundableAmount, 0).toFixed(2);
    expect(refund).toBe(20424.96);
    expect(plan.records).toHaveLength(2);
    expect(plan.autoMatched).toBe(2);
    expect(plan.pendingMatch).toBe(0);
    expect(plan.voidWarnings).toEqual([]);
  });

  it('购买方非当前公司自动过滤；整表非本司时报错', () => {
    const other = row({ 数电发票号码: '26322000010192954003', 购买方名称: '卓坚服饰科技有限公司', 购方识别号: '91320100MAE3BHN999' });
    const mixed = planInvoiceImport(parse([HEADERS, FEMALE, other]), context());
    expect(mixed.counts.skippedOtherCompany).toBe(1);
    expect(mixed.counts.total).toBe(2);
    expect(mixed.rows).toHaveLength(1);
    expect(() => planInvoiceImport(parse([HEADERS, other]), context()))
      .toThrow(/表中未找到当前公司作为购买方的进项发票/);
  });

  it('税率 13% 与 0.13 均解析为 13；千分位逗号金额正确；开票日期截为 YYYY-MM-DD', () => {
    expect(parseTaxRate('13%')).toBe(13);
    expect(parseTaxRate(0.13)).toBe(13);
    expect(parseTaxRate('免税')).toBe(0);
    expect(parseTaxRate('6%')).toBe(6);
    expect(parseMoney('¥1,168,814.16')).toBe(1168814.16);
    expect(parseMoney(' 20,424.96 ')).toBe(20424.96);
    expect(parseMoney('abc')).toBeNull();
    expect(parseInvoiceDate('2026/12/04')).toBe('2026-12-04');
    expect(parseInvoiceDate('2026-12-04 16:08:00')).toBe('2026-12-04');
    expect(normalizeGoodsName('*服装*女上衣')).toBe('女上衣');
    const percent = row({ 税率: '0.13', 金额: '116,814.16', 开票日期: '2026/12/04' });
    const parsed = parse([HEADERS, percent]);
    expect(parsed.rows[0]).toMatchObject({ taxRate: 13, amount: 116814.16, issueDate: '2026-12-04' });
  });

  it('20 位数电发票号码出现浮点/科学计数法时拒绝，绝不静默截断', () => {
    expect(() => parseIssue(row({ 数电发票号码: 26322000010192954636 as unknown as Cell })))
      .toThrow(/20 位文本/);
    expect(() => parse([HEADERS, row({ 数电发票号码: '2.6322E+19' })]))
      .toThrow(/20 位文本/);
  });

  it('红冲/作废/负数票不计入应退税额并生成 voidWarnings（已核销合同升级 HIGH）', () => {
    const voided = row({ 数电发票号码: '26322000010192959999', 发票状态: '作废', 序号: '3' });
    const negative = row({
      数电发票号码: '26322000010192954636', 是否正数发票: '否', 金额: -116814.16, 税额: -15185.84,
      价税合计: -132000, 数量: '-3300',
    });
    const plan = planInvoiceImport(parse([HEADERS, voided, negative]), context());
    expect(plan.rows.map(item => item.refundableAmount)).toEqual([0, 0]);
    expect(plan.voidWarnings.length).toBeGreaterThanOrEqual(2);
    expect(plan.voidWarnings.every(item => item.severity === 'NORMAL')).toBe(true);
    const high = planInvoiceImport(parse([HEADERS, voided, negative]), context({ matchedContracts: ['S26DTX0107'] }));
    expect(high.voidWarnings.some(item => item.severity === 'HIGH')).toBe(true);
  });

  it('重复导入幂等：已入库同内容行不再产生写操作', () => {
    const first = planInvoiceImport(parse(), context());
    const existing = first.rows.map(item => stored(item as InvoicePlanRecord));
    const second = planInvoiceImport(parse(), context({ existing }));
    expect(second.counts).toMatchObject({ add: 0, update: 0, unchanged: 2 });
    expect(second.records).toHaveLength(0);
  });

  it('已手工 MANUAL 绑定的行重导不被自动抽取覆盖', () => {
    const first = planInvoiceImport(parse(), context());
    const existing = first.rows.map(item => stored(item as InvoicePlanRecord, {
      contract_no: 'S26DTX0107-OLD', match_source: 'MANUAL',
    }));
    const plan = planInvoiceImport(parse(), context({ existing }));
    expect(plan.rows.map(item => item.contractNo)).toEqual(['S26DTX0107-OLD', 'S26DTX0107-OLD']);
    expect(plan.rows.map(item => item.matchSource)).toEqual(['MANUAL', 'MANUAL']);
    expect(plan.rows.every(item => item.existingContractNo === 'S26DTX0107-OLD')).toBe(true);
    expect(plan.counts.unchanged).toBe(2);
  });

  it('备注无合同号 → UNMATCHED；两个候选 → MULTI；兜底正则命中未知合同号', () => {
    expect(extractContractNo('普通备注', ['S26DTX0107'])).toMatchObject({ contractNo: null, matchSource: 'UNMATCHED' });
    expect(extractContractNo('出库S26DTX0107 与 S26DTX0108', ['S26DTX0107', 'S26DTX0108']))
      .toMatchObject({ contractNo: null, matchSource: 'MULTI' });
    expect(extractContractNo('备注 S26DTX0199', ['S26DTX0107']))
      .toMatchObject({ contractNo: 'S26DTX0199', matchSource: 'AUTO_REMARK' });
    const plan = planInvoiceImport(parse([HEADERS, row({ 备注: 'S26DTX0107 S26DTX0108' })]), context({
      knownContracts: ['S26DTX0107', 'S26DTX0108'],
    }));
    expect(plan.multiMatch).toBe(1);
    expect(plan.rows[0].contractNo).toBeNull();
  });

  it('缺列/无明细给出可读错误', () => {
    const noBuyer = HEADERS.filter(header => header !== '购买方名称');
    expect(() => parseInvoiceGrid([noBuyer, row()], FILENAME)).toThrow(/缺少「购买方名称」列/);
    expect(() => parseInvoiceGrid([HEADERS], FILENAME)).toThrow(/只有表头/);
    expect(() => parseInvoiceGrid([['随便', '一张表']], FILENAME)).toThrow(/未找到全量发票导出表的表头/);
  });
});

function parseIssue(cells: Cell[]) {
  return parseInvoiceGrid([HEADERS, cells], FILENAME);
}
