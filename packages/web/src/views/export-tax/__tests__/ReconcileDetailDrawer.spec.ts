import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ElementPlus, { ElMessageBox } from 'element-plus';
import ReconcileDetailDrawer from '../components/ReconcileDetailDrawer.vue';
import { commonStubs } from '@/test-utils/el-stubs';

const mockPush = vi.fn();
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const api = vi.hoisted(() => ({
  reconcileDetail: vi.fn(),
  revokeMatch: vi.fn(),
}));
vi.mock('@/api/exportTax', () => ({ exportTaxApi: api }));
vi.mock('@/api', () => ({ errToast: vi.fn() }));

const baseDetail = () => ({
  contractNo: 'S26DTX0108',
  declarations: [],
  invoices: [],
  settlementCandidates: [],
  invoiceCheckStatus: 'MATCHED',
  diffDetails: [],
  totals: {
    declaredQty: 4525, declaredUsd: 61856.75, declaredRmb: 0, invoicedQty: 4525,
    invoicedTotalAmount: 391777.84, refundableTotal: 391777.84, matchedAmount: 391777.84, diffAmount: 0,
  },
  suggestion: null,
  matches: [
    {
      matchId: 11, matchedAmount: 315854.91, invoiceTaxTotal: 315854.91, diffAmount: 0,
      settlementSynced: false, syncDetail: [], remark: null, createdAt: '2026-12-09T08:00:00.000Z',
      bank: {
        id: 1, bankSerialNo: 'BANK-SERIAL-ONE', txTime: '2026-12-09 08:00:00', txDate: '2026-12-09',
        summary: null, creditAmount: 315854.91, counterpartyName: null, counterpartyAccount: null,
        counterpartyBank: null, remark: null, allocatedAmount: 315854.91, matchStatus: 'MATCHED', sourceFile: '',
      },
    },
    {
      matchId: 12, matchedAmount: 75922.93, invoiceTaxTotal: 75922.93, diffAmount: 0,
      settlementSynced: false, syncDetail: [], remark: null, createdAt: '2026-12-09T08:00:00.000Z',
      bank: {
        id: 2, bankSerialNo: 'BANK-SERIAL-TWO', txTime: '2026-12-09 09:00:00', txDate: '2026-12-09',
        summary: null, creditAmount: 75922.93, counterpartyName: null, counterpartyAccount: null,
        counterpartyBank: null, remark: null, allocatedAmount: 75922.93, matchStatus: 'MATCHED', sourceFile: '',
      },
    },
  ],
});

const drawerStub = {
  name: 'ElDrawer',
  props: ['modelValue', 'title', 'size'],
  template: '<div v-if="modelValue" class="el-drawer-stub"><slot /></div>',
};

function mountDrawer() {
  return mount(ReconcileDetailDrawer, {
    props: { contractNo: null as string | null, canWrite: true },
    global: {
      plugins: [ElementPlus],
      stubs: { ...commonStubs, ElDrawer: drawerStub },
    },
  });
}

describe('ReconcileDetailDrawer 跨水单合同展示与撤销', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.reconcileDetail.mockResolvedValue({ data: baseDetail() });
    api.revokeMatch.mockResolvedValue({ data: { removed: true, bankMatchStatus: 'UNMATCHED' } });
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
  });

  it('展示两笔水单分片、跨水单提示与合计，逐片撤销调用对应 matchId 并刷新', async () => {
    const wrapper = mountDrawer();
    await wrapper.setProps({ contractNo: 'S26DTX0108' });
    await flushPromises();

    expect(api.reconcileDetail).toHaveBeenCalledWith('S26DTX0108');
    expect(wrapper.find('[data-role="multi-bank-note"]').text()).toContain('共 2 笔水单分片核销');
    expect(wrapper.find('[data-role="multi-bank-note"]').text()).toContain('391,777.84');
    expect(wrapper.text()).toContain('BANK-SERIAL-ONE');
    expect(wrapper.text()).toContain('BANK-SERIAL-TWO');
    expect(wrapper.findAll('.el-tag').filter(tag => tag.text() === '水单分片')).toHaveLength(2);

    const revokeButtons = wrapper.findAll('button').filter(button => button.text().trim() === '撤销');
    expect(revokeButtons).toHaveLength(2);
    await revokeButtons[0].trigger('click');
    await flushPromises();

    expect(ElMessageBox.confirm).toHaveBeenCalledWith(
      expect.stringContaining('按分片金额原路恢复余额'), '撤销核销', expect.any(Object));
    expect(api.revokeMatch).toHaveBeenCalledWith(11);
    expect(api.reconcileDetail).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('点击分片卡片的「补回写结算」时，open-sync 事件携带该分片 matchId', async () => {
    const detail = baseDetail();
    detail.matches[0].settlementSynced = false;
    detail.matches[1].settlementSynced = false;
    api.reconcileDetail.mockResolvedValueOnce({ data: detail });
    const wrapper = mountDrawer();
    await wrapper.setProps({ contractNo: 'S26DTX0108' });
    await flushPromises();

    const syncButtons = wrapper.findAll('.match-card button').filter(button => button.text().trim() === '补回写结算');
    expect(syncButtons).toHaveLength(2);
    await syncButtons[1].trigger('click');
    const emitted = wrapper.emitted('open-sync');
    expect(emitted).toBeTruthy();
    expect(emitted![0][1]).toBe(12);
    wrapper.unmount();
  });
});
