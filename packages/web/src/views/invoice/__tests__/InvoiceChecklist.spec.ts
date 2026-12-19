import { mount, flushPromises } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import ElementPlus from 'element-plus';
import { currentCompany } from '@/utils/companyScope';
import InvoiceChecklist from '../InvoiceChecklist.vue';
import { commonStubs } from '@/test-utils/el-stubs';
const mocks = vi.hoisted(()=>({ check:vi.fn(), archive:vi.fn(), removeCheckDoc:vi.fn(), download:vi.fn() }));
vi.mock('@/api/exportInvoice',()=>({exportInvoiceApi:mocks}));
vi.mock('@/utils/docExcel',()=>({exportDocExcel:mocks.download}));
vi.mock('vue-router',()=>({useRouter:()=>({resolve:(route:string)=>({href:route})})}));
const fixture = (no:string) => ({invoice_no:no,
  summary:{closed:false,business_done:false,headline:no+' 待核对',todo_count:1,archive_count:0,archive_required:5,blockers:['待建立'],missing_archives:['报关单']},
  stages:[{key:'settlement',title:'订单与结算',status:'todo',summary:'1 项待办',items:[
    {key:'next',title:'结算单',scope:'O-1',status:'todo',state_label:'待建立',detail:'',owner:'业务',action:{type:'route',label:'建立结算单',route:'/settlements?order_id=5&create=1'}},
    {key:'done',title:'合同签章',scope:'HT-1',status:'done',state_label:'已盖电子章',detail:'',owner:'业务'}]}],
  archives:[{kind:'报关单',required:true,status:'todo',source_files:[],uploaded_docs:[]},{kind:'其他凭证',required:false,status:'done',source_files:[],
    uploaded_docs:[{id:20,url:'/sample',name:'原件.pdf',can_delete:true}]}]});
