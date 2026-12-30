import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import ContractDetailView from '../ContractDetailView.vue';

const mockGet = vi.fn();
vi.mock('../../api/contract', () => ({
  portalContractApi: {
    get: (...a: any[]) => mockGet(...a),
    stamp: vi.fn(),
    ship: vi.fn(),
    withdrawShip: vi.fn(),
    shipDone: vi.fn(),
    reconcile: vi.fn(),
    invoice: vi.fn(),
    supplementInvoice: vi.fn(),
    uploadSeal: vi.fn(),
    updateSeal: vi.fn(),
  },
}));

describe('门户合同详情展示已生效明细/单价变更通知', () => {
  afterEach(() => { vi.clearAllMocks(); });

  it('有已生效变更记录时顶部显著提示并列示变更历史', async () => {
    mockGet.mockResolvedValue({
      data: {
        id: 494,
        contract_no: 'HT-20261127-001',
        type: 'PROCESS',
        currency: 'CNY',
        total_amount: 147665,
        deposit_ratio: 0,
        mid_ratio: 0,
        final_ratio: 100,
        account_period_days: 90,
        portal_status: 'SHIPPING',
        revised: 0,
        materials: [{ id: 3318, item_name: '加工费', unit: '件', qty: 8438, unit_price: 17.5, amount: 147665 }],
        shipments: [],
        reconciliations: [],
        logs: [],
        revisions: [
          {
            id: 77,
            reason: '协商加工单价由 18.50 调整为 17.50',
            reviewed_at: '2026-12-30T05:10:00Z',
            old_total: 156103,
            new_total: 147665,
            diff_total: -8438,
            diff: { changed: [{ item_name: '加工费', changes: ['单价 18.5000 → 17.5000'] }], added: [], removed: [] },
            synced_shipments: [{ shipment_id: 157, ship_no: 'FH-2' }],
          },
        ],
      },
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/portal/contracts/:id', component: ContractDetailView }],
    });
    await router.push('/portal/contracts/494');
    await router.isReady();
    const w = mount(ContractDetailView, {
      global: {
        plugins: [router],
        stubs: {
          'van-nav-bar': { template: '<div><slot name="left"/><slot name="right"/></div>' },
          'van-icon': true,
          'van-notice-bar': { props: ['text'], template: '<div class="notice-stub">{{ text }}</div>' },
          'van-steps': { template: '<div><slot/></div>' },
          'van-step': { template: '<span><slot/></span>' },
          'van-cell-group': { props: ['title'], template: '<section><h3>{{ title }}</h3><slot/></section>' },
          'van-cell': { props: ['title', 'value', 'label'], template: '<div class="cell-stub"><span>{{ title }}</span><span>{{ value }}</span><p>{{ label }}</p><slot name="value"/><slot name="label"/></div>' },
          'van-button': { template: '<button><slot/></button>' },
          'van-tag': { template: '<span><slot/></span>' },
          'van-dialog': true,
          'van-uploader': true,
          'van-checkbox': true,
          'van-checkbox-group': true,
          'van-field': true,
          'van-switch': true,
          'van-radio': true,
          'van-radio-group': true,
        },
      },
    });
    await flushPromises();
    const text = w.text();
    expect(text).toContain('合同明细/单价已变更（2026-12-30）');
    expect(text).toContain('CNY 156103.00 → 现总额 CNY 147665.00');
    expect(text).toContain('协商加工单价由 18.50 调整为 17.50');
    expect(text).toContain('明细/单价变更记录（已生效）');
    expect(text).toContain('同步重算未对账批次：FH-2');
    w.unmount();
  });
});
