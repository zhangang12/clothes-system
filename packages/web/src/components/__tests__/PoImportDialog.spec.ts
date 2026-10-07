/**
 * #76 导入客人 PO 对话框：第一次核对列对应并按客户记住、之后按记住的读；多款只勾本单款；没有 PO 号列要填；
 * 有内容时确认替换；原件按敏感附件上传，上传失败不导入；记列对应失败不挡导入。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ElementPlus, { ElMessage, ElMessageBox } from 'element-plus';
import PoImportDialog from '../PoImportDialog.vue';
import { commonStubs } from '@/test-utils/el-stubs';

const mockGetMap = vi.fn();
const mockSaveMap = vi.fn();
const mockUpload = vi.fn();
vi.mock('@/api/customer', () => ({ customerApi: { getPoMapping: (...a: any[]) => mockGetMap(...a), savePoMapping: (...a: any[]) => mockSaveMap(...a) } }));
vi.mock('@/api/upload', () => ({ uploadApi: { upload: (...a: any[]) => mockUpload(...a) }, uploadErrMsg: (_e: any, f: string) => f }));
const mockErrToast = vi.fn();
vi.mock('@/api', () => ({ errToast: (...a: any[]) => mockErrToast(...a) }));

const warn = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any));
const confirmBox = vi.spyOn(ElMessageBox, 'confirm');

/** 用 exceljs 现做一本 xlsx，包成 loadFile 认的样子（jsdom 的 File 没有 arrayBuffer） */
async function book(sheets: Record<string, any[][]>, name = 'PO.xlsx') {
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  for (const [n, rows] of Object.entries(sheets)) { const ws = wb.addWorksheet(n); rows.forEach((r) => ws.addRow(r)); }
  const buf = await wb.xlsx.writeBuffer();
  return { name, arrayBuffer: async () => buf } as any;
}
const LONG = [
  ['PURCHASE ORDER'], [],
  ['PO No', 'Style Code', 'Colour', 'Size', 'Qty', 'Unit Price'],
  ['P1', 'A1', 'BLK', 'S', 10, 12.5], ['P1', 'A1', 'BLK', 'M', 20, 12.5], ['P2', 'B2', 'RED', 'L', 5, 8],
];

function mountDlg(props: Record<string, unknown> = {}) {
  return mount(PoImportDialog, {
    props: { modelValue: true, customerId: 5, ...props },
    global: { plugins: [ElementPlus], stubs: commonStubs },
  });
}
const btn = (w: any, t: string) => w.findAll('button').find((b: any) => b.text() === t);

beforeEach(() => {
  vi.clearAllMocks();
  mockGetMap.mockResolvedValue({ data: { po_mapping: null } });
  mockSaveMap.mockResolvedValue({ data: {} });
  mockUpload.mockResolvedValue({ data: { url: '/api/v1/uploads/file?p=private%2Fpo.xlsx' } });
  confirmBox.mockResolvedValue('confirm' as any);
});

