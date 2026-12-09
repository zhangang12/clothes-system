/**
 * #213（2026-12-08 qiao「工号直接用身份证号」）：
 * 账号管理新增「工号（身份证号）」——列表脱敏展示、仅 ADMIN 在新建/编辑弹窗可维护、
 * 18 位校验（末位 x→X）、唯一冲突提示、按姓名/工号搜索（后端 keyword）、可显式清空。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import AccountManageView from '../AccountManageView.vue';
import { paymentStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

const mockAdminListUsers = vi.fn();
const mockAdminListSuppliers = vi.fn();
const mockCreateUser = vi.fn();
const mockUpdateUser = vi.fn();

vi.mock('@/api/auth', () => ({
  authApi: {
    adminListUsers: (...a: any[]) => mockAdminListUsers(...a),
    adminListSuppliers: (...a: any[]) => mockAdminListSuppliers(...a),
    createUser: (...a: any[]) => mockCreateUser(...a),
    updateUser: (...a: any[]) => mockUpdateUser(...a),
    resetUserPassword: vi.fn(),
    resetSupplierPassword: vi.fn(),
    updateSupplier: vi.fn(),
  },
}));

const MASKED = '3201**********1234';
const USERS = [
  { id: 1, username: 'admin', real_name: '管理员', role: 'ADMIN', status: 1, menu_keys: null, employee_id_card_masked: MASKED },
  { id: 2, username: 'biz_wang', real_name: '业务小王', role: 'BUSINESS', status: 1, menu_keys: null, employee_id_card_masked: null },
  // 兜底：万一接口只给了明文，列表也必须脱敏，不能把 18 位原样渲染出来
  { id: 3, username: 'legacy', real_name: '老员工', role: 'BUSINESS', status: 1, employee_id_card: '110101199001011234' },
];

function mountAs(role: UserRole) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: 'tok', role, real_name: '测试' });
  return mount(AccountManageView, { global: { plugins: [pinia, ElementPlus], stubs: paymentStubs } });
}
const editButtons = (w: any) => w.findAll('button').filter((b: any) => b.text() === '编辑');
const searchButton = (w: any) => w.findAll('button').find((b: any) => b.text() === '搜索')!;

beforeEach(() => {
  vi.clearAllMocks();
  mockAdminListUsers.mockResolvedValue({ data: USERS });
  mockAdminListSuppliers.mockResolvedValue({ data: [] });
  mockUpdateUser.mockResolvedValue({});
  mockCreateUser.mockResolvedValue({});
});

describe('#213 账号管理：工号（身份证号）', () => {
  it('列表只展示脱敏工号：有 masked 用 masked、无值显示 —、只给明文时本地脱敏兜底', async () => {
    const w = mountAs(UserRole.ADMIN);
    await flushPromises();
    expect(w.text()).toContain(MASKED);
    expect(w.text()).toContain('1101**********1234'); // 明文兜底脱敏
    expect(w.text()).not.toContain('110101199001011234'); // 绝不渲染明文
    // 没有工号的账号显示占位符
    expect(w.findAll('.el-table-column-stub').some((c: any) => c.text() === '—')).toBe(true);
  });

  it('仅 ADMIN 的编辑弹窗显示工号字段；SUPERVISOR 视同管理员管账号但看不到身份证', async () => {
    const admin = mountAs(UserRole.ADMIN);
    await flushPromises();
    expect(editButtons(admin).length).toBeGreaterThan(0);
    await editButtons(admin)[0].trigger('click');
    await flushPromises();
    expect(admin.text()).toContain('当前工号：' + MASKED);

    const sup = mountAs(UserRole.SUPERVISOR);
    await flushPromises();
    await editButtons(sup)[0].trigger('click');
    await flushPromises();
    expect(sup.text()).not.toContain('当前工号');
  });

  it('编辑保存：18 位合法工号提交（末位 x 自动大写 X）；不填工号则不带该字段，不覆盖原值', async () => {
    const w: any = mountAs(UserRole.ADMIN);
    await flushPromises();
    await editButtons(w)[0].trigger('click');
    await flushPromises();
    w.vm.form.employee_id_card = '32010419900101111x';
    await w.vm.submitForm();
    await flushPromises();
    expect(mockUpdateUser).toHaveBeenCalledWith(1, expect.objectContaining({ employee_id_card: '32010419900101111X' }));

    mockUpdateUser.mockClear();
    await editButtons(w)[0].trigger('click');
    await flushPromises();
    w.vm.form.real_name = '管理员（改名）';
    await w.vm.submitForm();
    await flushPromises();
    expect(mockUpdateUser).toHaveBeenCalledTimes(1);
    expect(mockUpdateUser.mock.calls[0][1]).not.toHaveProperty('employee_id_card');
  });

  it('18 位校验：位数不足不发请求，弹窗留在原地', async () => {
    const w: any = mountAs(UserRole.ADMIN);
    await flushPromises();
    await editButtons(w)[0].trigger('click');
    await flushPromises();
    w.vm.form.employee_id_card = '3201041990010111';
    await w.vm.submitForm();
    await flushPromises();
    expect(mockUpdateUser).not.toHaveBeenCalled();
  });

  it('工号重复：后端返回的唯一性提示显示在编辑弹窗里，弹窗不关', async () => {
    mockUpdateUser.mockRejectedValueOnce({ response: { data: { msg: '工号（身份证号）320104199001011234 已被其他账号使用' } } });
    const w: any = mountAs(UserRole.ADMIN);
    await flushPromises();
    await editButtons(w)[0].trigger('click');
    await flushPromises();
    w.vm.form.employee_id_card = '320104199001011234';
    await w.vm.submitForm();
    await flushPromises();
    expect(w.vm.saveError).toContain('已被其他账号使用');
    expect(w.text()).toContain('已被其他账号使用');
  });

  it('新建用户弹窗：ADMIN 可直接录入工号并在创建时提交；SUPERVISOR 看不到该字段', async () => {
    const w: any = mountAs(UserRole.ADMIN);
    await flushPromises();
    await w.findAll('button').find((b: any) => b.text() === '新建用户')!.trigger('click');
    await flushPromises();
    expect(w.text()).not.toContain('当前工号'); // 新建没有「当前工号」提示
    w.vm.form.username = 'new_worker';
    w.vm.form.real_name = '新员工';
    w.vm.form.role = 'BUSINESS';
    w.vm.form.password = 'pass1234';
    w.vm.form.employee_id_card = '32010419900101111x';
    await w.vm.submitForm();
    await flushPromises();
    expect(mockCreateUser).toHaveBeenCalledWith(expect.objectContaining({ employee_id_card: '32010419900101111X' }));

    const sup: any = mountAs(UserRole.SUPERVISOR);
    await flushPromises();
    await sup.findAll('button').find((b: any) => b.text() === '新建用户')!.trigger('click');
    await flushPromises();
    expect(sup.text()).not.toContain('工号');
  });

  it('编辑时可显式清空已填工号：勾选后提交空串（后端落 NULL），不填则保持原值', async () => {
    const w: any = mountAs(UserRole.ADMIN);
    await flushPromises();
    await editButtons(w)[0].trigger('click');
    await flushPromises();
    expect(w.text()).toContain('清空已填工号');
    w.vm.clearIdCard = true;
    await flushPromises();
    expect(w.vm.form.employee_id_card).toBe('');
    await w.vm.submitForm();
    await flushPromises();
    expect(mockUpdateUser).toHaveBeenCalledWith(1, expect.objectContaining({ employee_id_card: '' }));
  });

  it('按姓名/工号搜索：keyword 透传给列表接口（后端同时匹配姓名/工号/用户名）', async () => {
    const w: any = mountAs(UserRole.ADMIN);
    await flushPromises();
    w.vm.keyword = ' 业务小王 ';
    await searchButton(w).trigger('click');
    await flushPromises();
    expect(mockAdminListUsers).toHaveBeenLastCalledWith({ keyword: '业务小王' });
  });
});
