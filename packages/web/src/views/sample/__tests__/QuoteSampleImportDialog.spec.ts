import { mount, flushPromises } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';
import ElementPlus from 'element-plus';
import QuoteSampleImportDialog from '../QuoteSampleImportDialog.vue';

const { options, submit, push } = vi.hoisted(() => ({
  options: vi.fn(), submit: vi.fn(), push: vi.fn(),
}));
vi.mock('@/api/sample', () => ({ sampleApi: { quoteOptions: options, importQuotes: submit } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }));

describe('从报价导入', () => {
  it('跨页勾选，分别显示已有及新建样衣，并可打开原样衣', async () => {
    options.mockImplementation(async ({ page }) => ({
      data: [{ id: page, quote_no: 'Q-' + page, style_no: 'ST-' + page,
        middleman_name: '客户甲', shared: false, sample_id: page === 1 ? 77 : null, sample_no: page === 1 ? 'S-77' : null }],
      total: 21,
    }));
    submit.mockResolvedValue({ data: [
      { quote_id: 1, quote_no: 'Q-1', sample_id: 77, sample_no: 'S-77', outcome: 'existing' },
      { quote_id: 2, quote_no: 'Q-2', sample_id: 78, sample_no: 'S-78', outcome: 'created' },
    ] });
    const w = mount(QuoteSampleImportDialog, { attachTo: document.body, global: { plugins: [ElementPlus],
      stubs: { ElDialog: { template: '<div><slot/><slot name="footer"/></div>' } } } });
    try {
      await flushPromises();
      await w.get('[aria-label="选择 Q-1"] input').setValue(true);
      await w.get('.btn-next').trigger('click');
      await flushPromises();
      await w.get('[aria-label="选择 Q-2"] input').setValue(true);
      expect(w.text()).toContain('已选 2 份报价');
      await w.findAll('button').find(b => b.text().includes('生成或查看样衣'))!.trigger('click');
      await flushPromises();
      expect(submit).toHaveBeenCalledWith([1, 2]);
      expect(w.text()).toContain('新建 1 张待派单样衣，已有 1 张');
      expect(w.emitted('done')).toHaveLength(1);
      await w.findAll('button').find(b => b.text().includes('S-77'))!.trigger('click');
      expect(push).toHaveBeenCalledWith({ name: 'SampleEdit', params: { id: 77 } });
    } finally { w.unmount(); }
  });
});
