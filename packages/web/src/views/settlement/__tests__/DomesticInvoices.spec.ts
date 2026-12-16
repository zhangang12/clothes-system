import { describe, it, vi, expect } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { commonStubs } from '@/test-utils/el-stubs';
import DomesticInvoices from '../../invoice/DomesticInvoices.vue';

const post=vi.hoisted(()=>vi.fn().mockResolvedValue({}));
vi.mock('@/api',()=>({http:{post,get:async()=>({data:{sources:[],bills:[]}})},errToast:vi.fn()}));

describe('按订单分配内销到账',()=>{
  it('只提交人民币合计与财务实际填写的两笔美元金额，切换出口合同时清空抵减',async()=>{
    const w=mount(DomesticInvoices,{global:{plugins:[ElementPlus],stubs:{...commonStubs,RuleHint:true}}});
    await flushPromises();
    const vm=w.vm as any;
    vm.open({id:11,orders:[12,13],balance:1200,amount:1200,paid:0,payments:[]});
    vm.payment.received_on='2026-12-10';
    vm.payment.bank_ref='TEST';
    vm.payment.export_invoice_id=123;
    vm.shares[0].amount=300;
    vm.shares[1].amount=600;
    expect(vm.canReceive).toBe(false);
    vm.shares[0].offset_usd=39.83;
    vm.shares[1].offset_usd=90.16;
    expect(vm.canReceive).toBe(true);
    vm.resetOffsets();
    expect(vm.allocatedUsd).toBe(0);
    vm.shares[0].offset_usd=39.83;
    vm.shares[1].offset_usd=90.16;
    vm.receive();
    await flushPromises();
    expect(post).toHaveBeenCalledWith('/domestic-invoices/11/receipts',expect.objectContaining({
      amount:900,offset_usd:129.99,export_invoice_id:123,
      order_allocations:[{order_id:12,amount:300,offset_usd:39.83},{order_id:13,amount:600,offset_usd:90.16}]
    }));
    w.unmount();
  });
});
