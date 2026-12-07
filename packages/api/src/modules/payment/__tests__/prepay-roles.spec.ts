import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { PaymentController } from '../payment.controller';
import { UserRole } from '@i9/types';
import { ROLES_KEY } from '../../../common/decorators/roles.decorator';

/**
 * 预付款权限（2026-08-22 用户拍板放开到业务）。
 *
 * 口径：**登记**类动作放开到业务（与「创建付款申请」同一档），
 * 业务可提交本人草稿，审批、登记实付及标记已付由管理员与财务办理——
 * 业务能登记一笔预付，但这笔钱要真花出去必须走付款申请并被审批，冲抵就发生在 approve 那一步。
 */
const rolesOf = (method: keyof PaymentController) =>
  new Reflector().get<UserRole[]>(ROLES_KEY, PaymentController.prototype[method] as any);

describe('预付款与付款的角色口径', () => {
  it('UT-PP-01: 创建预付款 —— 管理员/财务/业务都可以', () => {
    expect(rolesOf('createPrepayment')).toEqual(
      expect.arrayContaining([UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS]),
    );
  });

  it('UT-PP-02: 查余额跟着一起放开——能登记却看不到余额就是笔糊涂账', () => {
    expect(rolesOf('getPrepayBalance')).toEqual(
      expect.arrayContaining([UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS]),
    );
  });

  it('UT-PP-03: 审批仍然不给业务——这是钱真正出去的那一步', () => {
    expect(rolesOf('approvePaymentRequest')).not.toContain(UserRole.BUSINESS);
    expect(rolesOf('approvePaymentRequest')).toEqual(expect.arrayContaining([UserRole.ADMIN, UserRole.FINANCE]));
  });

  it('UT-PP-04: 业务员可提交本人草稿，登记实付和标记已付仍限财务权限', () => {
    expect(rolesOf('submitPaymentRequest')).toEqual([UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS]);
    for (const m of ['addRecord', 'markPaid'] as const) {
      expect(rolesOf(m)).not.toContain(UserRole.BUSINESS);
    }
  });

  // #152（2026-09-24 老板拍板）：删除草稿从仅管理员放开到财务与业务——业务限本人创建的（service 把关，见 payment.service.spec）
  it('UT-PP-05: 删除付款申请：管理员、财务、业务（业务限本人草稿）；版师等其它角色仍不行', () => {
    expect(rolesOf('removePaymentRequest')).toEqual([UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS]);
    expect(rolesOf('removePaymentRequest')).not.toContain(UserRole.PATTERNMAKER);
  });
});
