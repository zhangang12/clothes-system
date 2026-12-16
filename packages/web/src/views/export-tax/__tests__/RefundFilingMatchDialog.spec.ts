import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import ElementPlus from 'element-plus';
import RefundFilingMatchDialog from '../components/RefundFilingMatchDialog.vue';
import { commonStubs } from '@/test-utils/el-stubs';

const api = vi.hoisted(() => ({
  previewRefundFiling: vi.fn(),
  confirmMatch: vi.fn(),
}));
vi.mock('@/api/exportTax', () => ({ exportTaxApi: api }));
vi.mock('@/api', () => ({ errToast: vi.fn() }));

const bank = (id: number, remaining: number, txDate = '2026-12-09', credit = remaining) => ({
  id, txDate, bankSerialNo: 'S' + id, creditAmount: credit, allocatedAmount: credit - remaining,
  remaining, matchStatus: 'UNMATCHED', counterpartyName: null, remark: null,
  exactMatch: remaining === 391777.84,
});

const preview = (overrides: Record<string, unknown> = {}) => ({
  meta: { taxNo: '91320102593536520X', taxpayerName: '南京达泰服装有限公司', period: '2026年12月', batch: '002', declaredTotal: 391777.84 },
  purchaseFilename: 'p.xlsx', exportFilename: 'e.xlsx', totalAmount: 391777.84, lineCount: 2, contractCount: 1,
  recommendedBank: null,
  recommendedBankStatementIds: [1, 2],
  matchMode: 'MULTI_SAME_DAY',
  matchHint: '同日 2026-12-09 2 笔水单合并精确匹配：S1 + S2 = ¥391777.84',
  bankCandidates: [
    { ...bank(1, 315854.91), exactMatch: false },
    { ...bank(2, 75922.93), exactMatch: false },
  ],
  contracts: [{
    contractNo: 'S26DTX0108', matchedAmount: 391777.84, lineCount: 2, linkNos: ['1'], declarationNos: ['2231'],
    invoiceNos: ['2632'], alreadyMatched: false, matchedBankIds: [], hasSettlement: false,
    settlementCount: 0, settlements: [], defaultAllocations: [],
  }],
  ...overrides,
});

function mountDialog() {
  return mount(RefundFilingMatchDialog, {
    props: { modelValue: true },
    global: { plugins: [ElementPlus], stubs: commonStubs },
  });
}

async function pickFiles(wrapper: ReturnType<typeof mountDialog>, response: any) {
  api.previewRefundFiling.mockResolvedValue({ data: response });
  const input = wrapper.find('input[type=file]');
  Object.defineProperty(input.element, 'files', {
    value: [new File(['a'], 'p.xlsx'), new File(['b'], 'e.xlsx')], configurable: true,
  });
  await input.trigger('change');
  await flushPromises();
}

const stateText = (wrapper: ReturnType<typeof mountDialog>) =>
  wrapper.find('[data-state]').exists() ? wrapper.find('[data-state]').text() : '';
const confirmButton = (wrapper: ReturnType<typeof mountDialog>) =>
  wrapper.findAll('button').find(button => button.text().includes('确认一键核销'));

