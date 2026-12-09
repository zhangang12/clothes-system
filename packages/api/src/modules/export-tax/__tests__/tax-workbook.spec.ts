import { TAX_DECLARATION_COLUMNS as columns, type TaxSourceValues } from '@i9/types';
import { parseTaxGrid } from '../tax-workbook';
import { planTaxImport } from '../export-tax.service';
import type { TaxDeclaration } from '../tax-declaration.entity';

const first = '000000000000001000001';
const second = '000000000000001000002';
function values(no: string): string[] {
  const cells: Partial<TaxSourceValues> = { 出口货物报关单号: no, 出口合同号: 'TEST-123-01', 出口日期: '2026-12-01',
    数据类型: '可使用', 海关商品代码: '0000123456', 成交数量: '1.00000', 成交货币: 'CNY', 人民币离岸价: '72.30' };
  return columns.map(col => cells[col] || '');
}
const filename = '税务报关单_20261208.xls';
describe('税务报关明细导入', () => {
  it('按表头读取并保留前导零、商品项号、原币和精度', () => {
    const rows = [Array.from(columns), values(first), values(second)].map(row => row.reverse());
    const result = parseTaxGrid([[], ...rows], filename);
    expect(result.fileDate).toBe('2026-12-08');
    expect(result.records.map(r => r.values.出口货物报关单号)).toEqual([first, second]);
    expect(result.records[0]).toMatchObject({ row: 3, values: { 海关商品代码: '0000123456', 成交数量: '1.00000', 成交货币: 'CNY' } });
  });

  it('完全相同的表内重复行合并，冲突列出两个原表行号', () => {
    expect(parseTaxGrid([[...columns], values(first), values(first)], filename).duplicateRows).toBe(1);
    const changed = values(first); changed[columns.indexOf('数据类型')] = '已使用';
    expect(() => parseTaxGrid([[...columns], values(first), changed], filename)).toThrow(/第 3 行与第 2 行/);
  });

  it('缺列、失真的长编号和无效日期均拦截', () => {
    expect(() => parseTaxGrid([columns.slice(0, 18), values(first)], filename)).toThrow('缺少');
    expect(() => parseTaxGrid([[...columns], [Number(first), ...values(first).slice(1)]], filename)).toThrow('21 位文本');
    const badDay = values(first); badDay[2] = '2026-02-30';
    expect(() => parseTaxGrid([[...columns], badDay], filename)).toThrow('出口日期无效');
  });

  it('重导「可使用 → 已使用」在预览里返回 statusChanges（前端浅绿高亮 / 状态已同步）', () => {
    const book = parseTaxGrid([[...columns], values(first), values(second)], filename);
    const used = { ...book.records[0].values, 数据类型: '已使用' } as TaxSourceValues;
    const previous = { source_values: used, file_date: null } as TaxDeclaration;
    const preview = planTaxImport(book, 1, new Map([[first, previous]]));
    expect(preview.statusChanges).toEqual([{ declarationNo: first, contractNo: 'TEST-123-01', before: '已使用', after: '可使用' }]);
  });

  it('更新预览显示具体字段，按下载日保护较新记录，预览只用于所选公司', () => {
    const book = parseTaxGrid([[...columns], values(first)], filename);
    const empty = new Map<string, TaxDeclaration>();
    expect(planTaxImport(book, 1, empty).token).not.toBe(planTaxImport(book, 2, empty).token);
    const previous = { source_values: { ...book.records[0].values, 数据类型: '已使用' }, file_date: '2026-12-09' } as TaxDeclaration;
    const existing = new Map([[first, previous]]);
    expect(planTaxImport(book, 1, existing).counts.older).toBe(1);
    previous.file_date = '2026-12-07';
    expect(planTaxImport(book, 1, existing).lines[0]).toMatchObject({ action: 'update', changes: [{ field: '数据类型', before: '已使用', after: '可使用' }] });
    previous.source_values = book.records[0].values;
    expect(planTaxImport(book, 1, existing).counts.unchanged).toBe(1);
  });
});
