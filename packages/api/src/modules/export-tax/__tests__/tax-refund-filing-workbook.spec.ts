import type { Cell } from '../tax-workbook';
import {
  pairRefundFiling, parseRefundExportGrid, parseRefundPurchaseGrid,
} from '../tax-refund-filing-workbook';

const PURCHASE_HEADER: Cell[] = [
  '序号', '关联号', '税种', '凭证种类', '进货凭证号', '供货方纳税人\n识别号', '开票日期',
  '出口商品\n代码', '商品名称', '计量\n单位', '数量', '计税金额', '征税率\n（%）', '退税率\n（%）', '可退税额', '备注',
];
const EXPORT_HEADER: Cell[] = [
  '序号', '关联号', '出口发票号', '出口货物报关单号', '代理出口货物证明号', '出口日期',
  '出口商品\n代码', '出口商品名称', '计量单位', '出口数量', '美元离岸价', '申报商品代码', '退（免）税\n业务类型', '备注',
];

function purchaseRows(extra?: { company?: string; period?: string; batch?: string; declared?: string }): Cell[][] {
  const company = extra?.company ?? '南京达泰服装有限公司';
  const period = extra?.period ?? '2026年12月';
  const batch = extra?.batch ?? '002';
  const declared = extra?.declared ?? '170,919.78';
  return [
    ['外贸企业出口退税进货明细申报表'],
    ['纳税人识别号（统一社会信用代码）：91320102593536520X', null, null, null, null, null, `申报年月：${period}`, null, null, null, null, null, `申报批次：${batch}`],
    [`纳税人名称：${company}`],
    [`申报退税额：${declared}`],
    ['其中：增值税 ' + declared],
    PURCHASE_HEADER,
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'],
    ['00000001', '20261200200000001', '增值税', '增值税专用发票', '26322000010268210191', '91320707MAD2WKC75Y', '2026-12-07', '62105000', '用塑料等处理的其他纺', '件', '4,525.00000', '364,402.65', '13.0000', '13.0000', '47,372.34', ''],
    ['00000002', '20261200200000002', '增值税', '增值税专用发票', '26322000010266586906', '91320707MAD2WKC75Y', '2026-12-07', '62014010', '化纤制男式羽绒服', '件', '1,522.00000', '406,764.60', '13.0000', '13.0000', '52,879.40', ''],
    ['合计', '——', '——', '——', '——', '——', '——', '——', '——', '——', '', '', '——', '——', '', '——'],
    ['第1页/共2页'],
    // 第二页重复表头
    ['外贸企业出口退税进货明细申报表'],
    PURCHASE_HEADER,
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'],
    ['00000003', '20261200200000003', '增值税', '增值税专用发票', '26322000010267906981', '91320707MAD2WKC75Y', '2026-12-07', '62024010', '化纤制女式羽绒服', '件', '298.00000', '70,148.67', '13.0000', '13.0000', '9,119.33', ''],
    ['00000004', '20261200200000004', '增值税', '增值税专用发票', '26322000010269300766', '91320707MAD2WKC75Y', '2026-12-07', '62014090', '化纤制男式大衣、短大', '件', '2,952.00000', '284,750.44', '13.0000', '13.0000', '37,017.56', ''],
    ['00000005', '20261200200000005', '增值税', '增值税专用发票', '26322000010267906981', '91320707MAD2WKC75Y', '2026-12-07', '62024090', '化纤制女式大衣、短大', '件', '1,948.00000', '181,008.85', '13.0000', '13.0000', '24,531.15', ''],
    ['合计', '——', '——', '——', '——', '——', '——', '——', '——', '——', '11,245', '1,307,075.21', '——', '——', declared, '——'],
  ];
}

