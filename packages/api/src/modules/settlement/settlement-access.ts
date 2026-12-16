import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, ExecutionContext, ForbiddenException, Injectable, NestInterceptor } from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull, Or } from 'typeorm';
import { Observable } from 'rxjs';
import { resolveMenuKeys, UserRole } from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { canAccessCrossCompany } from './cross-company';

const access = new AsyncLocalStorage<Set<number>>();

export function withSettlementAccess<T>(ids: Set<number>, action: () => T): T {
  return access.run(ids, action);
}

// 既有账号限制优先。财务在结算菜单内可直接办理达泰与滔远，其他主体不随公司列表自动扩展。
export function financePair(companies: { id: number | string; name: string }[]) {
  const pair = ['南京达泰服装有限公司', '江苏滔远体育户外用品有限公司'].map(name =>
    companies.filter(company => company.name.trim() === name));
  return pair.every(rows => rows.length === 1) ? pair.map(rows => Number(rows[0].id)) : [];
}

export function settlementGrants(role: string, active: number[], setting?: string) {
  if (!canAccessCrossCompany(role)) return new Set<number>();
  if (setting === undefined) return new Set<number>();
  try {
    const ids = JSON.parse(setting);
    if (Array.isArray(ids)) return new Set(active.filter(id => ids.includes(id)));
  } catch { /* 配置无效，拒绝跨主体访问 */ }
  return new Set<number>();
}

/**
 * 未配置账号级授权时的默认可办主体：
 *  - 优先沿用「南京达泰 + 江苏滔远」两家唯一全称（生产正式口径）；
 *  - 名称不明确时不扩大可见范围。有显式配置时以配置为准。
 */
export function defaultGrantCompanies(role: string, companies: { id: number | string; name: string }[]): number[] {
  if (!canAccessCrossCompany(role)) return [];
  return financePair(companies);
}

async function loadGrants(db: DataSource | EntityManager, user: { id: number; role: UserRole; menu_keys?: string[] | null }) {
  if (!canAccessCrossCompany(user.role) || !resolveMenuKeys(user.role, user.menu_keys ?? null).includes('settlements')) {
    return new Set<number>();
  }
  const companies = await db.query('SELECT id,name FROM company_profile WHERE deleted=0');
  const [grant] = await db.query('SELECT cfg_value FROM sys_config WHERE cfg_key=?',
    ['settlement_companies.' + user.id]);
  if (!grant) return new Set(defaultGrantCompanies(user.role, companies));
  return settlementGrants(user.role, companies.map(row => Number(row.id)), grant?.cfg_value);
}

// 跨公司引用原订单只允许达泰出口、滔远接单，不跟随一般合并结算的可选主体扩展。
export async function datexOrderPair(
  db: DataSource | EntityManager,
  user: { id: number; role: UserRole; menu_keys?: string[] | null },
): Promise<{ exportId: number; costId: number } | null> {
  const ids = await loadGrants(db, user);
  if (ids.size < 2) return null;
  const [exportId, costId] = financePair(await db.query('SELECT id,name FROM company_profile WHERE deleted=0'));
  return ids.has(exportId) && ids.has(costId) ? { exportId, costId } : null;
}

// 退税核销与撤销由退税控制器发起，不能依赖结算控制器的拦截器。
export async function checkRefundAccess(manager: EntityManager, userId: number, exportId: number, costId: number) {
  const [user] = await manager.query('SELECT id,role,menu_keys FROM sys_user WHERE id=? AND status=1', [userId]);
  if (!user) throw new ForbiddenException('账号无效');
  if (typeof user.menu_keys === 'string') user.menu_keys = JSON.parse(user.menu_keys);
  checkPair(exportId, costId, await loadGrants(manager, user));
}

export function checkPair(exportId: number, costId: number, ids = access.getStore()) {
  if (!ids || !ids.has(exportId) || !ids.has(costId) || exportId === costId) {
    throw new ForbiddenException('当前账号没有同时办理这两家公司的结算权限');
  }
}

export function allowedCostCompanies() {
  const ids = access.getStore();
  const current = Number(currentCompanyId());
  return ids?.has(current) ? [...ids].filter(id => id !== current) : [];
}

export function visibleSettlements() {
  const costs = allowedCostCompanies();
  if (!costs.length) return { settlement_scope: 'SINGLE' };
  return { cost_company_id: Or(IsNull(), In(costs)) };
}

@Injectable()
export class SettlementAccessInterceptor implements NestInterceptor {
  constructor(private readonly db: DataSource) {}

  async intercept(ctx: ExecutionContext, next: CallHandler) {
    const req = ctx.switchToHttp().getRequest();
    const company = currentCompanyId();
    if (!company) throw new ForbiddenException('请选择当前公司');
    const ids = await loadGrants(this.db, req.user);
    // 统一校验原单，包括收汇、费用、重开和确认等沿用的单主体接口。
    if (req.params.id) {
      const [record] = await this.db.query(
        'SELECT settlement_scope,cost_company_id FROM settlement WHERE company_id=? AND id=? AND deleted=0',
        [company, req.params.id]);
      if (record?.settlement_scope === 'CROSS_COMPANY') {
        checkPair(company, Number(record.cost_company_id), ids);
      }
    }
    return new Observable(observer => withSettlementAccess(ids, () => next.handle().subscribe(observer)));
  }
}
