import { downloadBlob } from './docExcel';
export async function exportInvoiceTemplate() {
  const { Workbook } = await import('exceljs');
  const book = new Workbook();
  const sheet = book.addWorksheet('发票登记', { views: [{ state: 'frozen', ySplit: 1 }] });
  const example = book.addWorksheet('填写示例');
  const headings = ['出口合同号', '开票日期', '抬头客户', '备注', '订单号', '款号', '金额（USD）', '船期（ETD）',
    'PO号', '客人单价（USD）', '本票件数', '运费（USD）', '预付款比例', 'BDS订单号'];
  for (const tab of [sheet, example]) {
    tab.addRow(headings);
    [26, 17, 38, 30, 24, 22, 19, 18, 22, 22, 16, 18, 18, 24].forEach((width, i) => {
      tab.getColumn(i + 1).width = width;
    });
    for (const n of [1, 5, 6, 9, 14]) tab.getColumn(n).numFmt = '@';
    for (const n of [2, 8]) tab.getColumn(n).numFmt = 'yyyy-mm-dd';
    for (const n of [7, 10, 12]) tab.getColumn(n).numFmt = '#,##0.00##';
    tab.getColumn(11).numFmt = '#,##0';
    tab.getColumn(13).numFmt = '0.##%';
    const h = tab.getRow(1);
    h.height = 27;
    h.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
      cell.alignment = { vertical: 'middle' };
    });
  }
  example.addRow(['INV-00018', '2026-12-03', 'Sample Trading Ltd.', '', 'O-示例-001', 'STYLE-A', 1250, '2026-12-10',
    '0000958', 5, 250, 15, 0.3, '000681']);
  example.addRow(['', '', '', '', 'O-示例-002', 'STYLE-B', 750, '', '0000959', 5, 150]);
  example.addRow([]);
  for (const note of [
    '填写“发票登记”页，每个订单或款号占一行。',
    '每个文件仅填一张发票，票头信息可只填第一行。',
    '船期（ETD）填写预计开船日期，按 YYYY-MM-DD 填写。船期尚未确定时可留空。',
    '出口合同号及订单号请按文本填写，金额使用美元。',
    '本票件数按本次开票数量填写，可与订单总数不同。请按客户原件填写 PO 号。',
    '原件列有 BDS 订单号时，按款填写完整编号，保留开头的零。',
    '金额为本行货值。示例两行货值共 2,000 美元，另列运费 15 美元。',
    '有预付款时，在一行填写约定比例，例如 30%。本例应收预付款 600 美元，尾款 1,400 美元。',
    '预付款和尾款到账后，在发票详情按水单分别登记金额、日期。结汇和银行可用金额按实填写。',
  ])
    example.addRow([note]);
  const buf = await book.xlsx.writeBuffer();
  downloadBlob(
    new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    '出口发票登记模板.xlsx',
  );
}
