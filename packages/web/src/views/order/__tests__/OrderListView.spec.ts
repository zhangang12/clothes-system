import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessageBox } from 'element-plus';
import OrderListView from '../OrderListView.vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';
import { exportToXlsx } from '@/utils/__tests__/xlsxTestKit';

const mockPush = vi.fn();
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useRoute: () => ({ params: {}, query: {} }),
}));

const mockList = vi.fn();
const mockCopy = vi.fn();
const mockRemove = vi.fn();
vi.mock('@/api/order', () => ({
  orderApi: {
    list: (...a: any[]) => mockList(...a),
    get: vi.fn(), copy: (...a: any[]) => mockCopy(...a),
    remove: (...a: any[]) => mockRemove(...a), advance: vi.fn(), revert: vi.fn(), importBatch: vi.fn(),
  },
}));
vi.mock('@/api/contract', () => ({ contractApi: { generateFromOrder: vi.fn() } }));
vi.mock('@/api/quote', () => ({ quoteApi: { list: vi.fn() } }));

// 确认框一律放行，把测试焦点留在「守卫拦没拦住第二次请求」上
vi.mock('element-plus', async () => {
  const actual: any = await vi.importActual('element-plus');
  return {
    ...actual,
    ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
    ElMessageBox: { confirm: vi.fn().mockResolvedValue('confirm'), alert: vi.fn().mockResolvedValue(undefined) },
  };
});

