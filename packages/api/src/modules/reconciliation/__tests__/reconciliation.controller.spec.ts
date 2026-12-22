// DTO 装饰器与控制器元数据都靠 reflect-metadata，单测配置没全局引入，这里显式补一句
import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ReconciliationController } from '../reconciliation.controller';
import { UpdateReconciliationDraftDto } from '../dto/update-reconciliation-draft.dto';
import { CreateReconciliationDto } from '../dto/create-reconciliation.dto';
import { QueryReconciliationDto } from '../dto/query-reconciliation.dto';
import { ReviewReconciliationDto } from '../dto/review-reconciliation.dto';
import { ROLES_KEY } from '../../../common/decorators/roles.decorator';
import { UserRole } from '@i9/types';
import { MenuGuard, MENU_ACCESS_KEY } from '../../../common/guards/menu.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';

// 与 main.ts 全局 ValidationPipe 同一口径
const check = (cls: any, body: any) =>
  validate(plainToInstance(cls, body), { whitelist: true, forbidNonWhitelisted: true });

describe('ReconciliationController 审查回归', () => {
  // B068：改草稿的 body 此前是内联类型，ValidationPipe 整体跳过
  it('B068 前端实际发的改草稿 body 原样放行（含 null=清空、空串）', async () => {
    expect(await check(UpdateReconciliationDraftDto, { invoice_no: '', invoice_amount: 900, tax_rate: null, description: '' })).toHaveLength(0);
    expect(await check(UpdateReconciliationDraftDto, { invoice_no: 'FP-1', tax_rate: 13, description: '备注' })).toHaveLength(0);
  });

  it('B068 税率发成空对象 / 字符串 / 99999 → 门口 400，不再算出 NaN 或越列宽 500', async () => {
    for (const bad of [{}, 'abc', 99999, -1, NaN]) {
      const errs = await check(UpdateReconciliationDraftDto, { tax_rate: bad });
      expect(errs.map((e) => e.property)).toContain('tax_rate');
    }
    const errs = await check(UpdateReconciliationDraftDto, { invoice_no: 'X'.repeat(101) });
    expect(errs.map((e) => e.property)).toContain('invoice_no');
  });

  it('B068 建单 DTO 税率同样封顶 100', async () => {
    const errs = await check(CreateReconciliationDto, { type: 'CONTRACT', factory_id: 1, tax_rate: 1000 });
    expect(errs.map((e) => e.property)).toContain('tax_rate');
  });

  it('复核待办仅允许有对账菜单的业务员，不能通过查询参数指定其他人', async () => {
    const service = { reviewInbox: jest.fn().mockResolvedValue([]) };
    const c = new ReconciliationController(service as any);
    const reflector = new Reflector();
    const permits = (role: UserRole, menu_keys = ['reconciliations']) => {
      const ctx = {
        getHandler: () => c.reviewInbox,
        getClass: () => ReconciliationController,
        switchToHttp: () => ({ getRequest: () => ({ user: { role, menu_keys } }) }),
      } as unknown as ExecutionContext;
      return new RolesGuard(reflector).canActivate(ctx) && new MenuGuard(reflector).canActivate(ctx);
    };
    expect(permits(UserRole.BUSINESS)).toBe(true);
    expect(() => permits(UserRole.BUSINESS, ['payments'])).toThrow(ForbiddenException);
    for (const role of [UserRole.SUPERVISOR, UserRole.ADMIN, UserRole.FINANCE]) {
      expect(() => permits(role)).toThrow(ForbiddenException);
    }
    await c.reviewInbox({ user: { id: 35 }, query: { created_by: 99 } });
    expect(service.reviewInbox).toHaveBeenCalledWith(35);
  });

  it('#187 待办必须同时有主管角色和对账菜单，依据登录账号查询', async () => {
    const service = { approvalInbox: jest.fn().mockResolvedValue([]) };
    const c = new ReconciliationController(service as any);
    expect(Reflect.getMetadata(ROLES_KEY, c.approvalInbox)).toEqual([UserRole.SUPERVISOR]);
    expect(Reflect.getMetadata(MENU_ACCESS_KEY, c.approvalInbox)).toEqual(['reconciliations']);
    await c.approvalInbox({ user: { id: 35 } });
    expect(service.approvalInbox).toHaveBeenCalledWith(35);
  });

  // B079：只读接口按「对账管理」菜单授权
  it('B079 列表/详情声明 @MenuAccess(reconciliations)，控制器挂上 MenuGuard', () => {
    const proto = ReconciliationController.prototype as any;
    expect(Reflect.getMetadata(MENU_ACCESS_KEY, proto.findAll)).toEqual(['reconciliations']);
    expect(Reflect.getMetadata(MENU_ACCESS_KEY, proto.findOne)).toEqual(['reconciliations']);
    const guards: any[] = Reflect.getMetadata('__guards__', ReconciliationController) ?? [];
    expect(guards).toContain(MenuGuard);
  });

  it.each(['remove', 'returnContract'] as const)('%s 仅限有对账菜单的财务、主管和管理员', (method) => {
    const reflector = new Reflector();
    const permits = (role: UserRole, menu_keys?: string[]) => {
      const ctx = {
        getHandler: () => ReconciliationController.prototype[method],
        getClass: () => ReconciliationController,
        switchToHttp: () => ({ getRequest: () => ({ user: { role, menu_keys } }) }),
      } as unknown as ExecutionContext;
      return new RolesGuard(reflector).canActivate(ctx) && new MenuGuard(reflector).canActivate(ctx);
    };
    for (const role of [UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE]) {
      expect(permits(role)).toBe(true);
    }
    expect(permits(UserRole.FINANCE, ['reconciliations'])).toBe(true);
    expect(() => permits(UserRole.FINANCE, ['payments'])).toThrow(ForbiddenException);
    expect(() => permits(UserRole.BUSINESS, ['reconciliations'])).toThrow(ForbiddenException);
  });

  it('#234 业务复核 DTO 校验 business_remark 长度并透传给 service.review', async () => {
    expect(await check(ReviewReconciliationDto, { business_remark: '客人加单 50 件，实发超合同数已确认' })).toHaveLength(0);
    const over = await check(ReviewReconciliationDto, { business_remark: '长'.repeat(501) });
    expect(over.map((e) => e.property)).toContain('business_remark');

    const service = { review: jest.fn().mockResolvedValue({ id: 116 }) };
    const c = new ReconciliationController(service as any);
    await c.review(116, { business_remark: '客人临时追加 20 件' }, { user: { id: 8, role: UserRole.BUSINESS } });
    expect(service.review).toHaveBeenCalledWith(116, { id: 8, role: UserRole.BUSINESS }, undefined, '客人临时追加 20 件');
  });
});

