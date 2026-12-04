import { downloadBlob } from './docExcel';
export async function exportInvoiceTemplate() {
  const { Workbook } = await import('exceljs');
  const book = new Workbook();
  const sheet = book.addWorksheet('发票登记', { views: [{ state: 'frozen', ySplit: 1 }] });
  const example = book.addWorksheet('填写示例');
  const headings = ['发票号', '开票日期', '抬头客户', '备注', '订单号', '款号', '金额（USD）', '船期（ETD）'];
  for (const tab of [sheet, example]) {
    tab.addRow(headings);
    [26, 17, 38, 30, 24, 22, 19, 18].forEach((width, i) => {
      tab.getColumn(i + 1).width = width;
    });
    for (const n of [1, 5, 6]) tab.getColumn(n).numFmt = '@';
    for (const n of [2, 8]) tab.getColumn(n).numFmt = 'yyyy-mm-dd';
    tab.getColumn(7).numFmt = '#,##0.00';
    const h = tab.getRow(1);
    h.height = 27;
    h.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
      cell.alignment = { vertical: 'middle' };
    });
  }
  example.addRow(['INV-00018', '2026-12-03', 'Sample Trading Ltd.', '', 'O-示例-001', 'STYLE-A', 1250, '2026-12-10']);
  example.addRow(['', '', '', '', 'O-示例-002', 'STYLE-B', 750]);
  example.addRow([]);
  for (const note of [
    '填写“发票登记”页，每个订单或款号占一行。',
    '每个文件仅填一张发票，票头信息可只填第一行。',
    '船期（ETD）填写预计开船日期，按 YYYY-MM-DD 填写。船期尚未确定时可留空。',
    '发票号及订单号请按文本填写，金额使用美元。',
    '示例两行合计 2,000.00 美元。请使用系统中的真实订单号。',
  ])
    example.addRow([note]);
  const buf = await book.xlsx.writeBuffer();
  downloadBlob(
    new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    '出口发票登记模板.xlsx',
  );
}
