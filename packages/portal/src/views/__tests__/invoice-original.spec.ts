import { describe, expect, it, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import Vant, { Dialog, Uploader } from 'vant';
import { reactive, ref } from 'vue';
import ContractDetailView from '../ContractDetailView.vue';
import { portalContractApi } from '../../api/contract';
import { uploadApi } from '../../api/upload';
import { useInvoiceOriginal } from '../../utils/invoiceOriginal';

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { id: '1' } }) }));
vi.mock('../../api/contract', () => ({ portalContractApi: { get: vi.fn(), supplementInvoice: vi.fn(), uploadInvoice: vi.fn(), mergeInvoice: vi.fn() } }));
vi.mock('../../api/upload', () => ({ uploadApi: { upload: vi.fn() } }));

describe('供应商发票原件', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  it('合同已完成也可补传。选中附件后等待上传，确认后只调用原单补传', async () => {
    const doc = { id: 1, company_id: 2, portal_status: 'COMPLETED', reconciliations: [
      { id: 8, status: 'CONFIRMED', reconcile_no: 'DZ-8', total_amount: 150, invoice_no: 'INV-8', has_invoice_original: false },
    ] };
    vi.mocked(portalContractApi.get).mockResolvedValue({ data: doc });
    let finish!: (res: any) => void;
    vi.mocked(uploadApi.upload).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const wrapper = mount(ContractDetailView, { attachTo: document.body, global: { plugins: [Vant] } });
    try {
      await flushPromises();
      await wrapper.findAll('button').find(b => b.text() === '补传原件')!.trigger('click');
      const dialog = wrapper.findAllComponents(Dialog).find(d => d.props('title') === '补传发票原件')!;
      expect(dialog.props('confirmButtonDisabled')).toBe(true);
      const uploader = dialog.findComponent(Uploader);
      expect(uploader.props('multiple')).toBe(true);
      const item = reactive({ file: new File(['x'], '票.pdf') });
      uploader.vm.$emit('update:modelValue', [item]);
      const pending = (uploader.props('afterRead') as Function)(item);
      await flushPromises();
      expect(dialog.props('confirmButtonDisabled')).toBe(true);
      expect(await (dialog.props('beforeClose') as Function)('confirm')).toBe(false);
      finish({ data: { url: '/original' } }); await pending; await flushPromises();
      expect(dialog.props('confirmButtonDisabled')).toBe(false);
      vi.mocked(portalContractApi.get).mockResolvedValue({ data: { ...doc, reconciliations: [{ ...doc.reconciliations[0], has_invoice_original: true }] } });
      expect(await (dialog.props('beforeClose') as Function)('confirm')).toBe(true);
      expect(portalContractApi.supplementInvoice).toHaveBeenCalledWith(1, 8, 'INV-8', '/original');
      expect(portalContractApi.uploadInvoice).not.toHaveBeenCalled();
      expect(wrapper.text()).toContain('已上传');
    } finally { wrapper.unmount(); }
  });
  it('一次选两张发票，为每张分别保存票号、金额和原件', async () => {
    vi.mocked(portalContractApi.get).mockResolvedValue({ data: { id: 1, company_id: 2, portal_status: 'RECONCILED',
      reconciliations: [{ id: 8, status: 'CONFIRMED', total_amount: 1000, reconcile_no: 'DZ-8' }] } });
    vi.mocked(uploadApi.upload).mockImplementation(async file => ({ data: { url: '/' + file.name } }) as any);
    const wrapper = mount(ContractDetailView, { attachTo: document.body, global: { plugins: [Vant] } });
    try {
      await flushPromises();
      await wrapper.findAll('button').find(b => b.text() === '上传发票')!.trigger('click');
      const dialog = wrapper.findAllComponents(Dialog).find(d => d.props('title') === '上传发票信息')!;
      const picker = dialog.findComponent(Uploader);
      await (picker.props('afterRead') as Function)(['a.pdf', 'b.png'].map(name => reactive({ file: new File(['x'], name) })));
      await flushPromises();
      const rows = dialog.findAll('.invoice-entry');
      expect(rows).toHaveLength(2);
      for (const [i, amount] of [600, 400].entries()) {
        await rows[i].get('input[placeholder="请输入发票号（必填）"]').setValue('000' + (i + 1));
        await rows[i].get('input[placeholder="请输入发票金额（必填）"]').setValue(String(amount));
      }
      expect(dialog.get('.invoice-totals').text()).toContain('差额 0.00');
      expect(await (dialog.props('beforeClose') as Function)('confirm')).toBe(true);
      expect(portalContractApi.uploadInvoice).toHaveBeenCalledWith(1, { invoices: [
        { invoice_no: '0001', invoice_amount: 600, invoice_url: '/a.pdf' },
        { invoice_no: '0002', invoice_amount: 400, invoice_url: '/b.png' },
      ], remark: undefined });
    } finally { wrapper.unmount(); }
  });
  it('一次选择多份时保留文件顺序，失败的文件可单独移除，公司切换后无法提交原公司文件', async () => {
    const company = ref(2);
    const state = useInvoiceOriginal(() => company.value);
    const batch = ['第一页.png', '失败.png', '第二页.pdf'].map(name => reactive({ file: new File(['x'], name) }));
    state.files.value = batch;
    vi.mocked(uploadApi.upload)
      .mockResolvedValueOnce({ data: { url: '/first' } } as any)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ data: { url: '/second' } } as any);
    await state.upload(batch);
    expect(uploadApi.upload).toHaveBeenCalledTimes(3);
    expect(state.hint.value).toContain('上传失败');
    expect(state.url.value).toBe('');
    state.files.value.splice(1, 1);
    expect(state.url.value).toBe('/first,/second');
    company.value = 1;
    expect(state.hint.value).toContain('公司已变更');
    expect(state.url.value).toBe('');
  });
  it('主动只登记票号可提交；已选文件上传失败保留原因，移除后旧上传结果不能回填', async () => {
    const state = useInvoiceOriginal(() => 2);
    expect(state.hint.value).toBe('');
    const item = reactive({ file: new File(['x'], '票.pdf') });
    state.files.value = [item];
    vi.mocked(uploadApi.upload).mockRejectedValueOnce(new Error('network'));
    await state.upload(item);
    expect(state.hint.value).toContain('上传失败');
    let finish!: (res: any) => void;
    vi.mocked(uploadApi.upload).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = state.upload(item);
    state.files.value = [];
    finish({ data: { url: '/old' } }); await pending;
    expect(state.url.value).toBe('');
    expect(state.hint.value).toBe('');
  });

  it('#232/#233 同一合同有两张待开票对账单：默认全选走合并开票，取消勾选一张可单独开票', async () => {
    vi.mocked(portalContractApi.get).mockResolvedValue({
      data: {
        id: 293, company_id: 1, portal_status: 'RECONCILED',
        reconciliations: [
          { id: 128, status: 'CONFIRMED', total_amount: 2700, reconcile_no: 'DZ-WR02ADM3771-006' },
          { id: 132, status: 'CONFIRMED', total_amount: 717, reconcile_no: 'DZ-WR02ADM3771-007' },
        ],
      },
    });
    vi.mocked(portalContractApi.mergeInvoice).mockResolvedValue({ data: { count: 2 } } as any);
    vi.mocked(portalContractApi.uploadInvoice).mockResolvedValue({} as any);
    const wrapper = mount(ContractDetailView, { attachTo: document.body, global: { plugins: [Vant] } });
    try {
      await flushPromises();
      await wrapper.findAll('button').find(b => b.text() === '上传发票')!.trigger('click');
      const dialog = wrapper.findAllComponents(Dialog).find(d => d.props('title') === '上传发票信息')!;
      const checkboxes = dialog.findAll('.rec-picker-row input[type="checkbox"]');
      expect(checkboxes).toHaveLength(2);
      expect(dialog.get('.invoice-totals').text()).toContain('3,417.00');

      // 保持全选，填一张总金额发票 → 走 mergeInvoice(reconcile_ids)
      await dialog.get('input[placeholder="请输入发票号（必填）"]').setValue('FP-3417');
      expect(await (dialog.props('beforeClose') as Function)('confirm')).toBe(true);
      expect(portalContractApi.mergeInvoice).toHaveBeenCalledWith({
        reconcile_ids: [128, 132], invoice_no: 'FP-3417', invoice_amount: 3417, invoice_url: undefined, remark: undefined,
      });

      // 重开弹窗、取消勾选第二张 → 走单张 uploadInvoice 且带 reconcile_id=128
      await wrapper.findAll('button').find(b => b.text() === '上传发票')!.trigger('click');
      const dialog2 = wrapper.findAllComponents(Dialog).find(d => d.props('title') === '上传发票信息')!;
      await dialog2.findAll('.rec-picker-row input[type="checkbox"]')[1].trigger('change');
      expect(dialog2.get('.invoice-totals').text()).toContain('2,700.00');
      await dialog2.get('input[placeholder="请输入发票号（必填）"]').setValue('FP-2700');
      expect(await (dialog2.props('beforeClose') as Function)('confirm')).toBe(true);
      expect(portalContractApi.uploadInvoice).toHaveBeenCalledWith(293, expect.objectContaining({
        reconcile_id: 128,
        invoices: [{ invoice_no: 'FP-2700', invoice_amount: 2700, invoice_url: undefined }],
      }));
    } finally { wrapper.unmount(); }
  });
});