// #171：业务下拉选项接口 + 列表参数
describe('#171 对账单按业务员筛', () => {
  const parse = async (q: any) => {
    const o: any = plainToInstance(QueryReconciliationDto, q);
    return { o, errs: await validate(o, { whitelist: true, forbidNonWhitelisted: true }) };
  };

  it('下拉清空发的空串不筛也不报错；字符串 id 转数字；0 / 非数字被拦', async () => {
    let r = await parse({ created_by: '' });
    expect(r.errs).toEqual([]);
    expect(r.o.created_by).toBeUndefined();
    r = await parse({ created_by: '9' });
    expect(r.errs).toEqual([]);
    expect(r.o.created_by).toBe(9);
    expect((await parse({ created_by: '0' })).errs.length).toBeGreaterThan(0);
    expect((await parse({ created_by: 'abc' })).errs.length).toBeGreaterThan(0);
  });

  it('owners 与列表同一菜单授权，且声明在 :id 之前（否则被 ParseIntPipe 当 id 拦成 400）', () => {
    const proto: any = ReconciliationController.prototype;
    expect(Reflect.getMetadata(MENU_ACCESS_KEY, proto.listOwners)).toEqual(Reflect.getMetadata(MENU_ACCESS_KEY, proto.findAll));
    const names = Object.getOwnPropertyNames(proto);
    expect(names.indexOf('listOwners')).toBeGreaterThan(-1);
    expect(names.indexOf('listOwners')).toBeLessThan(names.indexOf('findOne'));
  });
});