describe('RefundFilingMatchDialog 多笔银行退库水单合并核销', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.previewRefundFiling.mockResolvedValue({ data: preview() });
    api.confirmMatch.mockResolvedValue({ data: { matchIds: [1, 2], settlementSynced: false, bankMatchStatus: 'MATCHED' } });
  });

  it('命中推荐自动预选两笔水单、展示浅绿提示条与精确一致绿态，确认提交 bankStatementIds', async () => {
    const wrapper = mountDialog();
    await pickFiles(wrapper, preview());
    expect(api.previewRefundFiling).toHaveBeenCalledTimes(1);
    expect((wrapper.vm as any).selectedBankIds).toEqual([1, 2]);
    expect(wrapper.find('[data-role="match-hint"]').exists()).toBe(true);
    expect(wrapper.find('[data-role="match-hint"]').text()).toContain('2 笔水单合并精确匹配');
    expect(stateText(wrapper)).toBe('精确一致');
    const select = wrapper.findComponent({ name: 'ElSelect' });
    expect(select.attributes('multiple')).toBeDefined();
    expect(select.attributes('filterable')).toBeDefined();
    expect(select.attributes('collapse-tags-tooltip')).toBeDefined();

    const button = confirmButton(wrapper)!;
    expect(button.text()).toContain('确认一键核销（1 票 · 2 笔水单 · ¥391,777.84）');
    expect(button.attributes('disabled')).toBeUndefined();

    await button.trigger('click');
    await flushPromises();
    expect(api.confirmMatch).toHaveBeenCalledWith(expect.objectContaining({
      bankStatementIds: [1, 2],
      items: [expect.objectContaining({ contractNo: 'S26DTX0108', matchedAmount: 391777.84 })],
    }));
    expect(api.confirmMatch.mock.calls[0][0].remark).toContain('2026年12月 批次002');
    wrapper.unmount();
  });

  it('同批补足只提交剩余额及原额，已核销合同换水单仍不可再次提交', async () => {
    const wrapper = mountDialog();
    const row = preview().contracts[0];
    await pickFiles(wrapper, preview({
      filingSignature: 'signed', pendingAmount: 75922.93, recommendedBankStatementIds: [2],
      contracts: [{ ...row, declaredAmount: 391777.84, matchedAmount: 75922.93 },
        { ...row, contractNo: 'DONE', declaredAmount: 10, matchedAmount: 0, alreadyMatched: true }],
    }));
    await confirmButton(wrapper)!.trigger('click');
    await flushPromises();
    expect(api.confirmMatch.mock.calls[0][0]).toMatchObject({
      filingSignature: 'signed', bankStatementIds: [2],
      items: [{ contractNo: row.contractNo, matchedAmount: 75922.93, declaredAmount: 391777.84 }],
    });
    wrapper.unmount();
  });

  it('五态切换：未选灰态 / 余额不足黄态 / 含多余未消耗水单橙态（均禁用确认）', async () => {
    const response = preview({
      bankCandidates: [
        { ...bank(1, 315854.91), exactMatch: false },
        { ...bank(2, 75922.93), exactMatch: false },
        { ...bank(3, 10000), exactMatch: false },
      ],
    });
    const wrapper = mountDialog();
    await pickFiles(wrapper, response);
    // 初始自动预选 [1,2] → 精确一致
    expect(stateText(wrapper)).toBe('精确一致');

    (wrapper.vm as any).selectedBankIds = [];
    await nextTick();
    expect(stateText(wrapper)).toBe('未选水单');
    expect(confirmButton(wrapper)!.attributes('disabled')).toBeDefined();

    (wrapper.vm as any).selectedBankIds = [1];
    await nextTick();
    expect(stateText(wrapper)).toBe('余额不足');
    expect(confirmButton(wrapper)!.attributes('disabled')).toBeDefined();

    (wrapper.vm as any).selectedBankIds = [1, 2, 3];
    await nextTick();
    expect(stateText(wrapper)).toBe('含多余未消耗水单');
    expect(confirmButton(wrapper)!.attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('合理超额留余额蓝态：多选金额大于待核销总额但每笔水单均被消耗，启用确认', async () => {
    const response = preview({
      bankCandidates: [
        { ...bank(1, 300000, '2026-12-08'), exactMatch: false },
        { ...bank(2, 100000, '2026-12-09'), exactMatch: false },
      ],
    });
    const wrapper = mountDialog();
    await pickFiles(wrapper, response);
    expect(stateText(wrapper)).toBe('合理超额留余额');
    expect(wrapper.find('[data-role="match-hint"]').exists()).toBe(true);
    const button = confirmButton(wrapper)!;
    expect(button.text()).toContain('2 笔水单');
    expect(button.attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('多余水单判定按 tx_date ASC、id ASC 瀑布流排序（与后端一致，不受数组顺序影响）', async () => {
    const response = preview({
      recommendedBankStatementIds: [1, 2],
      matchMode: 'MULTI_SUBSET',
      bankCandidates: [
        { ...bank(1, 100000, '2026-12-10'), exactMatch: false },
        { ...bank(2, 500000, '2026-12-09'), exactMatch: false },
      ],
    });
    const wrapper = mountDialog();
    await pickFiles(wrapper, response);
    expect((wrapper.vm as any).selectedBankIds).toEqual([1, 2]);
    // 按交易日期升序：2026-12-09 的 2 号水单先消耗 391,777.84，2026-12-10 的 1 号水单实际消耗为 0 → 橙态拦截
    expect(stateText(wrapper)).toBe('含多余未消耗水单');
    expect(confirmButton(wrapper)!.attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('未命中推荐时保持未选灰态，不显示推荐提示条且确认禁用', async () => {
    const response = preview({
      recommendedBankStatementIds: [],
      matchMode: 'NONE',
      matchHint: '未找到精确匹配的单笔或组合水单，请手工选择。',
    });
    const wrapper = mountDialog();
    await pickFiles(wrapper, response);
    expect((wrapper.vm as any).selectedBankIds).toEqual([]);
    expect(wrapper.find('[data-role="match-hint"]').exists()).toBe(false);
    expect(stateText(wrapper)).toBe('未选水单');
    expect(confirmButton(wrapper)!.attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('所选水单下全部合同已核销时显示「所选水单均已核销」而非「未选水单」', async () => {
    const response = preview({
      recommendedBankStatementIds: [1],
      matchMode: 'SINGLE',
      contracts: [
        {
          contractNo: 'S26DTX0108', matchedAmount: 391777.84, lineCount: 2,
          declarationNos: ['2231'], invoiceNos: ['2632'],
          alreadyMatched: true, matchedBankIds: [1],
          hasSettlement: false, settlementCount: 0, settlements: [], defaultAllocations: [],
        },
      ],
    });
    const wrapper = mountDialog();
    await pickFiles(wrapper, response);
    expect(stateText(wrapper)).toBe('所选水单均已核销');
    expect(confirmButton(wrapper)!.attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });
});
