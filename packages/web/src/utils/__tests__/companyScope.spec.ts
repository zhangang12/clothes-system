import { beforeEach, describe, expect, it } from 'vitest';
import { currentCompany, initializeCompany, rememberCompany, resetCompany } from '../companyScope';

const companies = [
  { id: 10, name: '甲公司', is_default: 1 },
  { id: 20, name: '乙公司', is_default: 0 },
];

describe('员工当前的本司主体', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); resetCompany(); });

  it('新员工从默认公司进入。同一页签仍使用画面所示公司，即使另一页签切换过主体', () => {
    initializeCompany(companies, 3);
    expect(currentCompany.value?.id).toBe(10);
    localStorage.setItem('i9.company.3', '20');
    initializeCompany(companies, 3);
    expect(currentCompany.value?.id).toBe(10);
    sessionStorage.clear();
    initializeCompany(companies, 3);
    expect(currentCompany.value?.id).toBe(20);
    initializeCompany(companies, 4);
    expect(currentCompany.value?.id).toBe(10);
  });

  it('已停用的公司不会继续进入业务请求', () => {
    rememberCompany(3, 20);
    initializeCompany(companies.filter(row => row.id === 10), 3);
    expect(currentCompany.value?.name).toBe('甲公司');
    initializeCompany([], 3);
    expect(currentCompany.value).toBeNull();
  });
});
