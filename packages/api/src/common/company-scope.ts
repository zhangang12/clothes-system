import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

const activeCompany = new AsyncLocalStorage<number>();

export function withCompany<T>(id: number, work: () => T): T {
  if (!Number.isSafeInteger(id) || id <= 0) throw new BadRequestException('主体无效');
  return activeCompany.run(id, work);
}

export function currentCompanyId(): number | undefined {
  return activeCompany.getStore();
}

export function companyWhere(): { company_id?: number } {
  const id = currentCompanyId();
  return id === undefined ? {} : { company_id: id };
}

export function scopeQuery<T extends ObjectLiteral>(qb: SelectQueryBuilder<T>, alias: string): SelectQueryBuilder<T> {
  const id = currentCompanyId();
  return id === undefined ? qb : qb.andWhere(`${alias}.company_id = :activeCompanyId`, { activeCompanyId: id });
}

// Alias is a table alias supplied by the query, and the id is validated in withCompany.
export function companySql(alias?: string): string {
  const id = currentCompanyId();
  return id === undefined ? '' : ` AND ${alias ? alias + '.' : ''}company_id = ${id}`;
}

export function assertCompany(row: { company_id?: number | string | null } | null | undefined): void {
  const id = currentCompanyId();
  if (id !== undefined && Number(row?.company_id) !== id) throw new NotFoundException('当前主体下未找到该单据');
}
