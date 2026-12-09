/**
 * 扣费弹窗权限口径（2026-12-09 单票核对闭环）：ADMIN（含同权 SUPERVISOR）与 FINANCE 一样可「确认核实 / 更正」，
 * 其余岗位只能「保存待核」；已核实扣费的锁定提示改指向「财务或管理员」。
 */
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import ReceiptFeeDialog from '../ReceiptFeeDialog.vue';
import { commonStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

vi.mock('@/api/exportInvoice', () => ({ exportInvoiceApi: { saveFee: vi.fn() } }));

const CONFIRMED = { fee_type: 'BANK_FEE', status: 'CONFIRMED', amount: 12.5, payer: 'COMPANY', revision: 1, proof_ref: 'P-1' };
const mountDialog = (role: UserRole, fees: any[] = []) => {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: 'tok', role, real_name: '测试' });
  const w = mount(ReceiptFeeDialog, {
    props: {
      invoice: { id: 1, invoice_no: 'INV-1', currency: 'USD', receipt_balance: 100 },
      receipt: { id: 2, amount: 100, receipt_date: '2026-12-01', fees },
    },
    global: { plugins: [pinia, ElementPlus], stubs: { ...commonStubs } },
  });
  const buttons = () => w.findAll('button').map((b) => b.text());
  return { w, buttons };
};

describe('扣费弹窗的核实权限与锁定提示', () => {
  it('ADMIN 与 SUPERVISOR 都能«确认核实»（与财务同权），业务只能保存待核', () => {
    for (const role of [UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE]) {
      const { buttons, w } = mountDialog(role);
      expect(buttons(), role).toContain('确认核实');
      expect(w.text()).not.toContain('请联系财务或管理员');
      w.unmount();
    }
    const { buttons: bizButtons } = mountDialog(UserRole.BUSINESS);
    expect(bizButtons()).toContain('保存待核');
    expect(bizButtons()).not.toContain('确认核实');
  });

  it('已核实扣费对无权限岗位锁定，提示改为«请联系财务或管理员»', () => {
    const { w } = mountDialog(UserRole.BUSINESS, [CONFIRMED]);
    expect(w.text()).toContain('这笔扣费已核实，如需更正请联系财务或管理员。');
    expect(w.findAll('button').map((b) => b.text())).not.toContain('确认核实');
    w.unmount();
    // 财务/管理员可更正，不显示锁定提示
    const { w: fin } = mountDialog(UserRole.ADMIN, [CONFIRMED]);
    expect(fin.text()).not.toContain('这笔扣费已核实');
    expect(fin.findAll('button').map((b) => b.text())).toContain('确认核实');
    fin.unmount();
  });
});
