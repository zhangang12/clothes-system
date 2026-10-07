/**
 * #76 qiao「上传 PO-客人源文件（每个客人的 PO 版本都不相同）」：读客人 PO → 订单尺码表。
 * 两种摆法（一行一码 / 尺码横排）、南美客户的西语葡语表头、续行沿用上一行、按记住的表头文字找回挪了位置的列。
 */
import { describe, it, expect } from 'vitest';
import {
  autoDetect, applySaved, toSaved, parseLines, toMatrix, styleSummary, mappingProblems, colLetter, readPoWorkbook,
  type SheetMapping,
} from '../poImport';

// 一行一码（BDS 那种）：前面有抬头，表头在第 4 行；尾巴有合计行和整行合并的条款
const LONG: string[][] = [
  ['PURCHASE ORDER', '', '', '', '', '', ''],
  ['Supplier: DATEX', '', '', '', '', '', ''],
  [],
  ['PO No', 'Style Code', 'Style Name', 'Colour', 'Size', 'Qty', 'Unit Price'],
  ['6800164753', 'I27.230.03929', 'JACKET', 'BLACK', 'S', '100', '12.5'],
  ['6800164753', 'I27.230.03929', 'JACKET', 'BLACK', 'M', '1,200', '12.5'],
  ['6800164754', 'I27.230.03929', 'JACKET', 'BLACK', 'S', '50', '12.5'],
  ['6800164754', 'I27.230.04000', 'PANTS', 'NAVY', 'L', '30', '8'],
  ['6800164754', 'I27.230.04000', 'PANTS', 'NAVY', 'XL', '0', '8'],
  ['TOTAL', '', '', '', '', '1380', ''],
  ['NOTE: ALL GOODS MUST PASS AQL 2.5', 'NOTE: ALL GOODS MUST PASS AQL 2.5', 'NOTE: ALL GOODS MUST PASS AQL 2.5'],
];

// 尺码横排：S/M/L/XL 各一列，最后一列是合计
const WIDE: string[][] = [
  ['ORDEN DE COMPRA 4500123'],
  ['Modelo', 'Descripción', 'Cor', 'S', 'M', 'L', 'XL', 'Quantidade'],
  ['BB-1001', 'CAMISETA', 'PRETO', '10', '20', '', '5', '35'],
  ['', '', 'BRANCO', '1', '', '2', '', '3'],   // 款号空着：同一款的另一个颜色，续行
  ['BB-1002', 'SHORT', 'AZUL', '', '', '', '', '0'],
];

describe('#76 读客人 PO：自动认列', () => {
  it('一行一码：跳过抬头找到表头行，认出 PO 号/款号/款名/颜色/尺码/数量/单价', () => {
    const m = autoDetect(LONG)!;
    expect(m.layout).toBe('long');
    expect(m.headerRow).toBe(3);
    expect(m.cols).toEqual({ poNo: 0, style: 1, styleName: 2, color: 3, size: 4, qty: 5, price: 6 });
  });

  it('尺码横排 + 西语葡语表头：款号=Modelo、颜色=Cor、款名=Descripción；合计列不当件数', () => {
    const m = autoDetect(WIDE)!;
    expect(m.layout).toBe('wide');
    expect(m.headerRow).toBe(1);
    expect(m.cols).toMatchObject({ style: 0, styleName: 1, color: 2 });
    expect(m.cols.qty).toBeUndefined();
    expect(m.sizeCols).toEqual([3, 4, 5, 6]);
  });

  it('认不出：没有款号列、或横排只有一个像尺码的列头 → null，要人手工指定', () => {
    expect(autoDetect([['Item', 'Qty'], ['A', '1']])).toBeNull();
    expect(autoDetect([['Style', 'Colour', 'S', 'Remark'], ['A', 'B', '1', '']])).toBeNull();
    expect(mappingProblems(null)).toEqual(['没认出表头，请指定表头在第几行和各列']);
  });
});

