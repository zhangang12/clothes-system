import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { createPinia, setActivePinia } from 'pinia';
import { UserRole, type CostSheetEdits } from '@i9/types';
import { useAuthStore } from '@/stores/auth';
import { http } from '@/api';
import { commonStubs } from '@/test-utils/el-stubs';
import MaterialSourceLink from '../MaterialSourceLink.vue';

vi.mock('@/api', () => ({ http: { get: vi.fn(), patch: vi.fn() } }));

describe('反馈 #222 核对用料来源', () => {
  const pinia = createPinia();
  const render = (edits: CostSheetEdits = {}) => mount(MaterialSourceLink, {
    props: { lineId: '290', edits }, global: { plugins: [ElementPlus, pinia], stubs: commonStubs },
  });
  beforeEach(() => {
    setActivePinia(pinia);
    useAuthStore().role = UserRole.FINANCE;
    useAuthStore().menuKeys = ['settlements'];
    vi.clearAllMocks();
    vi.mocked(http.get).mockResolvedValue({ code: 0, data: {
      line: { contract_no: 'HT-20260813-003', style_no: 'MNA263F522', item_name: '0.1双面胶', qty: 70, unit_price: 15, amount: 1050 },
      candidates: [{ id: '419', order_no: 'O-20260811-003', item_name: '0.1双面胶', ordered: 66.1878, unit_price: 15 }],
      suggestedId: '419', revision: 'abc',
    } });
  });

  it('财务核对合同与订单不同数量，唯一推荐也需主动选择、填写依据后确认，再刷新', async () => {
    const w = render();
    await w.get('button').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('建议核对');
    expect(w.text()).toContain('66.1878');
    expect(w.text()).toContain('1,050');
    const save = w.findAll('button').find(b => b.text() === '确认关联')!;
    expect(save.attributes('disabled')).toBeDefined();
    await w.get('input[type="radio"]').setValue(true);
    expect(save.attributes('disabled')).toBeDefined();
    await w.get('input[placeholder]').setValue('  原订单及盖章合同  ');
    expect(save.attributes('disabled')).toBeUndefined();
    expect(http.patch).not.toHaveBeenCalled();
    await save.trigger('click');
    await flushPromises();
    expect(http.patch).toHaveBeenCalledWith('/settlements/material-link/290', {
      materialId: 419, revision: 'abc', basis: '原订单及盖章合同',
    });
    expect(w.emitted('refresh')).toHaveLength(1);
    w.unmount();
  });

  it('未保存的手填金额与待关联行冲突时禁止重复计入', async () => {
    const w = render({ rows: [{ key: '419', amount: 1050 }] });
    await w.get('button').trigger('click');
    await flushPromises();
    await w.get('input[type="radio"]').setValue(true);
    await w.get('input[placeholder]').setValue('原合同');
    expect(w.text()).toContain('已有手填成本');
    expect(w.findAll('button').find(b => b.text() === '确认关联')!.attributes('disabled')).toBeDefined();
    w.unmount();
  });

  it('业务员和未授权结算菜单的财务无入口', () => {
    useAuthStore().role = UserRole.BUSINESS;
    const w = render();
    expect(w.find('button').exists()).toBe(false);
    w.unmount();
    useAuthStore().role = UserRole.FINANCE;
    useAuthStore().menuKeys = ['orders'];
    const denied = render();
    expect(denied.find('button').exists()).toBe(false);
    denied.unmount();
  });
});
