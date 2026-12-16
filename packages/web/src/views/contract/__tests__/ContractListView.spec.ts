import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessageBox } from 'element-plus';
import ContractListView from '../ContractListView.vue';
import { contractApi } from '@/api/contract';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';

const mockPush = vi.fn();
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useRoute: () => ({ params: {}, query: {} }),
}));

// 列表行：bigint 主键经 mysql2 出来是字符串，这里按真实响应给字符串 id
const rows = [{ id: '68', contract_no: 'HT-20260801-001', type: 'MATERIAL', portal_status: 'SHIPPING', factory_id: '5', total_amount: '1000.0000' }];
vi.mock('@/api/contract', () => ({
  contractApi: {
    list: vi.fn(() => Promise.resolve({ data: rows, total: 1 })),
    get: vi.fn(), getLogs: vi.fn(), approve: vi.fn(), approveShipment: vi.fn(), push: vi.fn(), recall: vi.fn(), remove: vi.fn(),
  },
}));
vi.mock('@/api/factory', () => ({ factoryApi: { select: vi.fn(() => Promise.resolve({ data: [] })) } }));
vi.mock('@/api/company', () => ({ companyApi: { getDefault: vi.fn() } }));

const mounted: Array<{ unmount: () => void }> = [];
function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: '测试业务' });
  const w = mount(ContractListView, { global: { plugins: [pinia, ElementPlus], stubs: { ...commonStubs, RuleHint: true } } });
  mounted.push(w);
  return w;
}

describe('ContractListView 复制 / 补料跳转（#154）', () => {
  beforeEach(() => { mockPush.mockClear(); });
  afterEach(async () => { await flushPromises(); while (mounted.length) mounted.pop()!.unmount(); });

  // 2026-09-24 #154 YSM：`&copy_from` 写在模板里被当成 HTML 实体「©」，补料合同拿不到原合同 id
  it('补料：带上原合同 parent_id 与 copy_from，地址里不能出现 ©', async () => {
    const w = mountView();
    await flushPromises();
    const btn = w.findAll('button').find((b) => b.text() === '补料');
    expect(btn).toBeTruthy();
    await btn!.trigger('click');
    expect(mockPush).toHaveBeenCalledWith({ path: '/contracts/new', query: { type: 'SUPPLEMENT', parent_id: '68', copy_from: '68' } });
    expect(JSON.stringify(mockPush.mock.calls)).not.toContain('©');
  });

  it('批量推送只选当前页可推送的草稿，金额为零时提示，逐份返回失败单号', async () => {
    const data = ['DRAFT','PUSHED','DRAFT','DRAFT'].map((portal_status,index) => ({
      ...rows[0],id:String(index+1),portal_status,contract_no:'HT-'+index,
      approval_status:index===3?'PENDING':'NONE',total_amount:index===0?'0':'300'
    }));
    vi.mocked(contractApi.list).mockResolvedValueOnce({data});
    vi.mocked(contractApi.push).mockReset().mockResolvedValueOnce({} as any).mockRejectedValueOnce({response:{data:{msg:'数量缺失'}}});
    const confirm=vi.spyOn(ElMessageBox,'confirm').mockResolvedValue('confirm' as any);
    const alert=vi.spyOn(ElMessageBox,'alert').mockResolvedValue('confirm' as any);
    try {
      const w:any=mountView();await flushPromises();
      w.vm.setPicked(w.vm.list);expect(w.vm.picked).toHaveLength(2);
      await Promise.all([w.vm.batchPush(),w.vm.batchPush()]);
      expect(confirm.mock.calls[0][0]).toContain('金额为零');
      expect(vi.mocked(contractApi.push).mock.calls.map(c=>c[0])).toEqual(['1','3']);
      expect(alert.mock.calls[0][0]).toContain('HT-2');
      expect(w.vm.picked).toHaveLength(0);
    } finally {confirm.mockRestore();alert.mockRestore();}
  });

  it('复制：带上源合同 copy_from 与类型', async () => {
    const w = mountView();
    await flushPromises();
    await w.findAll('button').find((b) => b.text() === '复制')!.trigger('click');
    expect(mockPush).toHaveBeenCalledWith({ path: '/contracts/new', query: { type: 'MATERIAL', copy_from: '68' } });
  });
});

