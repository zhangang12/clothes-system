import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { defineComponent } from 'vue';
import { companyScopeApi, type ContractEvidence, type PendingDetail } from '@/api/companyScope';
import { companyOptions } from '@/utils/companyScope';
import { commonStubs } from '@/test-utils/el-stubs';
import PendingCompanyDocs from '../PendingCompanyDocs.vue';

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ canMenu: () => true }) }));

const previewFile = vi.fn();
const PreviewStub = defineComponent({
  setup(_, {expose}) { expose({open: previewFile}); return () => null; },
});

const doc: PendingDetail = {
  kind: 'order_main', id: 10, no: 'O-10', label: '订单', status: 'CONFIRMED',
  party: '示例客户', partyLabel: '客户', styleNo: 'ST-27', customerPo: 'PX-208',
  businessDate: '2026-11-27', dateLabel: '订单日期', creatorName: '测试经办',
  amount: '6480.5', currency: 'USD', files: [{name: '客户 PO 原件', url: '/test-po.pdf'}],
  sources: [], related: [], canAssign: true,
  facts: [{label: '订单数量', value: '360 件'}],
  contractEvidence: { state: 'single', summary: '关联合同均属于示例甲公司。', contracts: [
    {id: 1, no: 'HT-19', companyName: '示例甲公司', paths: ['订单 O-10 → 合同 HT-19'], files: [{name: '签章原件', url: '/signed.pdf'}]},
  ] },
};
async function openDoc(overrides: Partial<PendingDetail> = {}) {
  const item = { ...doc, ...overrides };
  vi.spyOn(companyScopeApi, 'pending').mockResolvedValue({ total: 1, data: [item] });
  vi.spyOn(companyScopeApi, 'detail').mockResolvedValue({ data: item });
  const w = mount(PendingCompanyDocs, {
    global: { plugins: [ElementPlus], stubs: {...commonStubs, FilePreviewDialog: PreviewStub} },
  });
  await flushPromises();
  const row = w.get('.el-table__row');
  await row.get('button').trigger('click');
  await flushPromises();
  return { w, row, dialog: w.get('.el-dialog-stub') };
}

describe('历史单据核对', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    previewFile.mockClear();
    companyOptions.value = [{id: 1, name: '示例甲公司'}, {id: 2, name: '示例乙公司'}];
  });
  it('共享样衣作为报价来源时显示共享状态，核对窗口仅处理报价', async () => {
    const {dialog} = await openDoc({kind:'quotation',sources:[{kind:'sample_garment',id:1,no:'S-01',label:'样衣',companyId:null,shared:true}]});
    expect(dialog.get('.links').text()).toContain('样衣 S-01 · 历史共享');
    expect(dialog.findAll('button').some(b=>b.text()==='核对来源')).toBe(false);
  });
  it('清单显示可以辨认单据的业务字段，详情同时展示合同公司、来源路径和原件', async () => {
    const {row, dialog} = await openDoc();
    for (const value of ['O-10', 'ST-27', 'PX-208', '示例客户', '2026-11-27', '测试经办', '6,480.5 USD']) {
      expect(row.text()).toContain(value);
    }
    const materials = dialog.get('.materials').text();
    for (const value of ['示例甲公司', '订单 O-10 → 合同 HT-19', '订单数量', '360 件', '客户 PO 原件', '签章原件']) {
      expect(materials).toContain(value);
    }
    const signedCopy = dialog.get('.contracts').get('button');
    await signedCopy.trigger('click');
    expect(previewFile).toHaveBeenCalledWith('/signed.pdf', '签章原件', true);
    const orderPo = dialog.findAll('button').find(b => b.text() === '客户 PO 原件')!;
    await orderPo.trigger('click');
    expect(previewFile).toHaveBeenCalledWith('/test-po.pdf', '客户 PO 原件', true);
    expect(dialog.find('input[type="radio"]:checked').exists()).toBe(false);
    expect(dialog.findAll('button').find(b => b.text() === '确认归类')!.element.disabled).toBe(true);
  });
  it('合同资料不齐时保留未知归属，同时展示资料冲突；由员工选公司并填写必填依据后确认', async () => {
    const contractEvidence: ContractEvidence = {
      state: 'partial', summary: '部分关联合同尚待归类。', contracts: [
        ...doc.contractEvidence.contracts, {id: 2, no: 'HT-20', companyName: null, paths: [], files: []},
      ],
    };
    const assign = vi.spyOn(companyScopeApi, 'assign').mockResolvedValue({data: {assignedCount: 1}});
    const { dialog } = await openDoc({
      contractEvidence, evidence: '原签章与登记公司不一致。', needsNote: true,
    });
    expect(dialog.get('.contract-section').text()).toContain('所属公司待归类');
    expect(dialog.get('.caution').text()).toBe(contractEvidence.summary);
    expect(dialog.get('.warning').text()).toContain('原签章与登记公司不一致');
    const confirm = dialog.findAll('button').find(b => b.text() === '确认归类')!;
    await dialog.findAll('input[type="radio"]')[1].setValue(true);
    expect(confirm.element.disabled).toBe(true);
    await dialog.get('textarea').setValue('纸质签章原件为示例乙公司');
    expect(confirm.element.disabled).toBe(false);
    await confirm.trigger('click');
    expect(assign).toHaveBeenCalledWith(expect.objectContaining({id: 10}), 2, '纸质签章原件为示例乙公司');
  });
  it('权限受限时提示原因，附件不可见或币种缺失时如实提示', async () => {
    const { row, dialog } = await openDoc({
      canAssign: false, reason: '由有相应权限的员工核对。', currency: null, files: [],
      contractEvidence: {state: 'restricted', summary: '当前账号可查看的范围内无合同资料。', contracts: []},
    });
    expect(row.text()).toContain('6,480.5（币种待核对）');
    expect(dialog.text()).toContain('当前可见资料中无电子凭证');
    expect(dialog.text()).toContain('当前账号可查看的范围内无合同资料');
    expect(dialog.find('input[type="radio"]').exists()).toBe(false);
    expect(dialog.get('.decision').text()).toContain('由有相应权限的员工核对');
  });
});