async function mountView(role: UserRole = UserRole.ADMIN, realTable = false) {
  setActivePinia(createPinia());
  useAuthStore().setAuth({ access_token: 'tok', role, real_name: '测试用户' });
  mockList.mockResolvedValue({ data: [{ id: 7, order_no: 'O-20260805-001', currency: 'CNY', unit_price: 12 }], total: 1 });
  const w = mount(OrderListView, {
    global: {
      plugins: [ElementPlus],
      // ElDropdown 在 jsdom 里会递归更新（打印/生成合同两个下拉），本用例只关心 doCopy，直接 stub 掉
      stubs: { ...commonStubs, ...(realTable && { ElTable: false, ElTableColumn: false }),
        ElDropdown: true, ElDropdownMenu: true, ElDropdownItem: true, RuleHint: true },
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  return w;
}

describe('订单列表 · 同一订单按 PO 对照开票数量', () => {
  const order = {
    id: 7, order_no: 'O-20260812-004', status: 'CONTRACTED', style_no: 'I27.340.07736',
    customer_po: 'Q-20260812-004', qty_total: 2400, currency: 'USD', unit_price: '8.2000', total_amount: '19680.00',
    po_details: [
      { po_no: '6800183718', bds_order_no: null, order_qty: 1500, invoice_qty: 1491 },
      { po_no: '6800183719', bds_order_no: null, order_qty: 900, invoice_qty: 893 },
    ],
  };
  const poCells = (w: any) => w.findAll('td.order-po-cell').map((cell: any) =>
    cell.findAll('.po-value').map((v: any) => v.text()));

  it('多张订单共用表头，订单编号仍可排序，买家、交期、业务员及操作只显示一次', async () => {
    const w: any = await mountView(UserRole.ADMIN, true);
    try {
      const first = { ...order, middleman_name: '贸易公司', buyer_name: '最终客户', delivery_date: '2026-10-15', salesperson: '业务甲' };
      const second = { ...order, id: 8, order_no: 'O-20260813-005', po_details: [order.po_details[0]] };
      mockList.mockResolvedValueOnce({ data: [second, first], total: 2 });
      await w.vm.load();
      const table = w.get('.order-register');
      expect(table.findAll('thead tr')).toHaveLength(1);
      expect(table.findAll('th.order-po-cell, th.order-price-cell').map((h: any) => h.text()))
        .toEqual(['款号', 'PO号', 'BDS订单号', '下单数量', '开票数量', '单品单价', '下单金额']);
      await table.get('th.order-id .sort-caret.ascending').trigger('click');
      await vi.waitFor(() => expect(table.findAll('td.order-id').map((c: any) => c.text()))
        .toEqual([first.order_no, second.order_no]));
      const rows = table.findAll('tr.el-table__row');
      expect(rows).toHaveLength(2);
      expect(rows[0].get('.order-customer').text()).toBe('贸易公司 / 最终客户');
      expect(rows[0].get('.order-due').text()).toBe(first.delivery_date);
      expect(rows[0].get('.order-owner').text()).toBe(first.salesperson);
      expect(rows[0].findAll('.doc-action-cell')).toHaveLength(1);
      expect(rows[0].findAll('.po-line')).toHaveLength(3 * 7);
      expect(rows[1].findAll('.po-line')).toHaveLength(7);
    } finally { w.unmount(); }
  });

  it('按 PO 或 BDS 订单号搜索后保留整单，两行明细只用一个复选框，合计区分 2400 件与 2384 件', async () => {
    const w: any = await mountView(UserRole.ADMIN, true);
    try {
      mockList.mockResolvedValueOnce({ data: [order], total: 1 });
      w.vm.query.page = 3;
      w.vm.query.keyword = '6800183719';
      w.vm.search();
      await vi.waitFor(() => expect(w.text()).toContain(order.order_no));
      expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, keyword: '6800183719' }));
      expect(w.findAll('.el-table__row')).toHaveLength(1);
      expect(w.findAll('.el-table__row .el-checkbox')).toHaveLength(1);
      expect(poCells(w)).toEqual([
        [order.style_no, order.style_no, '合计'], ['6800183718', '6800183719', ''], ['—', '—', ''],
        ['1500', '900', '2400'], ['1491', '893', '2384'],
      ]);
      expect(w.text()).not.toContain(order.customer_po);
      expect(w.text().match(/19680\.00/g)).toHaveLength(1);
      expect(w.vm.sortableLocal).toBe(true);
      await w.get('.el-table__row input[type=checkbox]').setValue(true);
      expect(w.vm.selected.map((r: any) => r.id)).toEqual([7]);
    } finally { w.unmount(); }
  });

  it('无法定位 PO 的发票单独标记待核对，0 与缺失分开，旧单下单合计沿用订单总数', async () => {
    const w: any = await mountView(UserRole.ADMIN, true);
    try {
      const po_details = [
        { po_no: 'P1', bds_order_no: '001', order_qty: null, invoice_qty: 0 },
        { po_no: 'P2', bds_order_no: '002', order_qty: null, invoice_qty: 20 },
        { po_no: null, bds_order_no: null, order_qty: null, invoice_qty: 4, unmatched: true },
      ];
      w.vm.query.keyword = '002';
      mockList.mockResolvedValueOnce({ data: [{ ...order, po_details }], total: 21 });
      await w.vm.load();
      await vi.waitFor(() => expect(w.text()).toContain('待核对'));
      expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '002' }));
      expect(w.vm.sortableLocal).toBe(false);
      expect(w.get('.po-warning').text()).toBe('待核对');
      expect(poCells(w).slice(2)).toEqual([
        ['001', '002', '—', ''], ['—', '—', '—', '2400'], ['0', '20', '4', '24'],
      ]);
      mockList.mockResolvedValueOnce({ data: [{ ...order, po_details: [
        po_details[0], { ...po_details[1], invoice_qty: null },
      ] }], total: 1 });
      await w.vm.load();
      await vi.waitFor(() => expect(poCells(w)[4]).toEqual(['0', '—', '—']));
    } finally { w.unmount(); }
  });

  it('不同单价、币种对齐各自 PO，金额分币种合计，Excel 不重复导出合计行', async () => {
    const w: any = await mountView(UserRole.ADMIN, true);
    try {
      URL.createObjectURL = vi.fn(() => 'blob:x');
      URL.revokeObjectURL = vi.fn();
      const record = { ...order, total_amount: null, po_details: [
        {...order.po_details[0], currency:'USD', unit_price:8.2, amount:12300},
        {...order.po_details[1], currency:'CNY', unit_price:56.75, amount:51075},
      ], po_totals:[{currency:'USD',amount:12300},{currency:'CNY',amount:51075}] };
      mockList.mockResolvedValue({data:[record],total:1});
      await w.vm.load();
      const cells = w.findAll('td.order-price-cell').map((c:any) => c.findAll('.po-value').map((v:any) => v.text()));
      expect(cells).toEqual([['USD 8.2000','CNY 56.7500','',''], ['USD 12300.00','CNY 51075.00','USD 12300.00','CNY 51075.00']]);
      const {ws} = await exportToXlsx(() => w.vm.exportOrders());
      expect(ws.rowCount).toBe(4);
      expect([3,4].map(i => ['J','K','L'].map(key=>ws.getCell(key+i).value)))
        .toEqual([[8.2,'USD',12300],[56.75,'CNY',51075]]);
    } finally { w.unmount(); }
  });

  it('Excel 读取全部筛选页，款号与订单号保留前导零，PO 数量可求和，单价和金额只写一次', async () => {
    const w: any = await mountView();
    try {
      URL.createObjectURL = vi.fn(() => 'blob:x');
      URL.revokeObjectURL = vi.fn();
      w.vm.query.keyword = '07736';
      mockList.mockResolvedValueOnce({ data: [order], total: 2 })
        .mockResolvedValueOnce({ data: [{ ...order, id: 8, order_no: 'O-8', style_no: '007736',
          po_details: [{ po_no: '0001', bds_order_no: '002', order_qty: 2400, invoice_qty: 0 }] }], total: 2 });
      const { name, ws } = await exportToXlsx(() => w.vm.exportOrders());
      expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '07736', page: 2, size: 100 }));
      expect(name).toBe('订单.xlsx');
      expect(ws.rowCount).toBe(5);
      const col = (key: string) => [3, 4, 5].map(r => ws.getCell(key + r).value);
      expect(col('B')).toEqual([order.style_no, order.style_no, '007736']);
      expect(col('C')).toEqual(['6800183718', '6800183719', '0001']);
      expect(col('D')[2]).toBe('002');
      expect(col('E')).toEqual([1500, 900, 2400]);
      expect(col('F')).toEqual([1491, 893, 0]);
      expect(col('I')).toEqual([2400, '', 2400]);
      expect(col('J')).toEqual([8.2, '', 8.2]);
      expect(col('L')).toEqual([19680, '', 19680]);
    } finally { w.unmount(); }
  });
});

