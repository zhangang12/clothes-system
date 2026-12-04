import { describe, expect, it, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import Vant, { Dialog, Uploader } from 'vant';
import { reactive } from 'vue';
import ContractDetailView from '../ContractDetailView.vue';
import { portalContractApi } from '../../api/contract';
import { uploadApi } from '../../api/upload';
import { useInvoiceOriginal } from '../../utils/invoiceOriginal';

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { id: '1' } }) }));
vi.mock('../../api/contract', () => ({ portalContractApi: { get: vi.fn(), supplementInvoice: vi.fn(), uploadInvoice: vi.fn() } }));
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
});