describe('#76 导入客人 PO 对话框', () => {
  it('这家客户第一次导入：自动认列 → 预览 → 导入：原件按敏感附件上传、按表头文字记住列对应、交出尺码表', async () => {
    const w: any = mountDlg();
    await w.vm.loadFile(await book({ 'PO': LONG }));
    await flushPromises();
    expect(mockGetMap).toHaveBeenCalledWith(5);
    expect(w.text()).toContain('这家客户第一次导入，请核对列对应');
    expect(w.text()).toContain('3 行 × 2 个 PO，共 35 件');
    await btn(w, '导入到尺码数量搭配').trigger('click');
    await flushPromises();
    expect(mockUpload).toHaveBeenCalledWith(expect.anything(), { sensitive: true });
    expect(mockSaveMap).toHaveBeenCalledWith(5, { layout: 'long', cols: { poNo: 'PO No', style: 'Style Code', color: 'Colour', size: 'Size', qty: 'Qty', price: 'Unit Price' } });
    const [payload] = w.emitted('confirm')![0] as any[];
    expect(payload.total).toBe(35);
    expect(payload.fileUrl).toBe('/api/v1/uploads/file?p=private%2Fpo.xlsx');
    expect(payload.pos.map((p: any) => p.po_no)).toEqual(['P1', 'P2']);
    expect(payload.rows.map((r: any) => [r.style_no, r.size, r.qtys])).toEqual([['A1', 'S', [10, 0]], ['A1', 'M', [20, 0]], ['B2', 'L', [0, 5]]]);
    expect(w.emitted('update:modelValue')!.at(-1)).toEqual([false]);
  });

  it('记住过：认不出的自家表头（Ref Cliente/Tono/Talle/Unid）照记住的读；没改过就不重复写', async () => {
    mockGetMap.mockResolvedValue({ data: { po_mapping: { layout: 'long', cols: { style: 'Ref Cliente', color: 'Tono', size: 'Talle', qty: 'Unid' } } } });
    const w: any = mountDlg();
    await w.vm.loadFile(await book({ S1: [['Ref Cliente', 'Tono', 'Talle', 'Unid'], ['Z9', 'AZUL', '40', 7]] }));
    await flushPromises();
    expect(w.text()).toContain('已按这家客户上次的列对应读取');
    expect(w.text()).toContain('共 7 件');
    // 没有 PO 号列：默认记到订单上的第一个客户 PO 号
    expect(w.vm.defaultPoInput).toBe('');
    w.vm.defaultPoInput = '4500123';
    await w.vm.$nextTick();
    await btn(w, '导入到尺码数量搭配').trigger('click');
    await flushPromises();
    expect(mockSaveMap).not.toHaveBeenCalled();
    expect((w.emitted('confirm')![0][0] as any).pos[0].po_no).toBe('4500123');
  });

  it('没有 PO 号列：PO 号默认取订单「客户 PO」的第一个；清空就不能导入', async () => {
    const w: any = mountDlg({ modelValue: false, defaultPo: 'PO-77, PO-78' });
    await w.setProps({ modelValue: true });
    await w.vm.loadFile(await book({ S: [['Style', 'Size', 'Qty'], ['A1', 'S', 3]] }));
    await flushPromises();
    expect(w.text()).toContain('有 1 行没有 PO 号');
    expect(w.vm.defaultPoInput).toBe('PO-77');
    expect(w.vm.matrix.pos[0].po_no).toBe('PO-77');
    w.vm.defaultPoInput = ' ';
    await w.vm.$nextTick();
    expect(btn(w, '导入到尺码数量搭配').attributes('disabled')).toBeDefined();
  });

  it('认不出：直接打开核对面板；手工指定表头行和各列后可导入，并把手工指定的记住', async () => {
    const rows = [['Cliente: X'], ['Item', 'Variante', 'Medida', 'Cant.'], ['K1', 'ROJO', 'M', 4], ['K1', 'ROJO', 'L', 6]];
    const w: any = mountDlg();
    await w.vm.loadFile(await book({ Hoja1: rows }));
    await flushPromises();
    expect(w.vm.editIdx).toBe(0);
    expect(w.text()).toContain('没认出表头');
    w.vm.setHeaderRow(2);
    w.vm.setCol('style', 0); w.vm.setCol('color', 1); w.vm.setCol('size', 2); w.vm.setCol('qty', 3);
    w.vm.defaultPoInput = 'P9';
    await w.vm.$nextTick();
    expect(w.vm.sheets[0].checked).toBe(true);
    expect(w.vm.matrix.total).toBe(10);
    await btn(w, '导入到尺码数量搭配').trigger('click');
    await flushPromises();
    expect(mockSaveMap).toHaveBeenCalledWith(5, { layout: 'long', cols: { style: 'Item', color: 'Variante', size: 'Medida', qty: 'Cant.' } });
  });

  it('改成尺码横排并勾尺码列：按格子读件数', async () => {
    const w: any = mountDlg();
    await w.vm.loadFile(await book({ S: [['Ref', 'Col', 'P', 'M'], ['R1', 'AZUL', 2, 3]] }));
    await flushPromises();
    w.vm.editIdx = 0;
    w.vm.setLayout('wide');
    w.vm.setCol('style', 0); w.vm.setCol('color', 1);
    w.vm.setSizeCols([3, 2]);
    w.vm.defaultPoInput = 'P1';
    await w.vm.$nextTick();
    expect(w.vm.matrix.rows.map((r: any) => [r.size, r.qtys[0]])).toEqual([['P', 2], ['M', 3]]);
  });

  it('PO 里多个款：默认只勾本单款号；勾上别的款件数跟着加', async () => {
    const w: any = mountDlg({ orderStyleNo: 'B2' });
    await w.vm.loadFile(await book({ PO: LONG }));
    await flushPromises();
    expect([...w.vm.styleSel]).toEqual(['B2']);
    expect(w.vm.matrix.total).toBe(5);
    expect(w.text()).toContain('本单款号是 B2；PO 里有 2 个款');
    w.vm.toggleStyle('A1', true);
    await w.vm.$nextTick();
    expect(w.vm.matrix.total).toBe(35);
  });

  it('一表一 PO 的表 + 一张平铺汇总表：默认只勾一表一 PO 的（全勾件数翻倍）', async () => {
    const head = ['PO No', 'Style', 'Size', 'Qty'];
    const w: any = mountDlg();
    await w.vm.loadFile(await book({ P1: [head, ['P1', 'A', 'S', 1]], P2: [head, ['P2', 'A', 'S', 2]], Sheet1: [head, ['P1', 'A', 'S', 1], ['P2', 'A', 'S', 2]] }));
    await flushPromises();
    expect(w.vm.sheets.map((s: any) => [s.name, s.checked])).toEqual([['P1', true], ['P2', true], ['Sheet1', false]]);
    expect(w.vm.matrix.total).toBe(3);
  });

  it('尺码表已有内容：先确认替换，取消就什么都不做', async () => {
    confirmBox.mockRejectedValueOnce('cancel');
    const w: any = mountDlg({ existingRows: 4 });
    await w.vm.loadFile(await book({ PO: LONG }));
    await flushPromises();
    await btn(w, '导入到尺码数量搭配').trigger('click');
    await flushPromises();
    expect(confirmBox.mock.calls[0][0]).toContain('替换现在的尺码数量搭配（4 行）');
    expect(mockUpload).not.toHaveBeenCalled();
    expect(w.emitted('confirm')).toBeUndefined();
  });

  it('原件上传失败：不导入、不记列对应；记列对应失败：照常导入并提示', async () => {
    mockUpload.mockRejectedValueOnce(new Error('413'));
    const w: any = mountDlg();
    await w.vm.loadFile(await book({ PO: LONG }));
    await flushPromises();
    await btn(w, '导入到尺码数量搭配').trigger('click');
    await flushPromises();
    expect(mockErrToast).toHaveBeenCalledWith('PO 原件上传失败，没有导入');
    expect(w.emitted('confirm')).toBeUndefined();
    expect(mockSaveMap).not.toHaveBeenCalled();

    mockSaveMap.mockRejectedValueOnce({ response: { data: { msg: '客户 #5 不存在' } } });
    await btn(w, '导入到尺码数量搭配').trigger('click');
    await flushPromises();
    expect(w.emitted('confirm')).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith('列对应没记住（客户 #5 不存在），下次导入需要再核对');
  });

  it('订单还没有客户：照常读和导入，但不读也不记列对应', async () => {
    const w: any = mountDlg({ customerId: null });
    await w.vm.loadFile(await book({ PO: LONG }));
    await flushPromises();
    expect(w.text()).toContain('列对应这次不会记住');
    await btn(w, '导入到尺码数量搭配').trigger('click');
    await flushPromises();
    expect(mockGetMap).not.toHaveBeenCalled();
    expect(mockSaveMap).not.toHaveBeenCalled();
    expect(w.emitted('confirm')).toHaveLength(1);
  });

  it('.xls / PDF：说清楚怎么办，不去读', async () => {
    const w: any = mountDlg();
    await w.vm.loadFile({ name: 'po.xls', arrayBuffer: vi.fn() });
    await w.vm.loadFile({ name: 'po.PDF', arrayBuffer: vi.fn() });
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      '老格式 .xls 读不了，请用 Excel 另存为 .xlsx 再选',
      'PDF 读不出件数；PDF 原件可在订单「附件档案 · 客人 PO 原件」里上传存档',
    ]);
    expect(w.vm.sheets).toEqual([]);
  });
});
