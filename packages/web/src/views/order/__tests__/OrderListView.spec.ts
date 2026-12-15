import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessageBox } from 'element-plus';
import OrderListView from '../OrderListView.vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';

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

async function mountView(role: UserRole = UserRole.ADMIN) {
  setActivePinia(createPinia());
  useAuthStore().setAuth({ access_token: 'tok', role, real_name: '测试用户' });
  mockList.mockResolvedValue({ data: [{ id: 7, order_no: 'O-20260805-001', currency: 'CNY', unit_price: 12 }], total: 1 });
  const w = mount(OrderListView, {
    global: {
      plugins: [ElementPlus],
      // ElDropdown 在 jsdom 里会递归更新（打印/生成合同两个下拉），本用例只关心 doCopy，直接 stub 掉
      stubs: { ...commonStubs, ElDropdown: true, ElDropdownMenu: true, ElDropdownItem: true },
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  return w;
}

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

  it('B026 有权限且是草稿时双击照常进编辑；非草稿进查看', async () => {
    const w: any = await mountView();
    w.vm.onRowDblclick({ id: 7, status: 'DRAFT' });
    expect(mockPush).toHaveBeenLastCalledWith({ name: 'OrderEdit', params: { id: 7 } });
    w.vm.onRowDblclick({ id: 8, status: 'CONFIRMED' });
    expect(mockPush).toHaveBeenLastCalledWith({ name: 'OrderView', params: { id: 8 } });
  });

  it('原单编辑适用于未结清的在办订单，待审、完成和结清时不可改',async()=>{
    const w:any=await mountView(UserRole.BUSINESS);
    const editable=(row:any)=>w.vm.orderActions(row).some((a:any)=>a.label==='编辑'&&!a.hidden);
    for(const status of ['CONFIRMED','CONTRACTED','PRODUCING'])expect(editable({status})).toBe(true);
    expect(editable({status:'DONE'})).toBe(false);
    expect(editable({status:'CONTRACTED',settled_at:'2026-12-15'})).toBe(false);
    expect(editable({status:'PRODUCING',approval_status:'PENDING'})).toBe(false);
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