describe('#76 读客人 PO：按列对应读明细', () => {
  it('一行一码：数量带千分位也认；0 件、合计行、整行条款都跳过并归类', () => {
    const { lines, skipped } = parseLines(LONG, autoDetect(LONG)!);
    expect(lines.map((l) => [l.poNo, l.style, l.color, l.size, l.qty, l.price, l.srcRow])).toEqual([
      ['6800164753', 'I27.230.03929', 'BLACK', 'S', 100, 12.5, 5],
      ['6800164753', 'I27.230.03929', 'BLACK', 'M', 1200, 12.5, 6],
      ['6800164754', 'I27.230.03929', 'BLACK', 'S', 50, 12.5, 7],
      ['6800164754', 'I27.230.04000', 'NAVY', 'L', 30, 8, 8],
    ]);
    const why = Object.fromEntries(skipped.map((s) => [s.reason, s.count]));
    expect(why).toEqual({ 数量不是正数: 1, 合计行: 1, '说明/条款行': 1 });
    expect(skipped.find((s) => s.reason === '数量不是正数')!.samples[0]).toContain('第 9 行');
  });

  it('尺码横排：每个有件数的尺码一行；款号空的续行沿用上一款（颜色用自己的）并计数；全是 0 的行归类说明', () => {
    const { lines, skipped, filledDown } = parseLines(WIDE, autoDetect(WIDE)!);
    expect(lines.map((l) => [l.style, l.styleName, l.color, l.size, l.qty])).toEqual([
      ['BB-1001', 'CAMISETA', 'PRETO', 'S', 10],
      ['BB-1001', 'CAMISETA', 'PRETO', 'M', 20],
      ['BB-1001', 'CAMISETA', 'PRETO', 'XL', 5],
      ['BB-1001', 'CAMISETA', 'BRANCO', 'S', 1],
      ['BB-1001', 'CAMISETA', 'BRANCO', 'L', 2],
    ]);
    expect(filledDown).toBe(1);
    expect(skipped).toEqual([{ reason: '这一行没有件数', count: 1, samples: ['第 5 行：BB-1002'] }]);
  });

  it('第一行就没有款号：没有上一行可沿用，归「款号为空」而不是瞎猜', () => {
    const rows = [['Style', 'Size', 'Qty'], ['', 'S', '5'], ['A1', 'M', '3']];
    const { lines, skipped } = parseLines(rows, autoDetect(rows)!);
    expect(lines.map((l) => [l.style, l.size, l.qty])).toEqual([['A1', 'M', 3]]);
    expect(skipped[0]).toMatchObject({ reason: '款号为空', count: 1 });
  });

  it('一行一码缺尺码：归「尺码为空」', () => {
    const rows = [['Style', 'Size', 'Qty'], ['A1', '', '5']];
    expect(parseLines(rows, autoDetect(rows)!).skipped[0]).toMatchObject({ reason: '尺码为空', count: 1 });
  });
});

describe('#76 按客户记住列对应', () => {
  it('记住的是表头文字；客人改版把表头往下挪两行、列换了顺序、大小写空格不同，照样找回', () => {
    const { saved, unsavable } = toSaved(LONG, autoDetect(LONG)!);
    expect(saved).toEqual({ layout: 'long', cols: { poNo: 'PO No', style: 'Style Code', styleName: 'Style Name', color: 'Colour', size: 'Size', qty: 'Qty', price: 'Unit Price' } });
    expect(unsavable).toEqual([]);
    const moved = [['NEW HEADER'], [], [], [], ['qty', 'SIZE', 'colour', '  style   code ', 'PO NO'], ['5', 'S', 'RED', 'Z9', 'P1']];
    const m = applySaved(moved, saved)!;
    expect(m).toMatchObject({ headerRow: 4, layout: 'long', cols: { qty: 0, size: 1, color: 2, style: 3, poNo: 4 } });
    expect(parseLines(moved, m).lines.map((l) => [l.poNo, l.style, l.color, l.size, l.qty])).toEqual([['P1', 'Z9', 'RED', 'S', 5]]);
  });

  it('横排记住尺码列头；新 PO 少了一个尺码也能找回其余的', () => {
    const { saved } = toSaved(WIDE, autoDetect(WIDE)!);
    expect(saved.layout).toBe('wide');
    expect(saved.sizeHeaders).toEqual(['S', 'M', 'L', 'XL']);
    const m = applySaved([['Modelo', 'Cor', 'M', 'L'], ['X1', 'AZUL', '4', '6']], saved)!;
    expect(m.sizeCols).toEqual([2, 3]);
    expect(parseLines([['Modelo', 'Cor', 'M', 'L'], ['X1', 'AZUL', '4', '6']], m).lines.map((l) => `${l.size}:${l.qty}`)).toEqual(['M:4', 'L:6']);
  });

  it('找不回必需的列（款号/尺码/数量，或横排一个尺码列都没有）→ null；没记过 → null', () => {
    const saved = { layout: 'long' as const, cols: { style: 'Style', size: 'Size', qty: 'Qty' } };
    expect(applySaved([['Style', 'Size', 'Pieces']], saved)).toBeNull();
    expect(applySaved([['Modelo', 'Cor']], { layout: 'wide', cols: { style: 'Modelo' }, sizeHeaders: ['S'] })).toBeNull();
    expect(applySaved([['Style']], null)).toBeNull();
  });

  it('手工指定到表头是空格子的列：记不住，列进 unsavable', () => {
    const rows = [['Style', '', 'Qty'], ['A', 'S', '1']];
    const m: SheetMapping = { headerRow: 0, layout: 'long', cols: { style: 0, size: 1, qty: 2 }, sizeCols: [] };
    const { saved, unsavable } = toSaved(rows, m);
    expect(unsavable).toEqual(['size']);
    expect(saved.cols).toEqual({ style: 'Style', qty: 'Qty' });
  });

  it('列对应缺什么用中文说', () => {
    expect(mappingProblems({ headerRow: 0, layout: 'long', cols: { style: 0 }, sizeCols: [] })).toEqual(['请指定「尺码」列', '请指定「数量」列']);
    expect(mappingProblems({ headerRow: 0, layout: 'wide', cols: {}, sizeCols: [] })).toEqual(['请指定「款号」列', '请勾选哪些列是尺码']);
    expect(mappingProblems({ headerRow: 0, layout: 'wide', cols: { style: 0 }, sizeCols: [1] })).toEqual([]);
  });
});