describe('OrderListView · 复制防连点（2026-08-04 反馈 #09 同型）', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('连点两次复制，只发出一次 copy 请求——后端 copy 无幂等，放行两次就真出两张连号草稿', async () => {
    const w: any = await mountView();
    let resolve!: (v: any) => void;
    mockCopy.mockReturnValue(new Promise((r) => { resolve = r; }));
    const row = { id: 7, order_no: 'O-20260805-001' };
    const p1 = w.vm.doCopy(row);
    const p2 = w.vm.doCopy(row);           // 第一次还在飞行中
    await new Promise((r) => setTimeout(r, 0));
    expect(mockCopy).toHaveBeenCalledTimes(1);
    resolve({ data: { order_no: 'O-20260805-002' } });
    await Promise.all([p1, p2]);
  });

  it('一次结束后可以再复制（守卫只挡并发，不是一次性开关）', async () => {
    const w: any = await mountView();
    mockCopy.mockResolvedValue({ data: { order_no: 'O-2' } });
    const row = { id: 7, order_no: 'O-1' };
    await w.vm.doCopy(row);
    await w.vm.doCopy(row);
    expect(mockCopy).toHaveBeenCalledTimes(2);
  });

  it('复制失败后守卫复位，不会把按钮永久卡死', async () => {
    const w: any = await mountView();
    mockCopy.mockRejectedValueOnce(new Error('boom'));
    await w.vm.doCopy({ id: 7, order_no: 'O-1' });
    mockCopy.mockResolvedValue({ data: { order_no: 'O-2' } });
    await w.vm.doCopy({ id: 7, order_no: 'O-1' });
    expect(mockCopy).toHaveBeenCalledTimes(2);
  });
});

