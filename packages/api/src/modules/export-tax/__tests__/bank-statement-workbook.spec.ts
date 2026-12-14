import type { Cell } from '../tax-workbook';
import {
  fallbackBankSerialNo, isRefundRow, parseBankGrid, parseMoney, parseTxTime, planBankImport,
  refundTaxpayer, type BankImportContext, type BankParsedRow,
} from '../bank-statement-workbook';

// 基准：南京银行交易明细（DuiZhangDan_01210120030012517_20261209174219052.xlsx）真实结构
const HEADERS = [
  '交易时间', '摘要', '借方发生额', '贷方发生额', '余额', '凭证序号', '营业机构号',
  '对方户名', '对方账号', '对方银行', '流水号', '备注信息',
];
type Row = Record<string, Cell>;
function line(overrides: Row = {}): Cell[] {
  const merged: Row = {
    交易时间: '2026-12-01 18:38:52', 摘要: '超网跨行转账', 借方发生额: '10,000.00', 贷方发生额: '',
    余额: '145,705.34', 凭证序号: '87170604', 营业机构号: '0121', 对方户名: '宿迁满运软件科技有限公司',
    对方账号: '764601808013162220156635', 对方银行: '中国光大银行', 流水号: '0121C2346426', 备注信息: '运费',
    ...overrides,
  };
  return HEADERS.map(header => (header in merged ? merged[header] : null));
}
const REFUND = line({
  交易时间: '2026-12-09 16:15:04', 摘要: '普通汇兑', 借方发生额: '', 贷方发生额: '20,424.96',
  余额: '142,047.51', 凭证序号: '', 对方户名: '待报解预算收入', 对方账号: '100200000003278001',
  对方银行: '中华人民共和国国家金库南京市中心支库', 流水号: '0121G2991097',
  备注信息: '电子退库[纳税人编码=10113201000049958565纳税人名称=南京达泰服装有限公司]',
});
const GOODS = line({
  交易时间: '2026-12-09 15:26:52', 摘要: '超网跨行转账', 借方发生额: '300,000.00', 贷方发生额: '',
  对方户名: '连云港东格服装有限公司', 流水号: '0121G2751248', 备注信息: '货款',
});
const CREDIT_GOODS = line({
  交易时间: '2026-12-09 15:22:04', 摘要: '城商汇兑', 借方发生额: '', 贷方发生额: '400,000.00',
  对方户名: '南京非梧国际贸易有限公司', 对方银行: '宁波银行股份有限公司南京鼓楼支行',
  流水号: '0121G2729452', 备注信息: '借款',
});
const FOOTER = ['合计', null, '549,767.55', '536,109.72', null, null, null, null, null, null, null, null] as Cell[];
const TITLES: Cell[][] = [
  [null, null, null, '南京银行交易明细', null, null, null, null, null, null, null, null],
  [null, null, null, null, null, '查询时间:20261201-20261231', null, null, null, null, null, null],
];
const FILENAME = 'DuiZhangDan_01210120030012517_20261209174219052.xlsx';
const COMPANY = { name: '南京达泰服装有限公司', taxNo: '10113201000049958565' };

function context(overrides: Partial<BankImportContext> = {}): BankImportContext {
  return { companyId: 1, company: COMPANY, existing: [], ...overrides };
}
const parse = (rows: Cell[][] = [...TITLES, HEADERS, GOODS, CREDIT_GOODS, REFUND, FOOTER]) => parseBankGrid(rows, FILENAME);

