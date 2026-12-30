import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessage, ElMessageBox } from 'element-plus';
import ContractRevisionDialog from '../ContractRevisionDialog.vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';

const mockGet = vi.fn();
const mockSubmit = vi.fn();
const mockApprove = vi.fn();
const mockReject = vi.fn();
const mockCancel = vi.fn();

vi.mock('@/api/contract', () => ({
  contractApi: {
    get: (...a: any[]) => mockGet(...a),
    submitRevision: (...a: any[]) => mockSubmit(...a),
    approveRevision: (...a: any[]) => mockApprove(...a),
    rejectRevision: (...a: any[]) => mockReject(...a),
    cancelRevision: (...a: any[]) => mockCancel(...a),
  },
}));

const baseDetail = {
  id: 494,
  contract_no: 'HT-20261127-001',
  type: 'PROCESS',
  currency: 'CNY',
  total_amount: 156103,
  portal_status: 'SHIPPING',
  materials: [
    { id: 3318, item_name: '加工费', style_no: 'I27.200.10019', unit: '件', qty: 6038, unit_price: 18.5, amount: 111703, delivery_date: '2026-11-17' },
    { id: 3319, item_name: '加工费', style_no: 'I27.200.10019', unit: '件', qty: 2400, unit_price: 18.5, amount: 44400, delivery_date: '2026-12-02' },
  ],
  shipments: [
    { id: 156, ship_no: 'FH-1', qty: 6038, approval_status: 'APPROVED', reconcile_id: 78, items: [{ material_id: 3318, qty: 6038 }] },
    { id: 157, ship_no: 'FH-2', qty: 2400, approval_status: 'APPROVED', reconcile_id: null, items: [{ material_id: 3319, qty: 2400 }] },
  ],
  pending_revision: null,
  revisions: [],
};

function mountDialog(role = UserRole.BUSINESS) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  auth.setAuth({ access_token: 'tok', role, real_name: role === UserRole.SUPERVISOR ? '主管' : '业务员' });
  return mount(ContractRevisionDialog, {
    global: {
      plugins: [pinia, ElementPlus],
      stubs: { ...commonStubs },
    },
  });
}

describe('ContractRevisionDialog 已签合同变更申请与审批', () => {
  beforeEach(() => {
    mockGet.mockResolvedValue({ data: baseDetail });
    mockSubmit.mockResolvedValue({ data: { id: 77, state: 'PENDING' } });
    mockApprove.mockResolvedValue({ data: { approved: true, synced_shipments: [{ ship_no: 'FH-2' }] } });
    mockReject.mockResolvedValue({ data: { rejected: true } });
    mockCancel.mockResolvedValue({ data: { cancelled: true } });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('发起变更：标记已发货行禁止删除，可调单价/数量/加行并提交主管审批', async () => {
    const okMsg = vi.spyOn(ElMessage, 'success').mockImplementation(() => ({}) as any);
    const w = mountDialog(UserRole.BUSINESS);
    try {
      const vm = w.vm as any;
      const st = vm.$.setupState;
      await vm.openSubmit(494);
      await flushPromises();

      expect(st.rows).toHaveLength(2);
      expect(st.rows[0]._shipped).toBe(true);
      expect(st.rows[1]._shipped).toBe(true);
      expect(st.reconciledBatchCount).toBe(1);
      expect(st.unreconciledBatchCount).toBe(1);

      // 已发货行不可删除
      st.removeLine(0);
      expect(st.rows).toHaveLength(2);

      // 调单价并加一行新明细
      st.rows[0].unit_price = 17.5;
      st.rows[1].unit_price = 17.5;
      st.addLine();
      st.rows[2].item_name = '特殊工艺费';
      st.rows[2].qty = 100;
      st.rows[2].unit_price = 2;
      st.reason = '协商调价并增加工艺费';
      st.syncUnreconciled = true;

      expect(st.newTotal).toBe(147865);
      await st.doSubmit();

      expect(mockSubmit).toHaveBeenCalledWith(494, expect.objectContaining({
        reason: '协商调价并增加工艺费',
        sync_unreconciled_shipments: true,
        materials: expect.arrayContaining([
          expect.objectContaining({ id: 3318, unit_price: 17.5, qty: 6038 }),
          expect.objectContaining({ item_name: '特殊工艺费', unit_price: 2, qty: 100 }),
        ]),
      }));
      expect(w.emitted('done')).toHaveLength(1);
    } finally { okMsg.mockRestore(); w.unmount(); }
  });

  it('主管审批：展示变更对照并支持通过生效与驳回（驳回须填原因）', async () => {
    const pendingDetail = {
      ...baseDetail,
      pending_revision: {
        id: 77,
        actor_id: 7,
        actor_name: '杨玲红',
        state: 'PENDING',
        reason: '协商调价',
        sync_unreconciled_shipments: true,
        created_at: '2026-12-30T05:00:00Z',
        details: {
          old_total: 156103,
          new_total: 147665,
          diff_total: -8438,
          diff: {
            changed: [{ item_name: '加工费', before: { qty: 6038, unit_price: 18.5, amount: 111703 }, after: { qty: 6038, unit_price: 17.5, amount: 105665 }, changes: ['单价 18.5000 → 17.5000'] }],
            added: [],
            removed: [],
          },
        },
      },
    };
    mockGet.mockResolvedValue({ data: pendingDetail });
    const confirmSpy = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    const warnSpy = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({}) as any);
    const okSpy = vi.spyOn(ElMessage, 'success').mockImplementation(() => ({}) as any);
    const w = mountDialog(UserRole.SUPERVISOR);
    try {
      const vm = w.vm as any;
      const st = vm.$.setupState;
      await vm.openReview(494);
      await flushPromises();

      expect(st.canReview).toBe(true);
      expect(st.reviewDiffRows).toHaveLength(1);

      // 空原因驳回被挡
      st.reviewRemark = '';
      await st.doReject();
      expect(warnSpy).toHaveBeenCalledWith('驳回时请填写驳回原因');
      expect(mockReject).not.toHaveBeenCalled();

      // 审批通过
      st.reviewRemark = '核对无误';
      await st.doApprove();
      expect(mockApprove).toHaveBeenCalledWith(494, 77, '核对无误');
      expect(okSpy).toHaveBeenCalledWith(expect.stringContaining('同步重算 1 个未对账发货批次'));
    } finally {
      confirmSpy.mockRestore();
      warnSpy.mockRestore();
      okSpy.mockRestore();
      w.unmount();
    }
  });
});