describe('OrderListView · 2026-09-20 审查', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('业务员只可删除本人未被引用的草稿，保留管理员和主管跨创建人权限', async () => {
    const w: any = await mountView(UserRole.BUSINESS);
    const auth=useAuthStore();
    const token='x.'+btoa(JSON.stringify({sub:18}))+'.y';
    auth.setAuth({ access_token: token, role: UserRole.BUSINESS, real_name:'测试业务员' });
    expect(w.vm.canDeleteDraft({status:'DRAFT',created_by:'18'})).toBe(true);
    expect(w.vm.canDeleteDraft({status:'DRAFT',created_by:19})).toBe(false);
    expect(w.vm.canDeleteDraft({status:'CONFIRMED',created_by:18})).toBe(false);
    await w.vm.removeDraft({ id:8, status:'DRAFT', created_by:18, delete_blocked_by:['HT-1'] });
    expect(mockRemove).not.toHaveBeenCalled();
    await w.vm.removeDraft({ id:9, order_no:'T-009', status:'DRAFT', created_by:18, delete_blocked_by:[] });
    expect(mockRemove).toHaveBeenCalledWith(9);
    auth.setAuth({access_token:token,role:UserRole.SUPERVISOR,real_name:'测试主管'});
    expect(w.vm.canDeleteDraft({status:'DRAFT',created_by:19})).toBe(true);
  });
  // ── B026：编辑按钮与行双击没有 canEdit 守卫，无权角色进了可编辑表单 ──
  it('B026 无编辑权限时双击行进「查看」而不是编辑表单', async () => {
    const w: any = await mountView(UserRole.SHIPPING);
    expect(w.vm.canEdit).toBe(false);
    w.vm.onRowDblclick({ id: 7, status: 'DRAFT' });
    expect(mockPush).toHaveBeenCalledWith({ name: 'OrderView', params: { id: 7 } });
    expect(mockPush).not.toHaveBeenCalledWith({ name: 'OrderEdit', params: { id: 7 } });
  });

  it('B026 双击与编辑按钮一致，未结清订单（含已完成）直接编辑，待审或已结清只查看', async () => {
    const w: any = await mountView();
    for (const status of ['DRAFT', 'CONFIRMED', 'CONTRACTED', 'PRODUCING', 'DONE']) {
      w.vm.onRowDblclick({ id: 7, status });
      expect(mockPush).toHaveBeenLastCalledWith({ name: 'OrderEdit', params: { id: 7 } });
    }
    for (const row of [{ status: 'DONE', settled_at: '2026-12-20' }, { status: 'CONFIRMED', approval_status: 'PENDING' },
      { status: 'CONTRACTED', settled_at: '2026-12-15' }]) {
      w.vm.onRowDblclick({ id: 8, ...row });
      expect(mockPush).toHaveBeenLastCalledWith({ name: 'OrderView', params: { id: 8 } });
    }
  });

  it('原单编辑适用于未结清的订单（含已完成），待审和已结清时不可改',async()=>{
    const w:any=await mountView(UserRole.BUSINESS);
    const editable=(row:any)=>w.vm.orderActions(row).some((a:any)=>a.label==='编辑'&&!a.hidden);
    for(const status of ['CONFIRMED','CONTRACTED','PRODUCING','DONE'])expect(editable({status})).toBe(true);
    expect(editable({status:'DONE',settled_at:'2026-12-20'})).toBe(false);
    expect(editable({status:'CONTRACTED',settled_at:'2026-12-15'})).toBe(false);
    expect(editable({status:'PRODUCING',approval_status:'PENDING'})).toBe(false);
  });

  it('材料合同和加工合同在未结清非草稿订单开放，待审批或已结清时隐藏', async () => {
    const w: any = await mountView(UserRole.BUSINESS);
    try {
      const generate = (row: any) => w.vm.orderActions(row)
        .filter((action: any) => !action.hidden && action.label.startsWith('生成')).map((action: any) => action.label);
      for (const status of ['CONFIRMED', 'CONTRACTED', 'PRODUCING', 'DONE']) {
        expect(generate({ status })).toEqual(['生成材料合同', '生成加工合同']);
        expect(generate({ status, approval_status: 'PENDING' })).toEqual([]);
        expect(generate({ status, settled_at: '2026-12-15' })).toEqual([]);
      }
      expect(generate({ status: 'DRAFT' })).toEqual([]);
      useAuthStore().setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: '测试', menu_keys: ['orders'] });
      expect(generate({ status: 'CONFIRMED' })).toEqual([]);
    } finally { w.unmount(); }
  });

  it('B026 无编辑权限时操作列不出现「编辑」按钮（留「查看」）', async () => {
    const w = await mountView(UserRole.SHIPPING);
    await vi.waitFor(() => expect(w.text()).toContain('O-20260805-001'));
    const texts = w.findAll('button').map((b: any) => b.text());
    expect(texts).not.toContain('编辑');
    expect(texts).toContain('查看');
  });

  // ── B107 同类：点「搜索」不重置页码，翻到第 3 页再搜出空表 ──
  it('B107 点搜索把页码拨回第 1 页（翻页本身不受影响）', async () => {
    const w: any = await mountView();
    w.vm.query.page = 3;
    w.vm.search();
    expect(w.vm.query.page).toBe(1);
  });

  // ── G1 配合项：批量删除被后端拦下时要说清原因 ──
  it('批量删除把后端拦截原因逐条列出来，而不是只报「拦截 N 条」', async () => {
    const w: any = await mountView();
    mockRemove.mockImplementation((id: number) => (id === 7
      ? Promise.reject({ response: { data: { msg: '该订单下还有未删除的合同' } } })
      : Promise.resolve({})));
    w.vm.selected = [{ id: 7, order_no: 'O-1' }, { id: 8, order_no: 'O-2' }];
    await w.vm.batchRemove();
    await vi.waitFor(() => expect(ElMessageBox.alert).toHaveBeenCalled());
    const [body, title] = (ElMessageBox.alert as any).mock.calls.at(-1);
    expect(body).toContain('O-1：该订单下还有未删除的合同');
    expect(title).toContain('成功 1 条');
    expect(title).toContain('拦截 1 条');
  });
});