// #174（10-23 老板拍板「放开」）：业务能删自己建的草稿合同；别人的、非草稿的看不到删除；管理员不限
describe('ContractListView 删除草稿合同（#174）', () => {
  const tokenFor = (sub: number) => `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;
  const mountAs = (role: UserRole, sub: number) => {
    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().setAuth({ access_token: tokenFor(sub), role, real_name: '测试' });
    const w = mount(ContractListView, { global: { plugins: [pinia, ElementPlus], stubs: { ...commonStubs, RuleHint: true } } });
    mounted.push(w);
    return w;
  };
  let saved: any[] = [];
  beforeEach(() => {
    saved = rows.splice(0, rows.length,
      { id: '334', contract_no: 'HT-MINE', type: 'MATERIAL', portal_status: 'DRAFT', factory_id: '5', total_amount: '0', created_by: '15' } as any,
      { id: '335', contract_no: 'HT-OTHER', type: 'MATERIAL', portal_status: 'DRAFT', factory_id: '5', total_amount: '0', created_by: '7' } as any,
      { id: '336', contract_no: 'HT-PUSHED', type: 'MATERIAL', portal_status: 'PUSHED', factory_id: '5', total_amount: '0', created_by: '15' } as any);
  });
  afterEach(async () => { await flushPromises(); while (mounted.length) mounted.pop()!.unmount(); rows.splice(0, rows.length, ...saved); });
  const delCount = (w: any) => w.findAll('button').filter((b: any) => b.text() === '删除').length;

  it('业务：只在自己建的草稿上有「删除」', async () => {
    const w = mountAs(UserRole.BUSINESS, 15);
    await flushPromises();
    expect(w.text()).toContain('HT-OTHER');
    expect(delCount(w)).toBe(1);
    const vm: any = w.vm;
    expect(vm.canDelete({ created_by: '15' })).toBe(true);
    expect(vm.canDelete({ created_by: '7' })).toBe(false);
  });

  it('管理员：所有草稿都有；财务：都没有', async () => {
    const a = mountAs(UserRole.ADMIN, 1);
    await flushPromises();
    expect(delCount(a)).toBe(2);
    const f = mountAs(UserRole.FINANCE, 15);
    await flushPromises();
    expect(delCount(f)).toBe(0);
  });
});

// 2026-12-09 #211/#212 Grace：供应商驳回后重新提交「已发数」翻倍（14250→42900→99650，约 3 倍）。
// 根因：shipCompare 遍历 detail.shipments 时没跳过 REJECTED 批次，每驳回重提一次就叠加一遍。
describe('ContractListView 发货对比排除驳回批次（#211/#212）', () => {
  afterEach(async () => { await flushPromises(); while (mounted.length) mounted.pop()!.unmount(); });

  // 2 行合同量（S=100 / M=200）；驳回批 100（S）+ 通过批 150（S=100、M=50）
  const detail = {
    id: 68, contract_no: 'HT-20260801-001', type: 'MATERIAL', portal_status: 'SHIPPING', factory_id: '5',
    total_amount: '1000.0000',
    materials: [
      { id: 11, item_name: '主标', color: '黑', size: 'S', qty: 100 },
      { id: 12, item_name: '主标', color: '黑', size: 'M', qty: 200 },
    ],
    shipments: [
      { id: 1, ship_no: 'FH-001', qty: 100, approval_status: 'REJECTED', items: [{ material_id: '11', qty: 100 }] },
      { id: 2, ship_no: 'FH-002', qty: 150, approval_status: 'APPROVED', items: [{ material_id: '11', qty: 100 }, { material_id: '12', qty: 50 }] },
    ],
    qtyStats: { contractQty: 300, shippedQty: 150, diffQty: 150 },
  };
  async function openDetail() {
    (contractApi.get as any).mockResolvedValue({ data: detail });
    (contractApi.getLogs as any).mockResolvedValue({ data: [] });
    const w: any = mountView();
    await flushPromises();
    await w.vm.$.setupState.viewDetail({ id: 68 });
    await flushPromises();
    return w;
  }

  it('已发数只计未驳回批次，驳回前的数量不再叠加', async () => {
    const w: any = await openDetail();
    const rows = w.vm.$.setupState.shipCompare.rows;
    // 若把 REJECTED 也算进去，S 会变成 200、M 仍是 50（截图里翻倍/三倍的形态）
    expect(rows.map((r: any) => [r.size, r.ordered, r.shipped, r.diff])).toEqual([
      ['S', 100, 100, 0],
      ['M', 200, 50, 150],
    ]);
    expect(w.vm.$.setupState.shipCompare.unassigned).toBe(0);
  });

  it('驳回批次整行置灰并标注「已驳回 / 不计入累计实发」，口径在表头提示里写明', async () => {
    const w: any = await openDetail();
    const st = w.vm.$.setupState;
    // el-table 的 row-class-name 回调签名是 ({ row, rowIndex })
    expect(st.shipRowClass({ row: { approval_status: 'REJECTED' } })).toBe('ship-rejected-row');
    expect(st.shipRowClass({ row: { approval_status: 'APPROVED' } })).toBe('');
    const txt = w.text();
    expect(txt).toContain('已驳回批次不计入累计实发与「发货对比」');
    expect(txt).toContain('不计入累计实发');
    expect(txt).toContain('已发数只计未驳回批次');
  });
});

// 需求 1（2026-12-09）：发货对比逻辑抽到共享纯函数 ./shipCompare 后，列表页仍按原口径展示
// 「未按物料行填报」的件数/批次数（编辑页实发列复用同一函数，两处数字必须一致）。
describe('ContractListView 发货对比未按物料行填报（共享 shipCompare）', () => {
  afterEach(async () => { await flushPromises(); while (mounted.length) mounted.pop()!.unmount(); });

  it('部分填报/整批未填的差额单列，不悄悄算成 0', async () => {
    const detail = {
      id: 68, contract_no: 'HT-20260801-001', type: 'MATERIAL', portal_status: 'SHIPPING', factory_id: '5',
      materials: [
        { id: 11, item_name: '主标', color: '黑', size: 'S', qty: 100 },
        { id: 12, item_name: '主标', color: '黑', size: 'M', qty: 200 },
      ],
      shipments: [
        // 部分填报：批次 150，物料行合计 100 → 50 归不到色码
        { id: 2, ship_no: 'FH-002', qty: 150, approval_status: 'APPROVED', items: [{ material_id: 11, qty: 100 }] },
        // 整批没按行填：80 件全归不到，且计 1 个批次
        { id: 3, ship_no: 'FH-003', qty: 80, approval_status: 'APPROVED', items: [] },
      ],
      qtyStats: { contractQty: 300, shippedQty: 100, diffQty: 200 },
    };
    (contractApi.get as any).mockResolvedValue({ data: detail });
    (contractApi.getLogs as any).mockResolvedValue({ data: [] });
    const w: any = mountView();
    await flushPromises();
    await w.vm.$.setupState.viewDetail({ id: 68 });
    await flushPromises();
    const cmp = w.vm.$.setupState.shipCompare;
    expect(cmp.rows.map((r: any) => [r.size, r.ordered, r.shipped, r.diff])).toEqual([
      ['S', 100, 100, 0],
      ['M', 200, 0, 200],
    ]);
    expect(cmp.unassigned).toBe(130);        // 50 + 80
    expect(cmp.unassignedBatches).toBe(1);   // 只有整批没填的那批
    expect(w.text()).toContain('另有');
    expect(w.text()).toContain('130');
    expect(w.text()).toContain('未按物料行填报');
  });
});

// 2026-12-09 单票核对闭环：PC 端补传纸质盖章件后，门户流水不能露出原始英文 PAPER_STAMP
describe('ContractListView 门户流水文案', () => {
  afterEach(async () => { await flushPromises(); while (mounted.length) mounted.pop()!.unmount(); });
  it('PAPER_STAMP 映射为「补传纸质盖章件」', async () => {
    const w: any = mountView();
    await flushPromises();
    expect(w.vm.actionLabel('PAPER_STAMP')).toBe('补传纸质盖章件');
    expect(w.vm.actionLabel('STAMP')).toBe('供应商盖章');
  });
});