const view=(expanded=false)=>mount(InvoiceChecklist,{props:{invoiceId:1,canArchive:true,defaultExpanded:expanded},global:{plugins:[ElementPlus],stubs:{...commonStubs,FilePreviewDialog:true}}});
describe('内嵌单票核对',()=>{
  beforeEach(()=>{currentCompany.value = { id: 7, name: '本公司' };vi.clearAllMocks();mocks.check.mockResolvedValue({data:fixture('示例')});mocks.archive.mockResolvedValue({});mocks.removeCheckDoc.mockResolvedValue({});});
  it('核对事项和原件分别调整宽度，保留已完成筛选及原件操作', async () => {
    const w = view(true);
    await flushPromises();
    const buttons = w.findAll('.table-fit-button');
    expect(buttons).toHaveLength(2);
    expect(w.get('.items').attributes('data-screen-fit')).toBe('');
    expect(w.get('.archives').attributes('data-screen-fit')).toBe('');
    await w.get('input[type=checkbox]').setValue(true);
    await buttons[0].trigger('click');
    expect(w.get('.items').attributes('data-screen-fit')).toBeUndefined();
    expect(w.get('.archives').attributes('data-screen-fit')).toBe('');
    await buttons[1].trigger('click');
    await buttons[0].trigger('click');
    expect(w.get('.archives').attributes('data-screen-fit')).toBeUndefined();
    expect(w.get('.items').attributes('data-screen-fit')).toBe('');
    expect(w.get('.items').text()).toContain('已盖电子章');
    expect(w.get('.archives').text()).toContain('原件.pdf');
    expect(w.get('button[aria-label="上传报关单"]').attributes('disabled')).toBeUndefined();
    await w.get('.toggle').trigger('click');
    expect(w.find('.table-fit-button').exists()).toBe(false);
    w.unmount();
  });
  it('默认紧凑，展开只看待办，原件分类直传、删除和导出',async()=>{
    const wrapper=view();await flushPromises();
    expect(wrapper.find('.check-body').exists()).toBe(false);
    await wrapper.get('.toggle').trigger('click');expect(wrapper.text()).not.toContain('已盖电子章');
    await wrapper.get('input[type=checkbox]').setValue(true);expect(wrapper.text()).toContain('已盖电子章');
    const open=vi.spyOn(window,'open').mockReturnValue(null);
    await wrapper.get('.item-action .act').trigger('click');
    expect(open).toHaveBeenCalledWith('/settlements?order_id=5&create=1&invoice_company=7','_blank','noopener');open.mockRestore();
    await wrapper.get('button[aria-label="上传报关单"]').trigger('click');
    const input=wrapper.get('input[type=file]');const file=new File(['x'],'报关单.pdf',{type:'application/pdf'});
    Object.defineProperty(input.element,'files',{value:[file],configurable:true});await input.trigger('change');await flushPromises();
    expect(mocks.archive).toHaveBeenCalledWith(1,'报关单',file,undefined);expect(wrapper.emitted('archived')).toEqual([[1]]);
    await wrapper.get('.confirm-btn').trigger('click');await flushPromises();expect(mocks.removeCheckDoc).toHaveBeenCalledWith(1,20);
    (wrapper.vm as any).download();expect(mocks.download.mock.calls[0][0].blocks).toHaveLength(3);wrapper.unmount();
  });
  it('换票后丢弃旧请求，读取失败可重试',async()=>{
    let resolve!:(r:any)=>void;mocks.check.mockImplementationOnce(()=>new Promise(r=>{resolve=r})).mockRejectedValueOnce(new Error('读取失败'));
    const w=view(true);await w.setProps({invoiceId:2});await flushPromises();expect(w.text()).toContain('重新读取');
    resolve({data:fixture('旧票')});await flushPromises();expect(w.text()).not.toContain('旧票');
    await w.get('.read-error button').trigger('click');await flushPromises();expect(w.text()).toContain('示例');w.unmount();
  });
  // 2026-12-09 单票核对闭环：「货款收汇」行除主按钮「补登收汇」外还挂「核实扣费/登记扣费」
  it('次操作按钮与主按钮并排渲染，点击交给父组件处理',async()=>{
    const data:any=fixture('示例');
    data.stages[0].items[0].secondary_action={type:'open_fee',receipt_id:9,label:'核实扣费'};
    mocks.check.mockResolvedValue({data});
    const w=view(true);await flushPromises();
    const acts=w.findAll('.item-action .act');
    expect(acts.map(a=>a.text())).toEqual(['建立结算单','核实扣费']);
    await acts[1].trigger('click');
    expect(w.emitted('action')![0]).toEqual([{type:'open_fee',receipt_id:9,label:'核实扣费'}]);
    w.unmount();
  });
  // 2026-12-09 三源联动：报关单/采购发票的系统核验记录视为原件齐备（浅绿核验条 + 查看新页签带公司上下文）
  it('系统核验记录浅绿条可查看并计入导出，不再显示待补原件', async () => {
    const data: any = fixture('S26DTX0107');
    data.archives[0] = {
      kind: '报关单', required: true, status: 'done', source_files: [], uploaded_docs: [],
      linked_records: [{
        label: '电子税务局报关单（2 条 · 4,312 件）',
        detail: 'USD 26,580.40 · 状态：已使用',
        route: '/export-tax?tab=declarations&keyword=S26DTX0107',
      }],
    };
    data.archives.push({
      kind: '采购发票', required: true, status: 'done', source_files: [], uploaded_docs: [],
      linked_records: [{
        label: '电子税务局进项专票（2 行）',
        detail: '价税 ¥177,540.00 · 应退 ¥20,424.96',
        route: '/export-tax?tab=invoices&keyword=S26DTX0107',
      }],
    });
    mocks.check.mockResolvedValue({ data });
    const w = view(true); await flushPromises();
    const strips = w.findAll('.linked-record');
    expect(strips).toHaveLength(2);
    expect(w.text()).toContain('电子税务局报关单（2 条 · 4,312 件）');
    expect(w.text()).toContain('应退 ¥20,424.96');
    // 空态修正：有系统核验记录时不再出现「待补原件」
    expect(w.text()).not.toContain('待补原件');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await strips[0].get('.linked-view').trigger('click');
    expect(open).toHaveBeenCalledWith(
      '/export-tax?tab=declarations&keyword=S26DTX0107&invoice_company=7', '_blank', 'noopener');
    open.mockRestore();
    // 导出：核对结果与文件及来源两列都计入 linked_records
    (w.vm as any).download();
    const blocks = mocks.download.mock.calls[0][0].blocks;
    const archiveRows = blocks[2].rows as any[][];
    const declarationRow = archiveRows.find(row => row[0] === '报关单')!;
    expect(declarationRow[1]).toContain('系统核验');
    expect(declarationRow[1]).toContain('电子税务局报关单');
    expect(declarationRow[2]).toContain('/export-tax?tab=declarations&keyword=S26DTX0107');
    expect(declarationRow[2]).toContain('USD 26,580.40 · 状态：已使用');
    w.unmount();
  });
});