function exportRows(extra?: { company?: string; period?: string; batch?: string; dropLast?: boolean }): Cell[][] {
  const company = extra?.company ?? '南京达泰服装有限公司';
  const period = extra?.period ?? '2026年12月';
  const batch = extra?.batch ?? '002';
  const rows: Cell[][] = [
    ['外贸企业出口退税出口明细申报表'],
    ['纳税人识别号（统一社会信用代码）：91320102593536520X', null, null, null, null, `申报年月：${period}`, null, null, null, null, null, `申报批次：${batch}`],
    [`纳税人名称：${company}`],
    ['申报退税额：170,919.78'],
    EXPORT_HEADER,
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14'],
    ['00000001', '20261200200000001', 'S26DTX0108', '223120260005215996001', '', '2026-11-20', '62105000', '用塑料等处理的其他纺', '件', '4,525.00000', '61,856.75'],
    ['00000002', '20261200200000002', 'S26DTX0044', '223120260003162518001', '', '2026-07-26', '62014010', '化纤制男式羽绒服', '件', '1,522.00000', '67,942.08'],
    ['第1页/共2页'],
    EXPORT_HEADER,
    ['00000003', '20261200200000003', 'S26DTX0044', '223120260003162518002', '', '2026-07-26', '62024010', '化纤制女式羽绒服', '件', '298.00000', '11,681.60'],
    ['00000004', '20261200200000004', 'S26DTX0044', '223120260003162518003', '', '2026-07-26', '62014090', '化纤制男式大衣、短大', '件', '2,952.00000', '47,733.84'],
  ];
  if (!extra?.dropLast) {
    rows.push(['00000005', '20261200200000005', 'S26DTX0044', '223120260003162518004', '', '2026-07-26', '62024090', '化纤制女式大衣、短大', '件', '1,948.00000', '30,388.80']);
  }
  rows.push(['合计', '——', '——', '——', '——', '——', '——', '——', '——', '11,245', '219,603.07']);
  return rows;
}

describe('外贸企业出口退税申报表配对解析', () => {
  it('跨分页跳过重复表头与签章行，按关联号 1:1 关联并按出口合同号精确汇总', () => {
    const p = parseRefundPurchaseGrid(purchaseRows(), '进货明细.xlsx');
    const e = parseRefundExportGrid(exportRows(), '出口明细.xlsx');
    const paired = pairRefundFiling(p, e, { name: '南京达泰服装有限公司', taxNo: '91320102593536520X' });

    expect(paired.meta).toMatchObject({
      taxNo: '91320102593536520X',
      taxpayerName: '南京达泰服装有限公司',
      period: '2026年12月',
      batch: '002',
    });
    expect(paired.lineCount).toBe(5);
    expect(paired.totalAmount).toBe(170919.78);
    expect(paired.contracts).toEqual([
      expect.objectContaining({ contractNo: 'S26DTX0108', matchedAmount: 47372.34, lineCount: 1 }),
      expect.objectContaining({ contractNo: 'S26DTX0044', matchedAmount: 123547.44, lineCount: 4 }),
    ]);
  });

  it('防串公司：纳税人名称与当前公司不一致时拒绝配对', () => {
    const p = parseRefundPurchaseGrid(purchaseRows({ company: '江苏滔远体育户外用品有限公司' }), '进货.xlsx');
    const e = parseRefundExportGrid(exportRows({ company: '江苏滔远体育户外用品有限公司' }), '出口.xlsx');
    expect(() => pairRefundFiling(p, e, { name: '南京达泰服装有限公司', taxNo: null })).toThrow(/与当前所选公司主体/);
  });

  it('申报批次不一致或关联号缺失时给出明确报错', () => {
    const p = parseRefundPurchaseGrid(purchaseRows({ batch: '002' }), '进货.xlsx');
    const eWrongBatch = parseRefundExportGrid(exportRows({ batch: '003' }), '出口.xlsx');
    expect(() => pairRefundFiling(p, eWrongBatch)).toThrow(/申报批次不一致/);

    const eMissing = parseRefundExportGrid(exportRows({ dropLast: true }), '出口.xlsx');
    expect(() => pairRefundFiling(p, eMissing)).toThrow(/20261200200000005/);
  });
});