// ── 2026-10 #76 F 订单「已结清」──
describe('#76 F 订单列表的「已结清」', () => {
  it('后端打上 settled_at 的订单在状态列多一个「已结清」，没打的没有', async () => {
    const w: any = await mountView();
    mockList.mockResolvedValue({ data: [
      { id: 1, order_no: 'O-1', status: 'CONTRACTED', settled_at: '2026-10-08T02:00:00.000Z' },
      { id: 2, order_no: 'O-2', status: 'DONE', settled_at: null },
    ], total: 2 });
    await w.vm.load();
    await w.vm.$nextTick();
    const tags = w.findAll('.el-tag').map((t: any) => t.text());
    expect(tags.filter((t: string) => t === '已结清')).toHaveLength(1);
  });
});

describe('订单列表 · 原地重试', () => {
  it('查询失败移除旧行和已选项，重试成功后可清除无结果筛选', async () => {
    const w: any = await mountView();
    try {
      w.vm.selected = [w.vm.list[0]];
      w.vm.query.keyword = '筛选样例';
      mockList.mockRejectedValueOnce(new Error('offline'));
      await w.vm.load();
      expect(w.text()).toContain('订单列表加载失败');
      expect(w.vm.selected).toEqual([]);
      expect(w.findAll('.el-table__row')).toHaveLength(0);

      mockList.mockResolvedValueOnce({ data: [], total: 0 });
      await w.get('.list-notice button').trigger('click');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '筛选样例' }));
      expect(w.text()).toContain('未找到符合条件的订单');
      expect(w.get('.list-notice button').text()).toBe('清除筛选');
      await w.get('.list-notice button').trigger('click');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(w.vm.query.keyword).toBe('');
      expect(w.vm.list[0].order_no).toBe('O-20260805-001');
      expect(w.find('.list-notice').exists()).toBe(false);
    } finally {
      w.unmount();
    }
  });
});
