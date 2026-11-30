import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ElementPlus, { ElInputNumber } from 'element-plus';
import { paymentStubs } from '@/test-utils/el-stubs';
import PrepaymentAllocationDialog from '../PrepaymentAllocationDialog.vue';

const confirmAllocations = vi.hoisted(() => vi.fn());
vi.mock('@/api/payment', () => ({ prepaymentApi: { confirmAllocations } }));

const record = {
  id: 30, amount: '145.0061', needs_contract_allocation: true,
  contract_allocations: [
    { contract_id: 1, contract_no: 'HT-A', amount: null },
    { contract_id: 2, contract_no: 'HT-B', amount: null },
  ],
};

const mountDialog = (editable: boolean) => mount(PrepaymentAllocationDialog, {
  props: { editable }, global: { plugins: [ElementPlus], stubs: paymentStubs },
});

beforeEach(() => confirmAllocations.mockReset().mockResolvedValue({}));

describe('#189 历史合并预付款分摊', () => {
  it('各行、总额、核实依据均完整才可确认，支持金额 0 和四位小数', async () => {
    const w = mountDialog(true);
    w.vm.open(record);
    await w.vm.$nextTick();
    const button = w.findAll('button').find(b => b.text() === '确认分摊')!;
    const inputs = w.findAllComponents(ElInputNumber);
    expect(button.element.disabled).toBe(true);
    inputs[0].vm.$emit('update:modelValue', 140);
    inputs[1].vm.$emit('update:modelValue', 0);
    await w.find('textarea').setValue('  复核回单 0031  ');
    expect(button.element.disabled).toBe(true);
    inputs[0].vm.$emit('update:modelValue', 145.0061);
    await w.vm.$nextTick();
    expect(button.element.disabled).toBe(false);
    await button.trigger('click');
    await flushPromises();
    expect(confirmAllocations).toHaveBeenCalledWith(30,
      [{ contract_id: 1, amount: 145.0061 }, { contract_id: 2, amount: 0 }], '复核回单 0031');
    expect(w.emitted('changed')).toHaveLength(1);
  });

  it('业务可查看待核状态；已核实记录对财务也只读，列出原依据', async () => {
    const w = mountDialog(false);
    w.vm.open(record);
    await w.vm.$nextTick();
    expect(w.text()).toContain('等待财务核实');
    expect(w.findAllComponents(ElInputNumber)).toHaveLength(0);
    await w.setProps({ editable: true });
    w.vm.open({ ...record, needs_contract_allocation: false, allocation_note: '原始付款回单 0031', allocated_by_name: '财务甲',
      contract_allocations: record.contract_allocations.map((r, i) => ({ ...r, amount: i ? 0 : 145.0061 })) });
    await w.vm.$nextTick();
    expect(w.text()).toContain('145.0061');
    expect(w.text()).toContain('原始付款回单 0031');
    expect(w.text()).toContain('财务甲');
    expect(w.findAllComponents(ElInputNumber)).toHaveLength(0);
    expect(w.text()).not.toContain('确认分摊');
  });
});
