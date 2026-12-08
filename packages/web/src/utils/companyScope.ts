import { shallowRef } from 'vue';

export interface CompanyOption {
  id: number;
  name: string;
  short_name?: string | null;
  is_default?: number | boolean;
}

export const currentCompany = shallowRef<CompanyOption | null>(null);
export const companyOptions = shallowRef<CompanyOption[]>([]);
export const COMPANY_HEADER = 'X-Company-Profile-Id';
export const COMPANY_OPTIONS_CHANGED = 'i9:company-options-changed';

const preferenceKey = (userId: number) => 'i9.company.' + userId;
function previousCompany(userId: number): number {
  const key = preferenceKey(userId);
  // 同一员工打开两个浏览器标签时，已打开的页面继续使用自己顶栏中的公司。
  const value = sessionStorage.getItem(key) ?? localStorage.getItem(key);
  return Number(value);
}
export function rememberCompanyForTab(userId: number, companyId: number) {
  sessionStorage.setItem(preferenceKey(userId), String(companyId));
}
export function rememberCompany(userId: number, companyId: number) {
  rememberCompanyForTab(userId, companyId);
  localStorage.setItem(preferenceKey(userId), String(companyId));
}
export function initializeCompany(rows: CompanyOption[], userId: number | null) {
  const options = rows.map(row => ({ ...row, id: Number(row.id) }));
  companyOptions.value = options;
  const previous = userId ? previousCompany(userId) : null;
  currentCompany.value = options.find(row => row.id === previous)
    ?? options.find(row => Number(row.is_default) === 1)
    ?? options[0] ?? null;
  if (userId && currentCompany.value) rememberCompanyForTab(userId, currentCompany.value.id);
}
export function resetCompany() {
  currentCompany.value = null;
  companyOptions.value = [];
}
export function companyStorageSuffix(): string {
  return currentCompany.value ? '.company-' + currentCompany.value.id : '';
}