describe('银行对账流水解析（§4.4）', () => {
  it('DuiZhangDan 真实结构：精准筛出 2026-12-09 贷方 20,424.96 电子退库，跳过货款/借款/借方支出', () => {
    const grid = parse();
    expect(grid.rows).toHaveLength(3);
    const plan = planBankImport(grid, context());
    expect(plan.counts).toEqual({ scanned: 3, refund: 1, add: 1, duplicate: 0, skippedNonRefund: 2 });
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({
      row: 6, txDate: '2026-12-09', txTime: '2026-12-09 16:15:04', creditAmount: 20424.96,
      bankSerialNo: '0121G2991097', counterpartyName: '待报解预算收入',
    });
    expect(plan.records[0].companyId).toBe(1);
    expect(plan.token).toMatch(/^[a-f0-9]{64}$/);
  });

  it('多银行表头别名：记账日期/收入金额/交易流水号/交易对手名称/对方开户行/交易摘要/附言', () => {
    const aliasHeaders = ['记账日期', '交易摘要', '收入金额', '交易流水号', '交易对手名称', '交易对手账号', '对方开户行', '附言'];
    const rows: Cell[][] = [
      aliasHeaders,
      ['2026-12-10', '普通汇兑', '20,424.96', 'SERIAL-1', '待报解预算收入', '100200000003278001', '中国人民银行南京分行', '电子退库 退税'],
      ['2026-12-11', '转账', '1,000.00', 'SERIAL-2', '某公司', '123', '工商银行', '货款'],
    ];
    const grid = parseBankGrid(rows, 'bank.xlsx');
    expect(grid.rows).toHaveLength(2);
    const plan = planBankImport(grid, {
      companyId: 1, company: { name: '任意公司', taxNo: null }, existing: [],
    });
    expect(plan.counts).toMatchObject({ scanned: 2, refund: 1, add: 1, skippedNonRefund: 1 });
    expect(plan.rows[0]).toMatchObject({ txDate: '2026-12-10', txTime: '2026-12-10 00:00:00', creditAmount: 20424.96 });
  });

  it('备注纳税人名称与当前公司不一致时拒绝导入（防串单）', () => {
    const other = line({
      交易时间: '2026-12-12 09:00:00', 借方发生额: '', 贷方发生额: '5,000.00', 流水号: 'S-OTHER',
      对方户名: '待报解预算收入', 对方银行: '中国人民银行南京分行', 备注信息: '电子退库[纳税人名称=南京非梧国际贸易有限公司]',
    });
    expect(() => planBankImport(parse([HEADERS, other]), context()))
      .toThrow('该银行退库流水归属「南京非梧国际贸易有限公司」，与当前所选公司主体不一致，请切换公司后再导入。');
    // 纳税人编码一致（名称写法不同）视为本司，放行
    const byTaxNo = line({
      交易时间: '2026-12-12 09:00:00', 借方发生额: '', 贷方发生额: '5,000.00', 流水号: 'S-TAX',
      对方户名: '待报解预算收入', 对方银行: '中国人民银行南京分行',
      备注信息: '电子退库[纳税人编码=10113201000049958565纳税人名称=名称写法不同]',
    });
    expect(planBankImport(parse([HEADERS, byTaxNo]), context()).counts.add).toBe(1);
  });

  it('无流水号时生成稳定 SHA256 指纹，重复导入幂等', () => {
    const noSerial = line({
      交易时间: '2026-12-09 16:15:04', 借方发生额: '', 贷方发生额: '20,424.96', 流水号: '',
      对方户名: '待报解预算收入', 对方银行: '中国人民银行南京分行',
      备注信息: '电子退库[纳税人名称=南京达泰服装有限公司]',
    });
    const first = planBankImport(parse([HEADERS, noSerial]), context());
    expect(first.records[0].bankSerialNo).toMatch(/^FP-[a-f0-9]{32}$/);
    const again = planBankImport(parse([HEADERS, noSerial]), context());
    expect(again.records[0].bankSerialNo).toBe(first.records[0].bankSerialNo);
    const repeat = planBankImport(parse([HEADERS, noSerial]), context({
      existing: [{ bank_serial_no: first.records[0].bankSerialNo }],
    }));
    expect(repeat.counts).toMatchObject({ refund: 1, add: 0, duplicate: 1 });
    expect(repeat.records).toHaveLength(0);
  });

  it('金额/时间清洗与退库识别辅助函数', () => {
    expect(parseMoney('20,424.96')).toBe(20424.96);
    expect(parseMoney('¥ 1,000.00')).toBe(1000);
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
    expect(parseTxTime('2026-12-09')).toEqual({ txTime: '2026-12-09 00:00:00', txDate: '2026-12-09' });
    expect(parseTxTime('2026/12/09 8:05')).toEqual({ txTime: '2026-12-09 08:05:00', txDate: '2026-12-09' });
    expect(parseTxTime('合计')).toBeNull();
    const refund = parse([HEADERS, REFUND]).rows[0];
    expect(isRefundRow(refund)).toBe(true);
    expect(isRefundRow(parse([HEADERS, GOODS]).rows[0])).toBe(false);
    expect(refundTaxpayer(refund)).toEqual({ name: '南京达泰服装有限公司', taxNo: '10113201000049958565' });
    expect(fallbackBankSerialNo({ txTime: '2026-12-09 16:15:04', creditAmount: 20424.96, counterpartyAccount: 'A', remark: 'R' }))
      .toMatch(/^FP-[a-f0-9]{32}$/);
    const parsedRow: BankParsedRow = refund;
    expect(parsedRow.sourceValues['贷方发生额']).toBe('20,424.96');
  });

  it('找不到银行表头时给出可读错误', () => {
    expect(() => parseBankGrid([['随便', '一张表']], FILENAME)).toThrow(/未找到银行对账单表头/);
  });

  it('表头含全角空格/换行/单位括号后缀（如「贷方发生额(元)」）仍能正常定位解析', () => {
    const messyHeaders = ['交易\u3000时间', '摘\n要', '借方发生额（元）', '贷方发生额(元)', '流水号', '对方户名', '对方银行', '备注信息'];
    const grid = parseBankGrid([
      messyHeaders,
      ['2026-12-11 16:10:04', '普通汇兑', '', '333,512.02', '0121H5412423', '待报解预算收入', '中华人民共和国国家金库南京市中心支库', '电子退库[纳税人名称=南京达泰服装有限公司]'],
    ], 'nanjing.xlsx');
    expect(grid.rows).toHaveLength(1);
    expect(grid.rows[0].creditAmount).toBe(333512.02);
    expect(isRefundRow(grid.rows[0])).toBe(true);
  });
});
