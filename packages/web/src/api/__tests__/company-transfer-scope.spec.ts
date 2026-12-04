import type { AxiosAdapter } from 'axios';
import { expect, it } from 'vitest';
import { http } from '../index';
import { companyScopeApi } from '../companyScope';
import { COMPANY_HEADER, initializeCompany, resetCompany } from '@/utils/companyScope';

it('原单预览与确认使用当前主体，历史待归类清单和公司选项保持全局范围', async () => {
  const prior = http.defaults.adapter;
  const sent: Record<string, unknown> = {};
  const adapter: AxiosAdapter = async config => {
    sent[config.url!] = config.headers.get(COMPANY_HEADER);
    return { data: { code: 0, data: {} }, status: 200, statusText: 'OK', headers: {}, config };
  };
  http.defaults.adapter = adapter;
  localStorage.setItem('token', 'test');
  initializeCompany([{ id: 4, name: '甲' }, { id: 9, name: '乙' }], 7);
  try {
    await companyScopeApi.options();
    await companyScopeApi.pending({ page: 1, size: 10 });
    await companyScopeApi.previewTransfer('contract', 7, 9);
    await companyScopeApi.transfer('contract', 7, 9, 'v1');
    expect(sent).toEqual({
      '/company-scope/options': undefined,
      '/company-scope/pending': undefined,
      '/company-scope/contract/7/transfer-preview': '4',
      '/company-scope/contract/7/transfer': '4',
    });
  } finally {
    http.defaults.adapter = prior;
    localStorage.removeItem('token');
    resetCompany();
  }
});
