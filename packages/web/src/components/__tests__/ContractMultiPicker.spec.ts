import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ElementPlus, { ElMessage } from 'element-plus';

const mockSearch = vi.fn();
vi.mock('@/api/contract', () => ({ contractApi: { search: (...a: any[]) => mockSearch(...a) } }));
vi.mock('@/api', () => ({ errToast: vi.fn() }));

import ContractMultiPicker from '../ContractMultiPicker.vue';

/**
 * #135（2026-09-14 daisy：「申请预付款需要同时能搜不同订单号…主标几十款一起付」）。
 * 一次输多个订单号/PO/款号搜合同，勾多张；勾过的跨多次搜索保留；只能挑同一家工厂的。
 */
const rows = [
  { id: '184', contract_no: 'HT-028', factory_id: '5', total_amount: '1645.41' },
  { id: '189', contract_no: 'HT-033', factory_id: '5', total_amount: '9936.00' },
  { id: '300', contract_no: 'HT-OTHER', factory_id: '9', total_amount: '1.00' },
];
const mountIt = (props: Record<string, unknown> = {}) => mount(ContractMultiPicker, { props, global: { plugins: [ElementPlus] } });
const search = async (w: any, q: string) => {
  await w.find('input').setValue(q);
  await w.findAll('button').find((b: any) => b.text() === '搜合同')!.trigger('click');
  await flushPromises();
};

beforeEach(() => {
  mockSearch.mockReset().mockResolvedValue({ data: rows });
  vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any));
  vi.spyOn(ElMessage, 'info').mockImplementation(() => ({ id: '' } as any));
});

describe('ContractMultiPicker（#135）', () => {
  it('把输入原样交给后端（多个号）并带上工厂；勾两张 → 回传数字 id 和整行、合计', async () => {
    const w = mountIt({ factoryId: 5 });
    await search(w, 'I27.230.02281  FUA_FW27_SAI_0006');
    expect(mockSearch).toHaveBeenCalledWith('I27.230.02281  FUA_FW27_SAI_0006', 5);
    const vm: any = w.vm;
    vm.toggle({ ...rows[0], id: 184, factory_id: 5 });
    vm.toggle({ ...rows[1], id: 189, factory_id: 5 });
    expect(w.emitted('update:modelValue')!.at(-1)).toEqual([[184, 189]]);
    expect((w.emitted('pick')!.at(-1)![0] as any[]).map((r) => r.contract_no)).toEqual(['HT-028', 'HT-033']);
    expect(vm.pickedTotal).toBe(11581.41);
    vm.toggle({ ...rows[0], id: 184, factory_id: 5 }); // 再点一次取消
    expect(w.emitted('update:modelValue')!.at(-1)).toEqual([[189]]);
  });

  it('只能挑同一家：没选工厂时以第一张勾的为准，别家的勾不上', async () => {
    const w = mountIt();
    await search(w, 'X');
    const vm: any = w.vm;
    vm.toggle({ id: 184, factory_id: 5, total_amount: 1 });
    vm.toggle({ id: 300, factory_id: 9, total_amount: 1 });
    expect(ElMessage.warning).toHaveBeenCalledWith('一笔预付只能挂同一家工厂的合同');
    expect(w.emitted('update:modelValue')!.at(-1)).toEqual([[184]]);
    expect(vm.canPick({ id: 300, factory_id: 9 })).toBe(false);
  });

  it('换个号再搜，之前勾的还在', async () => {
    const w = mountIt({ factoryId: 5 });
    await search(w, 'A');
    (w.vm as any).toggle({ id: 184, factory_id: 5, contract_no: 'HT-028', total_amount: 1 });
    mockSearch.mockResolvedValueOnce({ data: [rows[1]] });
    await search(w, 'B');
    (w.vm as any).toggle({ id: 189, factory_id: 5, contract_no: 'HT-033', total_amount: 1 });
    expect(w.emitted('update:modelValue')!.at(-1)).toEqual([[184, 189]]);
    await w.vm.$nextTick();
    expect(w.text()).toContain('已选 2 张');
  });

  it('没输就点搜：提示，不查', async () => {
    const w = mountIt();
    await search(w, '  ');
    expect(mockSearch).not.toHaveBeenCalled();
    expect(ElMessage.warning).toHaveBeenCalled();
  });
});
