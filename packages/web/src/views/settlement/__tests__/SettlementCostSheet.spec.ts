import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ElementPlus, { ElMessageBox } from 'element-plus';
import { createMemoryHistory, createRouter } from 'vue-router';
import type { CostSheetEdits } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';
import SettlementCostSheet from '../SettlementCostSheet.vue';

describe('结算成本核对', () => {
  it('原单链接、待分摊及未保存草稿的其他费用增删', async () => {
    const router = createRouter({history:createMemoryHistory(),routes:['/', '/contracts','/reconciliations/:id/view']
      .map(path => ({path,component:{template:'<div />'}}))});
    const wrapper = mount(SettlementCostSheet, {props:{editable:true,data:{
      order_qty:4729,shipped:100,edits:{},order_count:1,
      sources:[{key:'process-573',category:'加工',name:'加工费',ordered:4729,usage:null,shipped:4733,
        price:85,confirmed:402305,contract_amount:401965,supplier:'工厂',documents:['HT-1','DZ-1']}],
      documents:{'HT-1':{type:'contract',id:'98'},'DZ-1':{type:'reconciliation',id:'57'}},
      pending:[{kind:'待分配',doc:'DZ-1',description:'空运',currency:'CNY',amount:-8500}]}},
      global:{plugins:[ElementPlus,router],stubs:commonStubs}});
    const click = (name: string) => wrapper.findAll('button').find(b => b.text().includes(name))!.trigger('click');
    const edited = () => {
      const events = wrapper.emitted('update:modelValue')!;
      return events[events.length - 1][0] as CostSheetEdits;
    };
    expect(wrapper.find('a[href="/contracts?open=98"]').exists()).toBe(true);
    expect(wrapper.find('a[href="/reconciliations/57/view"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('401,965.00');
    expect(wrapper.text()).toContain('待分摊');
    expect(wrapper.text()).toContain('-8,500.00');
    expect(wrapper.findAll('button').some(b=>b.text()==='删除')).toBe(false);
    await click('添加其他费用');
    await wrapper.get('input[placeholder="例如：验货费"]').setValue('验货费');
    const amount = wrapper.findAllComponents({name:'ElFormItem'}).find(f=>f.props('label') === '对账金额')!;
    const amountInput = amount.findComponent({name:'ElInputNumber'});
    amountInput.vm.$emit('update:modelValue',300);
    await click('保存');
    expect(edited().rows).toEqual([{key:expect.stringMatching(/^manual-[a-f0-9]{32}$/),name:'验货费',amount:300}]);
    await wrapper.setProps({modelValue:edited()});
    expect(wrapper.text()).toContain('402,605.00');
    vi.spyOn(ElMessageBox,'confirm').mockResolvedValueOnce('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    await click('删除');
    await flushPromises();
    expect(edited().rows).toHaveLength(0);
    await wrapper.setProps({modelValue:edited(),editable:false});
    expect(wrapper.text()).toContain('402,305.00');
    expect(wrapper.findAll('button')).toHaveLength(0);
    wrapper.unmount();
    vi.restoreAllMocks();
  });
});
