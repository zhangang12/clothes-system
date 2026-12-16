/**
 * #76 E qiao「收款后上传水单，可统计出已收汇金额和未收汇金额」：出口发票挂客户 + 按客户应收。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessageBox } from 'element-plus';
import * as excel from '@/utils/docExcel';
import ExportInvoiceView from '../ExportInvoiceView.vue';
import { commonStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

vi.mock('vue-router', () => ({ useRoute: () => ({ params: {}, query: {} }), useRouter: () => ({ push: vi.fn() }) }));
const mockList = vi.fn();
const mockRec = vi.fn();
const mockCreate = vi.fn();
const mockGet = vi.fn();
const mockUpdate = vi.fn();
const mockRemove = vi.fn();
const mockImport = vi.fn();
const mockReceipt = vi.fn();
const mockConversion = vi.fn();
const mockOrders = vi.fn();
const mockOrderSource = vi.fn();
const mockUpdateCustomer = vi.fn();
vi.mock('@/api/exportInvoice', () => ({
  exportInvoiceApi: {
    check: vi.fn().mockResolvedValue({data:null}),
    importFile: (...args: any[]) => mockImport(...args),
    list: (...a: any[]) => mockList(...a), receivables: (...a: any[]) => mockRec(...a), create: (...a: any[]) => mockCreate(...a),
    costOrderSource: () => mockOrderSource(),
    orderOptions: (...a: any[]) => mockOrders(...a), get: (...args: any[]) => mockGet(...args), update: (...args: any[]) => mockUpdate(...args),
    updateCustomer: (...args: any[]) => mockUpdateCustomer(...args),
    addReceipt: (...a: any[]) => mockReceipt(...a), updateConversion: (...a: any[]) => mockConversion(...a), removeReceipt: vi.fn(), remove: (...args: any[]) => mockRemove(...args),
  },
}));
const mockCustomers = vi.fn();
vi.mock('@/api/customer', () => ({ customerApi: { list: (...a: any[]) => mockCustomers(...a) } }));
const mockErr = vi.fn();
vi.mock('@/api', () => ({ errToast: (...a: any[]) => mockErr(...a) }));

const REC = [
  { customer_id: 21, customer: 'BDS', currency: 'USD', invoice_count: 3, invoiced: 3300, received: 1500, domestic_offset:0, confirmed_fee: 50, outstanding: 1750, open_count: 2, oldest_open_date: '2026-08-15' },
  { customer_id: null, customer: 'SALPIMAR S.A.', currency: 'USD', invoice_count: 1, invoiced: 50, received: 0, outstanding: 50, open_count: 1, oldest_open_date: null },
  { customer_id: 21, customer: 'BDS', currency: 'EUR', invoice_count: 1, invoiced: 100, received: 100, outstanding: 0, open_count: 0, oldest_open_date: null },
];

function mountAs(role: UserRole) {
  const pinia = createPinia(); setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: 't.' + btoa(JSON.stringify({ sub: 15 })) + '.t', role, real_name: '测试' });
  return mount(ExportInvoiceView, { global: { plugins: [pinia, ElementPlus], stubs: commonStubs } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue({ data: [], total: 0 });
  mockRec.mockResolvedValue({ data: REC });
  mockCustomers.mockResolvedValue({ data: [
    { id: '21', name: 'BDS', legal_name: 'BDS TRADE LIMITED' },
    { id: '30', name: 'TARCO', legal_name: null },
    // 需求5：编辑页 customer_id=91 需要能在客户列表里回显（否则会按「抬头≠归属」误报错位）
    { id: '91', name: 'ACME SRL', legal_name: 'ACME SRL LIMITED' },
  ] });
  mockOrderSource.mockResolvedValue({ data: { id: null } });
  mockOrders.mockResolvedValue({data:[]});
  mockReceipt.mockResolvedValue({});
  mockConversion.mockResolvedValue({});
  mockCreate.mockResolvedValue({});
  mockUpdate.mockResolvedValue({});
  mockRemove.mockResolvedValue({});
  mockUpdateCustomer.mockResolvedValue({});
});

describe('#76 E 按客户应收', () => {
  it('导出的 Excel 包含数值金额、最早日期和分币种合计，不混算客户余额',async()=>{
    const write=vi.spyOn(excel,'exportDocXlsx').mockResolvedValue();
    const w:any=mountAs(UserRole.FINANCE);
    try{
      await flushPromises();await w.vm.loadReceivables();await w.vm.downloadRec();
      const data=write.mock.calls[0][0];
      expect(data.filename).toBe('按客户应收.xlsx');
      const rows=(data.blocks[0] as any).rows;
      expect(rows[0][5].num).toBe(0);
      expect(rows[0][9]).toBe('2026-08-15');
      expect(rows.slice(-2).map((r:any[])=>[r[1],r[7].num])).toEqual([['USD',1800],['EUR',0]]);
      expect(w.text()).toContain('内销');
    }finally{write.mockRestore();w.unmount();}
  });
  it('选订单带入三项编号，切换订单时保留已手填的BDS号', async()=>{
    mockOrders.mockResolvedValue({data:[{id:'4',style_no:'ST',po_no:'001',bds_order_no:'B-08'}]});
    const w:any=mountAs(UserRole.FINANCE);
    try{
      await flushPromises();await w.vm.loadOrders();await flushPromises();
      const row=w.vm.newItem();w.vm.onPickOrder(row,4);
      expect([row.style_no,row.po_no,row.bds_order_no]).toEqual(['ST','001','B-08']);
      row.bds_order_no='B-09';w.vm.onPickOrder(row,undefined);expect(row.bds_order_no).toBe('B-09');
    }finally{w.unmount()}
  });
  it('财务看得到「按客户应收」，切过去拉汇总、按币种合计；业务看不到这个入口', async () => {
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    expect(w.text()).toContain('按客户应收');
    w.vm.$.setupState.view = 'receivables';
    w.vm.onViewChange('receivables');
    await flushPromises();
    expect(mockRec).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('2 张，最早 2026-08-15');
    expect(w.text()).toContain('都已收齐');
    expect(w.vm.recTotals).toEqual([
      { currency: 'USD', invoiced: 3350, received: 1500, domestic_offset:0, confirmed_fee: 50, outstanding: 1800 },
      { currency: 'EUR', invoiced: 100, received: 100, domestic_offset:0, confirmed_fee: 0, outstanding: 0 },
    ]);
    const biz: any = mountAs(UserRole.BUSINESS);
    await flushPromises();
    expect(biz.findAll('label, span').some((e: any) => e.text() === '按客户应收')).toBe(false);
  });

  it('「看发票」：挂了客户的按客户筛（可清掉）；只有抬头文字的按关键词搜；都回到发票列表第 1 页', async () => {
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.$.setupState.page = 3;
    w.vm.showCustomerInvoices(REC[0]);
    await flushPromises();
    expect(w.vm.$.setupState.view).toBe('list');
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, customer_id: 21, keyword: undefined }));
    expect(w.text()).toContain('客户：BDS');
    w.vm.clearCustomerFilter();
    await flushPromises();
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ customer_id: undefined }));
    w.vm.showCustomerInvoices(REC[1]);
    await flushPromises();
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: 'SALPIMAR S.A.', customer_id: undefined }));
    w.vm.showCustomerInvoices({ customer_id: null, customer: '未填客户' });
    await flushPromises();
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: undefined, customer_id: undefined }));
  });

  it('汇总拉取失败给出后端的话', async () => {
    mockRec.mockRejectedValueOnce({ response: { data: { msg: '需要权限：ADMIN 或 FINANCE' } } });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    await w.vm.loadReceivables();
    expect(mockErr).toHaveBeenCalledWith('需要权限：ADMIN 或 FINANCE');
  });
});

describe('#76 E 登记发票挂客户', () => {
  it('选客户：抬头空着用英文全称（没有用名称）补；已经填了不动；登记时带上 customer_id', async () => {
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    const form = w.vm.$.setupState.form;
    form.customer_id = 21; w.vm.onPickCustomer(21);
    expect(form.customer_name).toBe('BDS TRADE LIMITED');
    form.customer_name = '';
    form.customer_id = 30; w.vm.onPickCustomer(30);
    expect(form.customer_name).toBe('TARCO');
    form.customer_name = 'TARCO S.A.'; w.vm.onPickCustomer(21);
    expect(form.customer_name).toBe('TARCO S.A.');
    Object.assign(form, { invoice_no: 'INV-9', items: [{ order_id: undefined, style_no: 'A1', amount: 100 }] });
    // 需求5：抬头「TARCO S.A.」与应收归属客户「TARCO」不一致时保存前会再确认一次（确认后仍可保存）
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    try {
      await w.vm.doCreate();
      expect(confirm).toHaveBeenCalledOnce();
      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ invoice_no: 'INV-9', customer_id: 30, customer_name: 'TARCO S.A.' }));
    } finally { confirm.mockRestore(); }
  });
});


describe('已登记的出口发票', () => {
  const saved = {
    id: '88', invoice_no: 'INV-EUR-12', created_by: '15', currency: 'EUR', total_amount: '25.4321',
    invoice_date: '2026-12-01', customer_id: '91', customer_label: '原关联客户', customer_name: 'ACME SRL',
    source_url: '/uploads/legacy.pdf', remark: '原备注', edit_version: 'a'.repeat(64), receipt_count: 0, receipts: [],
    items: [
      { id: 7, order_id: '300', order_no: 'ORD-300', style_no: 'A', amount: '12.4321' },
      { id: 8, order_id: null, style_no: '补款', amount: '13.0000' },
    ],
  };
  const click = async (w: any, text: string) => {
    const button = w.findAll('button').find((b: any) => b.text() === text);
    expect(button, text).toBeDefined();
    await button.trigger('click');
    await flushPromises();
  };
  beforeEach(() => {
    mockList.mockResolvedValue({ data: [saved], total: 1 });
    mockGet.mockResolvedValue({ data: saved });
  });

  it('业务在列表修改本人登记的原票；删除多余行后保存同一 ID、币种、客户和四位金额，原附件沿用', async () => {
    const w: any = mountAs(UserRole.BUSINESS);
    await flushPromises();
    await click(w, '修改');
    expect(w.text()).toContain('修改出口发票');
    const form = w.vm.form;
    expect(form.items[0]).toMatchObject({ order_id: 300, order_label: 'ORD-300', amount: 12.4321 });
    expect(form.source_url).toBe(saved.source_url);
    expect(form.etd).toBe('');
    await w.get('button[aria-label="删除第 2 行"]').trigger('click');
    expect(w.vm.itemsTotal).toBe(12.4321);
    form.remark = '已核对';
    await click(w, '保存');
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(88, expect.objectContaining({
      edit_version: saved.edit_version, etd: null, currency: 'EUR', customer_id: 91, customer_name: 'ACME SRL', remark: '已核对',
      items: [{ source_item_id: 7, order_id: 300, style_no: 'A', amount: 12.4321, po_no: null, bds_order_no: null, quantity: null, unit_price: null, freight: null }],
    }));
    expect(mockUpdate.mock.calls[0][1]).not.toHaveProperty('source_url');
    expect(saved.items).toHaveLength(2);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('预计开船日期在列表和详情显示；修改时可单独清空，开票日期保留', async () => {
    const dated = { ...saved, etd: '2026-12-25' };
    mockList.mockResolvedValue({ data: [dated], total: 1 });
    mockGet.mockResolvedValue({ data: dated });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    expect(w.get('.el-table__row').text()).toContain('2026-12-25');
    await click(w, '详情/收汇');
    expect(w.get('.el-descriptions').text()).toContain('预计开船日期（ETD）');
    expect(w.get('.el-descriptions').text()).toContain('2026-12-25');
    await click(w, '修改发票');
    const picker = w.findAllComponents({ name: 'ElDatePicker' }).find((c: any) => c.props('modelValue') === '2026-12-25');
    expect(picker.props('valueFormat')).toBe('YYYY-MM-DD');
    picker.vm.$emit('update:modelValue', null);
    await click(w, '保存');
    expect(mockUpdate).toHaveBeenCalledWith(88, expect.objectContaining({ invoice_date: saved.invoice_date, etd: null }));
  });

  it('从附件登记取 ETD；用无 ETD 附件替换时留空，不沿用上一份或误取 ETA、开票日期', async () => {
    const w: any = mountAs(UserRole.BUSINESS);
    await flushPromises();
    await click(w, '登记发票');
    const parsed = {
      invoice_no: 'EXPORT-ETD', invoice_date: '2026-12-04', eta: '2026-12-28',
      items: [{order_id: 40, amount: 10, style_no: 'A', bds_order_no: '0007A'}], source_url: '/uploads/test.pdf',
    };
    const fileEvent = () => ({ target: { files: [new File(['test'], 'invoice.pdf')], value: '' } });
    mockImport.mockResolvedValueOnce({ data: { ...parsed, etd: '2026-12-16' } });
    await w.vm.importSource(fileEvent());
    expect(w.vm.form.etd).toBe('2026-12-16');
    await click(w, '保存');
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ invoice_date: parsed.invoice_date, etd: '2026-12-16',
      items: [expect.objectContaining({bds_order_no:'0007A'})] }));

    await click(w, '登记发票');
    expect(w.vm.form.etd).toBe('');
    w.vm.form.etd = '2026-12-15';
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    try {
      mockImport.mockResolvedValueOnce({ data: parsed });
      await w.vm.importSource(fileEvent());
      expect(confirm).toHaveBeenCalledOnce();
      expect(w.vm.form.invoice_date).toBe(parsed.invoice_date);
      expect(w.vm.form.etd).toBe('');
      await click(w, '保存');
      expect(mockCreate).toHaveBeenLastCalledWith(expect.objectContaining({ invoice_date: parsed.invoice_date, etd: null }));
    } finally { confirm.mockRestore(); }
  });

  it('已收汇和结算引用均展示锁定原因；不能从详情或列表直接改删', async () => {
    for (const locked of [
      { ...saved, mutation_block_reason: '', receipt_count: 1, receipt_total: '0.0000', receipts: [{ id: 15, amount: 0 }] },
      { ...saved, mutation_block_reason: '已关联已确认结算单 ST-1' },
    ]) {
      mockList.mockResolvedValue({ data: [locked], total: 1 }); mockGet.mockResolvedValue({ data: locked });
      const w: any = mountAs(UserRole.FINANCE);
      await flushPromises();
      expect(w.findAll('button').some((b: any) => ['修改','删除'].includes(b.text()))).toBe(false);
      await click(w, '详情/收汇');
      expect(w.text()).toContain(locked.mutation_block_reason || '已登记收汇');
      expect(w.findAll('button').some((b: any) => ['修改发票','删除发票'].includes(b.text()))).toBe(false);
      w.unmount();
    }
  });

  it('财务从详情修改，保存失败保留已填写的原单表单；更新成功后显示最新详情', async () => {
    mockUpdate.mockRejectedValueOnce({ response: { data: { msg: '票号重复' } } });
    const w: any = mountAs(UserRole.FINANCE); await flushPromises();
    await click(w, '详情/收汇'); await click(w, '修改发票');
    w.vm.form.invoice_no = 'INV-重复';
    await click(w, '保存');
    expect(w.vm.createVisible).toBe(true);
    expect(w.vm.form.invoice_no).toBe('INV-重复');
    expect(w.vm.formError).toBe('票号重复');
    w.vm.form.invoice_no = 'INV-改正';
    mockGet.mockResolvedValueOnce({ data: { ...saved, invoice_no: 'INV-改正' } });
    await click(w, '保存');
    expect(w.vm.createVisible).toBe(false);
    expect(w.vm.detail.invoice_no).toBe('INV-改正');
  });

  it('删除需确认票号和金额；取消和重复点击不会多发请求，成功后列表刷新', async () => {
    const w: any = mountAs(UserRole.BUSINESS); await flushPromises();
    const confirm = vi.spyOn(ElMessageBox, 'confirm');
    try {
      confirm.mockRejectedValueOnce('cancel');
      await click(w, '删除');
      expect(mockRemove).not.toHaveBeenCalled();
      let proceed!: () => void;
      confirm.mockReturnValueOnce(new Promise(resolve => { proceed = () => resolve('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>); }));
      const first = w.vm.confirmRemove(saved);
      await w.vm.confirmRemove(saved);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm.mock.calls[1][0]).toContain('INV-EUR-12');
      expect(confirm.mock.calls[1][0]).toContain('EUR 25.4321');
      proceed();
      await first;
      expect(mockRemove).toHaveBeenCalledTimes(1);
      expect(mockRemove).toHaveBeenCalledWith(88, saved.edit_version);
      expect(mockList).toHaveBeenCalledTimes(2);
    } finally { confirm.mockRestore(); }
  });

  it('按维护权限展示操作，普通业务不显示删除收汇按钮', async () => {
    const other = { ...saved, created_by: 16 };
    mockList.mockResolvedValue({ data: [other], total: 1 });
    mockGet.mockResolvedValue({ data: { ...other, receipts: [{ id: 3, amount: 1 }] } });
    const w: any = mountAs(UserRole.BUSINESS); await flushPromises();
    expect(w.findAll('button').some((b: any) => b.text() === '修改')).toBe(false);
    await click(w, '详情/收汇');
    expect(w.findAll('button').some((b: any) => b.text() === '删除')).toBe(false);
    const readOnly: any = mountAs(UserRole.PATTERNMAKER); await flushPromises();
    expect(readOnly.findAll('button').some((b: any) => ['修改','删除','登记发票'].includes(b.text()))).toBe(false);
  });
});

describe('出口发票的款项与分段收款', () => {
  const invoice = {
    id: 101, invoice_no: 'TEST-PO-1', deposit_rate: 30, total_amount: 14136, deposit_due: 4240.8, balance_due: 9895.2,
    deposit_received: 0, balance_received: 0, receipt_balance: 14136, currency: 'USD', receipt_total: 0, receipts: [],
    items: [{ order_no: 'O-100', order_qty: 4000, style_no: 'STYLE-A', po_no: '05959280', quantity: 2976, unit_price: 4.75, amount: 14136, freight: 150 }],
  };
  beforeEach(() => mockGet.mockResolvedValue({ data: invoice }));
  it('带出订单数量，分批开票只按本票件数算货值；运费单列，保存件数、PO及预付约定', async () => {
    mockOrders.mockResolvedValue({ data: [{ id: '7', order_no: 'O-100', order_qty: 4000, style_no: 'A', po_no: '05959280', unit_price: 4.75, currency: 'USD' }] });
    const w: any = mountAs(UserRole.BUSINESS); await flushPromises();
    w.vm.openCreate(); const line = w.vm.form.items[0]; w.vm.form.invoice_no = 'TEST-PO-1';
    line.order_id = 7; w.vm.onPickOrder(line, 7); w.vm.setPaymentTerms('split');
    expect(line).toMatchObject({ order_qty: 4000, po_no: '05959280', unit_price: 4.75, quantity: undefined });
    line.quantity = 2976; line.bds_order_no = 'BDS-0007'; line.freight = 150; w.vm.suggestAmount(line);
    expect(w.vm.itemsTotal).toBe(14136);
    expect(w.vm.plannedDeposit).toBe(4240.8); expect(w.vm.plannedBalance).toBe(9895.2);
    await w.vm.doCreate();
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ deposit_rate: 30, items: [
      { order_id: 7, style_no: 'A', po_no: '05959280', bds_order_no: 'BDS-0007', quantity: 2976, unit_price: 4.75, freight: 150, amount: 14136 },
    ] }));
  });
  it('船务可登记收汇、补充结汇，不能登记或删除发票及删除收汇；版师不可登记收汇', async () => {
    const withReceipt = { ...invoice, receipts: [{id:71, amount:100, receipt_date:'2026-12-01', receipt_type:'DEPOSIT'}] };
    mockGet.mockResolvedValue({data:withReceipt});
    const shipping: any = mountAs(UserRole.SHIPPING); await flushPromises(); await shipping.vm.viewDetail(101); await flushPromises();
    const buttons = shipping.findAll('button').map((b: any) => b.text());
    expect(buttons).toContain('登记收汇'); expect(buttons).toContain('登记结汇');
    for (const forbidden of ['登记发票','修改发票','删除发票','删除']) expect(buttons).not.toContain(forbidden);
    shipping.vm.openReceipt(); expect(shipping.vm.receiptVisible).toBe(true);
    const pattern: any = mountAs(UserRole.PATTERNMAKER); await flushPromises(); await pattern.vm.viewDetail(101); await flushPromises();
    expect(pattern.findAll('button').some((b: any) => ['登记收汇','登记结汇'].includes(b.text()))).toBe(false);
    pattern.vm.openReceipt(); expect(pattern.vm.receiptVisible).toBe(false);
  });
  it('同票预付款、尾款分次登记；切换阶段重填实收金额且不能超过本项剩余金额', async () => {
    const w: any = mountAs(UserRole.BUSINESS); await flushPromises(); await w.vm.viewDetail(101);
    expect(w.text()).toContain('4000'); expect(w.text()).toContain('2976'); expect(w.text()).toContain('预付款（30%）');
    w.vm.openReceipt(); expect(w.vm.receiptForm.receipt_type).toBe('DEPOSIT');
    Object.assign(w.vm.receiptForm, { amount: 4500, receipt_date: '2026-12-04' }); await w.vm.doAddReceipt();
    expect(mockReceipt).not.toHaveBeenCalled(); expect(w.vm.receiptError).toContain('超过');
    w.vm.receiptForm.amount = 2000; await w.vm.doAddReceipt();
    expect(mockReceipt).toHaveBeenCalledWith(101, expect.objectContaining({ amount: 2000, receipt_type: 'DEPOSIT', receipt_date: '2026-12-04' }));
    w.vm.openReceipt(); w.vm.receiptForm.receipt_type = 'BALANCE'; w.vm.onReceiptType();
    expect(w.vm.receiptForm.amount).toBeUndefined(); Object.assign(w.vm.receiptForm, { amount: 6000, receipt_date: '2026-12-05' });
    await w.vm.doAddReceipt(); expect(mockReceipt).toHaveBeenLastCalledWith(101, expect.objectContaining({ amount: 6000, receipt_type: 'BALANCE' }));
  });
  it('补登记结汇只更新原收款；水单可用人民币独立填写，四位汇率折算到分', async () => {
    const w: any = mountAs(UserRole.FINANCE); await flushPromises(); await w.vm.viewDetail(101);
    w.vm.openReceipt({ id: 65, receipt_type: 'GENERAL', amount: 14124, receipt_date: '2026-02-24' });
    Object.assign(w.vm.receiptForm, { conversion_amount: 14124, conversion_rate: 6.8534, available_cny: 96485.07 });
    await w.vm.doAddReceipt(); expect(mockConversion).not.toHaveBeenCalled(); expect(w.vm.receiptError).toContain('日期');
    w.vm.receiptForm.conversion_date = '2026-02-25'; expect(w.vm.conversionCny).toBe(96797.42);
    await w.vm.doAddReceipt();
    expect(mockReceipt).not.toHaveBeenCalled(); expect(mockConversion).toHaveBeenCalledWith(101, 65, {
      conversion_amount: 14124, conversion_rate: 6.8534, conversion_date: '2026-02-25', available_cny: 96485.07,
    });
    Object.assign(w.vm.receiptForm, { conversion_amount: 1, conversion_rate: 1.005 });
    expect(w.vm.conversionCny).toBe(1.01);
  });
  it('替换旧欧元票时发现美元附件，保留已填币种、原件及金额', async () => {
    const w: any = mountAs(UserRole.BUSINESS); await flushPromises(); w.vm.openCreate();
    Object.assign(w.vm.form, { currency: 'EUR', source_url: '/original.pdf' });
    mockImport.mockResolvedValueOnce({ data: { currency: 'USD', source_url: '/new.xlsx', invoice_no: 'OTHER', items: [{amount:200}] } });
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    try {
      await w.vm.importSource({target:{files:[new File(['test'], 'new.xlsx')],value:''}});
      expect(w.vm.form.source_url).toBe('/original.pdf'); expect(w.vm.formError).toContain('USD');
      expect(w.vm.form.items[0].amount).toBeUndefined();
    } finally {confirm.mockRestore();}
  });
});

describe('出口发票逐款、逐笔结汇列表', () => {
  it('搜索表单阻止浏览器默认跳转，并按关键词查询第一页', async () => {
    const w: any = mountAs(UserRole.FINANCE); await flushPromises();
    await w.get('input[placeholder="发票号 / 客户 / 款号（支持后几位缩写）"]').setValue('ACME');
    w.vm.$.setupState.page = 3;
    const form = w.get('.search-card form');
    expect(form.get('button[type="submit"]').text()).toBe('搜索');
    const event = new Event('submit', { bubbles: true, cancelable: true });
    form.element.dispatchEvent(event); await flushPromises();
    expect(event.defaultPrevented).toBe(true);
    expect(mockList).toHaveBeenCalledTimes(2);
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({page:1, keyword:'ACME'}));
  });
  it('更正 PO 后展示现用号与开票原号，下单数量按批次显示，缺失时不重复展示整单总数', async () => {
    mockList.mockResolvedValue({ data: [{
      id: 16, invoice_no: 'S26DTX0106', total_amount: 19548.80, currency: 'USD',
      items: [
        { id: 1, style_no: 'I27.340.07736', po_no: 'NEW001', issued_refs: { style_no: 'I27.340.07736', po_no: '001' },
          order_qty: 2400, po_order_qty: 1500, quantity: 1491, amount: 12226.2 },
        { id: 2, style_no: 'I27.340.07736', po_no: '002', order_qty: 2400, po_order_qty: null, quantity: 893, amount: 7322.6 },
      ],
    }], total: 1 });
    const w = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      const table = w.get('.invoice-register');
      for (const text of ['NEW001', '开票时 001', '1500', '1491', '893']) expect(table.text()).toContain(text);
      expect(table.text()).not.toContain('2400');
      expect(table.findAll('.issued-ref')).toHaveLength(1);
    } finally { w.unmount(); }
  });

  it('保留发票分页，一票多款合并整票栏位，分别呈现各阶段真实结汇', async () => {
    const fx = (id: number, receipt_type: string, conversion_amount: number, conversion_rate: number, conversion_date: string) => ({
      id, receipt_type, conversion_amount, conversion_rate, conversion_date, conversion_cny: conversion_amount * conversion_rate,
    });
    const first = {
      id: 1, invoice_no: 'I-01', customer_name: 'ACME LOGISTICS', invoice_date: '2026-10-05', currency: 'EUR', total_amount: 1500, receipt_total: 300, deposit_rate: 30,
      items: [{ id: 1, style_no: 'A', po_no: '001', bds_order_no: 'B-77', amount: 500 }, { id: 2, style_no: 'B', amount: 1000 }],
      conversions: [fx(1, 'DEPOSIT', 60, 7.1, '2026-10-14'),fx(2, 'DEPOSIT', 40, 7.2, '2026-10-16'),fx(3, 'BALANCE', 90, 7.3, '2026-11-27')],
    };
    mockList.mockResolvedValue({data:[first, {id:2, invoice_no:'I-02', total_amount: 0, items: [], conversions:[fx(4, 'GENERAL', 10, 6.8, '2026-10-03')]}],total:32});
    const w: any = mountAs(UserRole.FINANCE); await flushPromises();
    const rows = w.vm.registerRows;
    expect(rows.map((r:any) => [r.id, r.item?.style_no, r.rowspan])).toEqual([[1,'A',2],[1,'B',0],[2,undefined,1]]);
    expect(w.vm.total).toBe(32);
    expect(w.vm.registerSpan({row:rows[1],column:{property:'item.bds_order_no'}})).toEqual([1,1]);
    for (const column of [{property:'invoice.etd'},{}]) {
      expect(w.vm.registerSpan({row:rows[0],column})).toEqual([2,1]);
      expect(w.vm.registerSpan({row:rows[1],column})).toEqual([0,0]);
    }
    expect(w.vm.conversionColumns.map((g:any)=>g.type)).toEqual(['DEPOSIT','BALANCE','GENERAL']);
    expect(rows[0].conversions.DEPOSIT.map((r:any)=>[r.conversion_amount,r.conversion_rate,r.conversion_date])).toEqual([
      [60,7.1,'2026-10-14'],[40,7.2,'2026-10-16']]);
    expect(rows[0].conversions.GENERAL).toEqual([]);
    const visible = w.get('.invoice-register').text();
    for (const label of ['ACME LOGISTICS','2026-10-05','EUR 1,500.00','EUR 300.00','A:500.00 / B:1,000.00','预付 30%','B-77','001','EUR 60.00','CNY 426.00','7.2000','2026-10-16','2026-11-27','2026-10-03']) expect(visible).toContain(label);
    expect(mockGet).not.toHaveBeenCalled();
  });
});

describe('单票核对入口与办理', () => {
  it('两个列表入口打开同一发票，并按实际收汇打开对应结汇或扣费', async () => {
    const inv={id:71,invoice_no:'YS-7',items:[],receipts:[{id:'50',fees:[]}]};
    mockGet.mockResolvedValue({ data:inv });
    const w:any=mountAs(UserRole.FINANCE);
    await w.vm.viewDetail(71);expect(w.vm.checklistExpanded).toBe(false);
    await w.vm.invoiceRowActions({id:71,invoice:inv}).find((i:any)=>i.label==='单票核对').run();
    expect(w.vm.checklistExpanded).toBe(true);
    w.vm.handleCheckAction({type:'open_conversion',receipt_id:50});expect(w.vm.conversionReceipt.id).toBe('50');
    w.vm.handleCheckAction({type:'open_fee',receipt_id:50,kind:'DISCOUNT_INTEREST'});expect(w.vm.feeKind).toBe('DISCOUNT_INTEREST');
    w.unmount();
  });

  // 2026-12-09 单票核对闭环：扣费入口与「财务/管理员看应收」同口径；多笔收汇的次入口滚动到逐笔收汇表
  it('扣费按钮口径随应收权限；多笔收汇的次入口滚到逐笔收汇表，单笔扣费不带类别也能打开', async () => {
    const inv = { id: 71, invoice_no: 'YS-7', items: [], receipts: [{ id: '50', fees: [], amount: 100, receipt_date: '2026-12-01' }] };
    mockGet.mockResolvedValue({ data: inv });
    const admin: any = mountAs(UserRole.ADMIN);
    await flushPromises();
    await admin.vm.viewDetail(71);
    await flushPromises();
    expect(admin.text()).toContain('核实扣费');
    const target = document.createElement('h3');
    target.id = 'invoice-check-receipts';
    const scroll = vi.fn();
    (target as any).scrollIntoView = scroll;
    document.body.appendChild(target);
    try {
      admin.vm.handleCheckAction({ type: 'open_receipts', label: '核实扣费' });
      expect(scroll).toHaveBeenCalledWith({ block: 'center' });
      admin.vm.handleCheckAction({ type: 'open_fee', receipt_id: 50 });
      expect(admin.vm.feeReceipt.id).toBe('50');
      expect(admin.vm.feeKind).toBeUndefined();
    } finally { target.remove(); admin.unmount(); }
    const biz: any = mountAs(UserRole.BUSINESS);
    await flushPromises();
    await biz.vm.viewDetail(71);
    await flushPromises();
    expect(biz.text()).toContain('登记扣费');
    biz.unmount();
  });
});

// ── 需求5：出口发票客户归类错位修复（§3.5）──
// 后端契约（lead 并行实现，这里按契约 mock）：
//   PATCH /export-invoices/:id/customer  body { customer_id, sync_customer_name? }，仅 ADMIN/FINANCE，已收汇锁定也可用；
//   GET /export-invoices 列表 items 增加 customer_label（当前归属客户名，可为 null）；
//   GET /export-invoices/order-options 每行增加 customer_id/customer_name（订单客户）。
describe('需求5 出口发票客户归类错位修复', () => {
  const fileEvent = () => ({ target: { files: [new File(['x'], 'invoice.pdf')], value: '' } });
  const imported = { invoice_no: 'INV-MATCH-1', invoice_date: '2026-12-08', currency: 'USD', source_url: '/uploads/a.pdf', items: [{ amount: 100, style_no: 'A' }] };
  const invoiceRow = {
    id: '88', invoice_no: 'INV-EUR-12', created_by: '15', currency: 'EUR', total_amount: '25.4321',
    customer_id: '91', customer_label: 'ACME SRL', customer_name: 'ACME SRL', edit_version: 'a'.repeat(64),
    receipt_count: 0, receipts: [], items: [{ id: 7, style_no: 'A', amount: '12.4321' }],
  };

  it('上传识别按客户名称（name）精确匹配，自动填「客户（应收归类）」；客户列表未加载时先搜索再匹配', async () => {
    // 挂载时客户列表还没加载到（第一页为空），识别后按关键词搜索才拿到客户
    mockCustomers
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValue({ data: [{ id: '30', name: 'TARCO', legal_name: null }] });
    mockImport.mockResolvedValueOnce({ data: { ...imported, customer_name: '  tarco ' } });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.openCreate();
    await w.vm.importSource(fileEvent());
    await flushPromises();
    expect(w.vm.form.customer_id).toBe(30);
    expect(w.vm.selectedCustomerLabel).toBe('TARCO');
    expect(w.text()).not.toContain('未匹配到客户');
    expect(mockCustomers).toHaveBeenCalledWith(expect.objectContaining({ page: 1, size: 100, keyword: 'tarco' }));
  });

  it('上传识别按客户法定名称（legal_name）精确匹配（忽略大小写/首尾空格），后端关键词搜不到时补一页客户再匹配', async () => {
    mockCustomers
      .mockResolvedValueOnce({ data: [] })   // 挂载时还没加载到客户
      .mockResolvedValueOnce({ data: [] })   // 关键词搜索（后端不检索 legal_name）
      .mockResolvedValue({ data: [{ id: '91', name: 'ACME SRL', legal_name: 'ACME SRL LIMITED' }] }); // 补一页全量客户
    mockImport.mockResolvedValueOnce({ data: { ...imported, customer_name: ' acme srl limited ' } });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.openCreate();
    await w.vm.importSource(fileEvent());
    await flushPromises();
    expect(w.vm.form.customer_id).toBe(91);
    expect(w.vm.selectedCustomerLabel).toBe('ACME SRL');
    expect(w.text()).not.toContain('未匹配到客户');
  });

  it('识别出的抬头匹配不到客户时置空并高亮提示；保存前再确认，确认后仍可保存（不静默存成错位）', async () => {
    mockCustomers.mockResolvedValue({ data: [{ id: '21', name: 'BDS', legal_name: null }] });
    mockImport.mockResolvedValueOnce({ data: { ...imported, customer_name: 'UNKNOWN BUYER' } });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.openCreate();
    await w.vm.importSource(fileEvent());
    await flushPromises();
    expect(w.vm.form.customer_id).toBeUndefined();
    expect(w.vm.form.customer_name).toBe('UNKNOWN BUYER');
    expect(w.text()).toContain('未匹配到客户，请手工选择『客户（应收归类）』');
    w.vm.checkedImport = true;
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    try {
      await w.vm.doCreate();
      expect(confirm).toHaveBeenCalledOnce();
      expect(confirm.mock.calls[0][0]).toContain('未匹配到客户');
      const dto = mockCreate.mock.calls[0][0];
      expect(dto.customer_name).toBe('UNKNOWN BUYER');
      expect(dto.customer_id).toBeUndefined();
    } finally { confirm.mockRestore(); }
  });

  it('抬头客户与所选「客户（应收归类）」不一致时显示醒目警示，选回一致客户后消失', async () => {
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.openCreate();
    w.vm.form.customer_name = 'ACME SRL';
    w.vm.form.customer_id = 21; // BDS
    await flushPromises();
    expect(w.text()).toContain('发票抬头「ACME SRL」与应收归属客户「BDS」不一致，请确认『客户（应收归类）』');
    w.vm.form.customer_id = 91; // ACME SRL
    await flushPromises();
    expect(w.text()).not.toContain('与应收归属客户「ACME SRL」不一致');
  });

  it('所选订单客户与抬头不一致也在警示中体现（orderOptions 新增 customer_id/customer_name）', async () => {
    mockOrders.mockResolvedValue({ data: [
      { id: '7', order_no: 'O-7', style_no: 'A', customer_id: '21', customer_name: 'BDS' },
      { id: '8', order_no: 'O-8', style_no: 'B', customer_id: '30', customer_name: 'TARCO' },
    ] });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.openCreate();
    w.vm.form.customer_name = 'ACME SRL';
    w.vm.form.customer_id = 30; // TARCO：抬头与应收归属不一致
    const line = w.vm.form.items[0];
    line.order_id = 7;
    w.vm.onPickOrder(line, 7); // 订单客户 BDS：与抬头、应收归属都不同
    await flushPromises();
    expect(w.text()).toContain('与应收归属客户「TARCO」不一致');
    expect(w.text()).toContain('所选订单客户为「BDS」');
    // 订单客户与所选归属相同（customer_id 命中）→ 订单不再是矛盾点
    line.order_id = 8;
    w.vm.onPickOrder(line, 8); // 订单客户 TARCO = 已选归属客户 30
    await flushPromises();
    expect(w.text()).not.toContain('所选订单客户');
    // 抬头与归属一致、但订单客户不一致时，警示里也要点出订单客户
    w.vm.form.customer_name = 'BDS';
    w.vm.form.customer_id = 21;
    line.order_id = 8;
    w.vm.onPickOrder(line, 8);
    await flushPromises();
    expect(w.text()).toContain('与所选订单客户「TARCO」不一致（应收归属：BDS）');
  });

  it('列表「抬头客户」列直接显示抬头客户（与按客户应收口径一致，不再显示错位「应收归属」标签）；按抬头客户下钻精确传 customer_name', async () => {
    const mismatched = { ...invoiceRow, customer_name: 'FASHION BUSINESS COMERCIO DE ROUPAS LTDA', customer_label: 'DATEX INTERNATIONAL LIMITED' };
    mockList.mockResolvedValue({ data: [mismatched], total: 1 });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    expect(w.get('.invoice-register').text()).toContain('FASHION BUSINESS COMERCIO DE ROUPAS LTDA');
    expect(w.get('.invoice-register').text()).not.toContain('应收归属：');

    mockList.mockClear();
    w.vm.showCustomerInvoices({ customer_id: null, customer_name: 'FASHION BUSINESS COMERCIO DE ROUPAS LTDA', customer: 'FASHION BUSINESS COMERCIO DE ROUPAS LTDA' });
    await flushPromises();
    expect(mockList).toHaveBeenCalledWith(expect.objectContaining({
      customer_name: 'FASHION BUSINESS COMERCIO DE ROUPAS LTDA',
    }));
    w.unmount();
  });

  it('已收汇锁定的错位发票：FINANCE 操作列仍有「修改归属客户」，确认后调新接口并刷新列表与按客户应收', async () => {
    const locked = { ...invoiceRow, customer_name: 'ACME LOGISTICS', customer_label: 'ACME SRL', receipt_count: 1, receipts: [{ id: 15, amount: 100, receipt_date: '2026-12-01', receipt_type: 'GENERAL' }] };
    mockList.mockResolvedValue({ data: [locked], total: 1 });
    mockGet.mockResolvedValue({ data: locked });
    mockUpdateCustomer.mockResolvedValue({ data: { ...locked, customer_id: 30, customer_label: 'TARCO', customer_name: 'TARCO' } });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.$.setupState.view = 'receivables';
    w.vm.onViewChange('receivables');
    await flushPromises();
    mockRec.mockClear();
    // 已收汇锁定 → 修改/删除不显示，但修正归属入口仍可用
    const buttons = w.findAll('button').map((b: any) => b.text());
    expect(buttons).not.toContain('修改');
    const assignButton = w.findAll('button').find((b: any) => b.text() === '修改归属客户');
    expect(assignButton).toBeDefined();
    await assignButton.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('同步更新抬头客户');
    w.vm.assignCustomerId = 30;
    w.vm.onAssignCustomerChange(30);
    w.vm.assignSyncName = true;
    await w.vm.doAssignCustomer();
    expect(mockUpdateCustomer).toHaveBeenCalledWith(88, { customer_id: 30, sync_customer_name: true });
    expect(w.vm.assignVisible).toBe(false);
    expect(mockList).toHaveBeenCalledTimes(2); // 挂载 + 成功后刷新列表
    expect(mockRec).toHaveBeenCalledTimes(1);  // 当前在「按客户应收」也要刷新
  });

  it('修改归属客户失败提示后端 msg 且弹窗保留；只有 ADMIN/FINANCE 有入口', async () => {
    mockList.mockResolvedValue({ data: [invoiceRow], total: 1 });
    mockUpdateCustomer.mockRejectedValueOnce({ response: { data: { msg: '目标客户不存在' } } });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.openAssignCustomer(invoiceRow);
    w.vm.assignCustomerId = 30;
    w.vm.onAssignCustomerChange(30);
    await w.vm.doAssignCustomer();
    expect(mockErr).toHaveBeenCalledWith('目标客户不存在');
    expect(w.vm.assignVisible).toBe(true);
    expect(w.vm.assignError).toBe('目标客户不存在');
    w.unmount();

    const admin: any = mountAs(UserRole.ADMIN);
    await flushPromises();
    expect(admin.findAll('button').some((b: any) => b.text() === '修改归属客户')).toBe(true);
    admin.unmount();

    const biz: any = mountAs(UserRole.BUSINESS);
    await flushPromises();
    expect(biz.findAll('button').some((b: any) => b.text() === '修改归属客户')).toBe(false);
    biz.unmount();
  });
});


describe('发票登记按订单 PO 对应款项明细', () => {
  const po_options = [
    { po_no: '001', bds_order_no: 'BDS-01', order_qty: 1500 },
    { po_no: '002', bds_order_no: 'BDS-02', order_qty: 900 },
  ];
  const order = { id: 81, style_no: 'ST', order_no: 'O-81', order_qty: 2400, po_options };
  const quotes = [
    { ...po_options[0], unit_price: 8.1234, currency: 'USD' },
    { ...po_options[1], unit_price: 56, currency: 'CNY' },
    { po_no: '003', bds_order_no: 'BDS-03', order_qty: 500, unit_price: 9, currency: 'USD' },
  ];
  const multiPriceOrder = { ...order, po_options: quotes, unit_price: 123, currency: 'USD' };

  it('同款多价不沿用整单单价，按 PO 带出币种、价格和下单量，开票件数独立', async () => {
    mockOrders.mockResolvedValue({ data: [multiPriceOrder] });
    const w: any = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      w.vm.openCreate();
      w.vm.form.invoice_no = 'EX-PO-CNY';
      const line = w.vm.form.items[0];
      Object.assign(line, { order_id: 81, quantity: 17 });
      w.vm.onPickOrder(line, 81);
      expect(line.unit_price).toBeUndefined();
      w.vm.onPickPo(line, '001');
      expect(line).toMatchObject({ unit_price: 8.1234, order_qty: 1500, quantity: 17, amount: 138.0978 });
      w.vm.onPickPo(line, '003');
      expect(line).toMatchObject({ unit_price: 9, order_qty: 500, quantity: 17, amount: 153 });
      w.vm.onPickPo(line, '002');
      expect(w.vm.form.currency).toBe('CNY');
      expect(line).toMatchObject({ unit_price: 56, order_qty: 900, quantity: 17, amount: 952 });
      await w.vm.doCreate();
      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ currency: 'CNY', items: [
        expect.objectContaining({ po_no: '002', unit_price: 56, quantity: 17, amount: 952 }),
      ] }));
    } finally { w.unmount(); }
  });

  it('不同币种不合计或保存，移除冲突行后可按剩余币种开票', async () => {
    mockOrders.mockResolvedValue({ data: [{ ...multiPriceOrder, po_no: '002', bds_order_no: 'BDS-02' }] });
    const w: any = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      w.vm.openCreate();
      w.vm.form.invoice_no = 'EX-TWO';
      const rows = w.vm.form.items;
      rows.push(w.vm.newItem());
      for (const line of rows) {
        Object.assign(line, { order_id: 81, quantity: 3 });
        w.vm.onPickOrder(line, 81);
      }
      expect(w.vm.form.currency).toBe('CNY');
      expect(w.vm.itemsTotal).toBe(336);
      w.vm.onPickPo(rows[1], '003');
      expect(w.vm.currencyIssue).toContain('第 2 行');
      expect(w.vm.itemsTotal).toBe(0);
      await w.vm.doCreate();
      expect(mockCreate).not.toHaveBeenCalled();
      w.vm.removeItem(0);
      expect(w.vm.form.currency).toBe('USD');
      expect(w.vm.itemsTotal).toBe(27);
      await w.vm.doCreate();
      expect(mockCreate).toHaveBeenCalledTimes(1);
    } finally { w.unmount(); }
  });

  it('导入发票按原件优先，不用新报价覆盖票面单价或总额，缺价且无金额时才补价', async () => {
    const item = { order_id: 81, order_label: 'O-81', style_no: 'ST', po_options: quotes, quantity: 2 };
    mockImport.mockResolvedValueOnce({ data: { invoice_no: 'EX-SOURCE', currency: 'USD', source_url: '/a.pdf', items: [
      { ...item, po_no: '001', unit_price: 8, amount: 16 },
      { ...item, po_no: '003', amount: 20 },
      { ...item, po_no: '003' },
      { ...item, po_no: '002', amount: 120 },
    ] } });
    const w: any = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      w.vm.openCreate();
      await w.vm.importSource({ target: { files: [new File(['data'], 'test.xlsx')], value: '' } });
      const rows = w.vm.form.items;
      expect(rows[0]).toMatchObject({ unit_price: 8, amount: 16 });
      expect(rows[1]).toMatchObject({ unit_price: undefined, amount: 20 });
      expect(rows[2]).toMatchObject({ unit_price: 9, amount: 18 });
      expect(w.vm.currencyIssue).toContain('第 4 行');
      expect(w.vm.form.currency).toBe('USD');
    } finally { w.unmount(); }
  });

  it('整单搜索不代选第一个 PO，选择后带出该行 BDS 和下单数量，原开票件数不变', async () => {
    mockOrders.mockResolvedValue({ data: [order] });
    const w: any = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      w.vm.openCreate();
      w.vm.form.invoice_no = 'TEST-01';
      const line = w.vm.form.items[0];
      Object.assign(line, { order_id: 81, quantity: 893, unit_price: 8.2 });
      w.vm.onPickOrder(line, 81);
      expect(line).toMatchObject({ po_no: '', bds_order_no: '', order_qty: undefined, amount: 7322.6 });
      await w.vm.doCreate();
      expect(mockCreate).not.toHaveBeenCalled();
      expect(w.vm.formError).toContain('第 1 行请选择对应的 PO 号');
      mockOrders.mockResolvedValueOnce({ data: [] });
      await w.vm.searchOrders('下一张订单');
      await w.get('select[aria-label="PO号"]').setValue('002');
      expect(w.vm.formError).toBe('');
      expect(line).toMatchObject({ po_no: '002', bds_order_no: 'BDS-02', order_qty: 900, quantity: 893, amount: 7322.6 });
      await w.vm.doCreate();
      const saved = mockCreate.mock.calls[0][0].items[0];
      expect(saved).toMatchObject({ order_id: 81, po_no: '002', bds_order_no: 'BDS-02', quantity: 893, amount: 7322.6 });
      expect(saved).not.toHaveProperty('source_item_id');
      expect(saved).not.toHaveProperty('po_options');
    } finally { w.unmount(); }
  });

  it('多个 PO 共用同一个 BDS，或旧单只补齐了部分 PO 时，不自动分配开票件数', async () => {
    const w: any = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      const shared = w.vm.newItem({
        order_id: 81, bds_order_no: 'BDS-01', quantity: 893,
        po_options: po_options.map(po => ({ ...po, bds_order_no: 'BDS-01' })),
      });
      const incomplete = w.vm.newItem({
        order_id: 81, quantity: 893,
        po_options: [po_options[0], { po_no: null, bds_order_no: null, order_qty: 900 }],
      });
      for (const line of [shared, incomplete]) {
        expect(line).toMatchObject({ po_no: '', order_qty: undefined, quantity: 893 });
        expect(w.vm.needsPo(line)).toBe(true);
      }
    } finally { w.unmount(); }
  });

  it('按 PO 精确搜索自动选中。手填 BDS 唯一匹配时优先采用，切换公司清除旧订单选项', async () => {
    mockOrders.mockResolvedValue({ data: [{ ...order, po_no: '001', bds_order_no: 'BDS-01' }] });
    mockOrderSource.mockResolvedValue({ data: { id: 2 } });
    const w: any = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      w.vm.openCreate();
      const line = w.vm.form.items[0];
      w.vm.onPickOrder(line, 81);
      expect(line).toMatchObject({ po_no: '001', bds_order_no: 'BDS-01', order_qty: 1500, quantity: undefined });
      const manual = w.vm.newItem({ bds_order_no: ' bds-02 ', quantity: 893 });
      w.vm.onPickOrder(manual, 81);
      expect(manual).toMatchObject({ po_no: '002', bds_order_no: 'BDS-02', order_qty: 900, quantity: 893 });
      w.vm.changeOrderSource(2);
      expect(line).toMatchObject({ po_options: [], order_qty: undefined });
    } finally { w.unmount(); }
  });

  it('导入同一订单的两行按各自 PO 带入 BDS，旧单未拆分的 PO 不显示整张订单数量', async () => {
    const choices = [po_options[0], { ...po_options[1], order_qty: null }];
    const item = { order_id: 81, order_label: 'O-81', order_qty: 2400, po_options: choices, style_no: 'ST' };
    mockImport.mockResolvedValueOnce({ data: { invoice_no: 'TEST-02', items: [
      { ...item, po_no: '001', quantity: 1491 }, { ...item, po_no: '002', quantity: 893 },
    ] } });
    const w: any = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      w.vm.openCreate();
      await w.vm.importSource({ target: { files: [new File(['data'], 'test.xlsx')], value: '' } });
      expect(w.vm.form.items[0]).toMatchObject({ po_no: '001', bds_order_no: 'BDS-01', order_qty: 1500, quantity: 1491 });
      expect(w.vm.form.items[1]).toMatchObject({ po_no: '002', bds_order_no: 'BDS-02', order_qty: undefined, quantity: 893 });
      const extra = w.vm.newItem();
      w.vm.onPickOrder(extra, 81);
      expect(extra).toMatchObject({ po_no: '', bds_order_no: '', order_qty: undefined });
    } finally { w.unmount(); }
  });

  it('编辑后仅保留的原始行提交来源编号，新增行不携带编号', async () => {
    const invoice = { id: 17, invoice_no: 'TEST-03', edit_version: 'v1', items: [
      { id: '73', order_id: '81', style_no: 'ST', po_no: '002', po_options, order_qty: 2400, quantity: 893, amount: '7322.60' },
    ] };
    mockGet.mockResolvedValue({ data: invoice });
    const w: any = mountAs(UserRole.FINANCE);
    try {
      await flushPromises();
      await w.vm.openEdit(invoice);
      const line = w.vm.form.items[0];
      expect(line).toMatchObject({ po_no: '002', bds_order_no: 'BDS-02', order_qty: 900, quantity: 893 });
      w.vm.onPickPo(line, '001');
      w.vm.form.items.push(w.vm.newItem({ style_no: '手工补款', amount: 20 }));
      await w.vm.doCreate();
      const saved = mockUpdate.mock.calls[0][1].items;
      expect(saved[0]).toMatchObject({ source_item_id: 73, order_id: 81, po_no: '001', bds_order_no: 'BDS-01', quantity: 893 });
      expect(saved[1]).not.toHaveProperty('source_item_id');
    } finally { w.unmount(); }
  });
});

describe('达泰发票关联滔远订单', () => {
  const order = { order_id: 55, order_label: 'O-55', style_no: 'I27.105.00563', amount: 19800, po_no: 'PO-1' };
  it('切换订单公司时清除旧关联，保留已填发票金额，按选中主体导入及保存', async () => {
    mockOrderSource.mockResolvedValue({ data: { id: 2 } });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.openCreate();
    expect(w.vm.costOrderSource).toBe(2);
    Object.assign(w.vm.form.items[0], { order_id: 3, order_qty: 100, amount: 21 });
    w.vm.changeOrderSource(2);
    expect(w.vm.form.items[0]).toMatchObject({ order_id: undefined, order_qty: undefined, amount: 21 });
    expect(mockOrders).toHaveBeenLastCalledWith('', 2);
    w.vm.form.invoice_no = 'S26DTX0107';
    await w.vm.doCreate();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(w.vm.formError).toContain('滔远订单');
    w.vm.form.invoice_no = '';
    w.vm.form.items[0].amount = undefined;
    const file = new File(['input'], '0107.xlsx');
    mockImport.mockResolvedValueOnce({ data: { invoice_no: 'S26DTX0107', items: [order] } });
    await w.vm.importSource({ target: { files: [file], value: '' } });
    expect(mockImport).toHaveBeenCalledWith(file, 2);
    await w.vm.doCreate();
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ order_company_id: 2,
      items: [expect.objectContaining({ order_id: 55, po_no: 'PO-1', amount: 19800 })] }));
    w.vm.openCreate();
    expect(w.vm.orderSourceId).toBeUndefined();
    w.unmount();
  });

  it('编辑时恢复原单主体，无权限的业务员不提供切换入口', async () => {
    const invoice = { id: 9, invoice_no: 'S26DTX0107', edit_version: 'v1',
      items: [{ ...order, order_no: 'O-55', order_company_id: 2, order_company_name: '滔远' }] };
    mockGet.mockResolvedValue({ data: invoice });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    await w.vm.openEdit(invoice);
    expect(w.vm.orderSourceId).toBe(2);
    await w.vm.doCreate();
    expect(mockUpdate).toHaveBeenCalledWith(9, expect.objectContaining({ order_company_id: 2 }));
    w.unmount();
    mockOrderSource.mockClear();
    const biz: any = mountAs(UserRole.BUSINESS);
    await flushPromises();
    expect(mockOrderSource).not.toHaveBeenCalled();
    expect(biz.vm.costOrderSource).toBeNull();
    biz.unmount();
  });
});
