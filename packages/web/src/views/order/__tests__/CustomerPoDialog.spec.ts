import { afterEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { commonStubs } from '@/test-utils/el-stubs';
import CustomerPoDialog from '../CustomerPoDialog.vue';

const preview = vi.fn();
const upload = vi.fn();
vi.mock('@/api/order', () => ({orderApi: {previewPo:(file:File)=>preview(file)}}));
vi.mock('@/api/upload', () => ({uploadApi: {upload:(file:File)=>upload(file)}}));
vi.mock('vue-router', () => ({useRouter:()=>({})}));
afterEach(()=>{vi.resetAllMocks();});

async function open(lines: any[]) {
  preview.mockResolvedValue({data:{customer:'BDS', currency:'USD', route:'DIRECT', lines}});
  upload.mockResolvedValue({data:{url:'po.xlsx'}});
  const wrapper=mount(CustomerPoDialog,{
    props:{modelValue:true,id:1,styleNo:'S',pos:[]},global:{plugins:[ElementPlus],stubs:commonStubs},
  });
  const file = new File(['test'],'APP-SS27-052.xlsx');
  const input=wrapper.find('input[type=file]');
  Object.defineProperty(input.element,'files',{value:[file]});
  await input.trigger('change');
  await flushPromises();
  expect(preview).toHaveBeenCalledWith(file);
  return wrapper;
}

it('同款原件按 PO 展示不同单价、币种，预览确认后带入全部明细',async()=>{
  const lines=[
    {poNo:'001',style:'S',qty:50,price:8.2,date:'2027-01-01'},
    {poNo:'002',style:'S',qty:10,price:8.6,date:'2027-01-01'},
    {poNo:'003',style:'S',qty:15,price:65.51,currency:'CNY',date:'2027-01-05'},
  ];
  const w=await open(lines);
  expect(w.findAll('.po-price').map(r=>r.text())).toEqual(['001USD 8.2','002USD 8.6','003CNY 65.51']);
  expect(w.text()).toContain('多个交期');
  await w.findAll('button').find(b=>b.text()==='填入订单')!.trigger('click');
  await flushPromises();
  expect(w.emitted('apply')?.[0][0]).toMatchObject({lines,bds:'APP-SS27-052',url:'po.xlsx'});
  w.unmount();
});

it('一个 PO 有冲突单价时提示具体 PO，阻止直接带入',async()=>{
  const w=await open([{poNo:'001',style:'S',qty:50,price:8.2},{poNo:'001',style:'S',qty:10,price:8.6}]);
  expect(w.text()).toContain('PO 001 有多个单价或币种');
  expect(w.findAll('button').find(b=>b.text()==='填入订单')!.element.disabled).toBe(true);
  expect(upload).not.toHaveBeenCalled();
  w.unmount();
});