describe('#76 明细 → 订单尺码表', () => {
  const base = { styleName: '', article: '', price: 0, destination: '', srcRow: 1 };
  const L = (poNo: string, style: string, color: string, size: string, qty: number, extra: any = {}) => ({ ...base, poNo, style, color, size, qty, ...extra });

  it('一个 PO 一列（按出现顺序），一行 = 款·色·洗标号·尺码，件数对齐到各 PO；目的地取该 PO 第一个非空值', () => {
    const r = toMatrix([
      L('P1', 'A', 'BLK', 'S', 10), L('P2', 'A', 'BLK', 'S', 5, { destination: 'BRAZIL' }), L('P1', 'A', 'BLK', 'M', 7),
    ], { defaultPo: '' });
    expect(r.pos).toEqual([{ po_no: 'P1', destination: '', consignee: '' }, { po_no: 'P2', destination: 'BRAZIL', consignee: '' }]);
    expect(r.rows).toEqual([
      { style_no: 'A', color: 'BLK', article: '', size: 'S', qtys: [10, 5] },
      { style_no: 'A', color: 'BLK', article: '', size: 'M', qtys: [7, 0] },
    ]);
    expect(r.total).toBe(22);
    expect(r.dupMerged).toBe(0);
  });

  it('没有 PO 号的行用界面上填的 PO 号；同一格出现两次件数相加并记数；按款号筛选', () => {
    const lines = [L('', 'A', 'BLK', 'S', 10), L('', 'A', 'BLK', 'S', 3), L('', 'B', 'RED', 'M', 4)];
    const r = toMatrix(lines, { defaultPo: ' 4500123 ' });
    expect(r.pos.map((p) => p.po_no)).toEqual(['4500123']);
    expect(r.rows.map((x) => [x.style_no, x.size, x.qtys])).toEqual([['A', 'S', [13]], ['B', 'M', [4]]]);
    expect(r.dupMerged).toBe(1);
    const onlyB = toMatrix(lines, { defaultPo: 'X', styles: new Set(['B']) });
    expect(onlyB.rows.map((x) => x.style_no)).toEqual(['B']);
    expect(onlyB.total).toBe(4);
  });

  it('每款汇总：件数与出现过的单价（去重、0 不算）', () => {
    const s = styleSummary([L('P', 'A', 'B', 'S', 10, { price: 12.5, styleName: 'JK' }), L('P', 'A', 'B', 'M', 5, { price: 12 }), L('P', 'C', 'B', 'M', 1)]);
    expect(s).toEqual([{ style: 'A', styleName: 'JK', qty: 15, prices: [12, 12.5] }, { style: 'C', styleName: '', qty: 1, prices: [] }]);
  });

  it('列字母', () => {
    expect([0, 25, 26, 51, 52].map(colLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA']);
  });
});

describe('#76 读真实 xlsx', () => {
  it('每张表都留着（认不出列的也在）；空行保留成空数组，行号与 Excel 一致；合并单元格每格都读到；公式取结果', async () => {
    const ExcelJS = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('PO 4500123');
    ws.addRow(['ORDER']);
    ws.addRow([]);
    ws.addRow(['Style', 'Size', 'Qty']);
    ws.addRow(['A1', 'S', 5]);
    ws.addRow(['A1', 'M', { formula: '2+3', result: 5 }]);
    ws.addRow(['TERMS APPLY']);
    ws.mergeCells('A6:C6');
    wb.addWorksheet('Notes').addRow(['just text']);
    wb.addWorksheet('Empty');
    const buf = await wb.xlsx.writeBuffer();
    const sheets = await readPoWorkbook(buf as ArrayBuffer);
    expect(sheets.map((s) => s.name)).toEqual(['PO 4500123', 'Notes']);
    const rows = sheets[0].rows;
    expect(rows[1]).toEqual([]);
    expect(rows[4]).toEqual(['A1', 'M', '5']);
    expect(rows[5]).toEqual(['TERMS APPLY', 'TERMS APPLY', 'TERMS APPLY']);
    const { lines, skipped } = parseLines(rows, autoDetect(rows)!);
    expect(lines.map((l) => [l.size, l.qty, l.srcRow])).toEqual([['S', 5, 4], ['M', 5, 5]]);
    expect(skipped).toEqual([{ reason: '说明/条款行', count: 1, samples: ['第 6 行：TERMS APPLY'] }]);
  });
});
