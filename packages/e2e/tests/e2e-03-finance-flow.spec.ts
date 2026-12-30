import { request } from '@playwright/test';
import { test, expect } from '../fixtures/auth.fixture';

const API = process.env.E2E_API_URL ?? 'http://localhost:3001/api/v1';
const ADMIN_PASS = process.env.E2E_ADMIN_PASS ?? 'Admin@123';

const FINANCE_ROUTES: Array<{ path: string; heading: string }> = [
  { path: '/finance/dashboard', heading: '财务工作台' },
  { path: '/finance/setup', heading: '账套与科目' },
  { path: '/finance/bank', heading: '银行流水与出纳协作' },
  { path: '/finance/invoice', heading: '发票与抵扣中心' },
  { path: '/finance/wage', heading: '工资与个税（四步倒序核算）' },
  { path: '/finance/reimburse', heading: '员工报销' },
  { path: '/finance/voucher', heading: '会计凭证' },
  { path: '/finance/ledger', heading: '会计账簿' },
  { path: '/finance/close', heading: '月末结账' },
  { path: '/finance/report', heading: '财务报表' },
];

test.describe('E2E-03: 财务模块十页路由、核心交互与接口校验', () => {
  test('切换主体重定向路径 /finance 自动落回财务工作台', async ({ adminPage, isMobile }) => {
    test.skip(!!isMobile, '管理端桌面版');
    await adminPage.goto('/finance');
    await expect(adminPage).toHaveURL(/\/finance\/dashboard/);
    await expect(adminPage.locator('.fin-head-title h1')).toContainText('财务工作台');
  });

  test('全部十个财务页面无控制台报错、无未捕获异常且无页面级横向溢出', async ({ adminPage, isMobile }) => {
    test.skip(!!isMobile, '管理端桌面版');
    await adminPage.setViewportSize({ width: 1366, height: 860 });

    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    adminPage.on('pageerror', (err) => pageErrors.push(err.message));
    adminPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    for (const item of FINANCE_ROUTES) {
      await adminPage.goto(item.path);
      await expect(adminPage.locator('.fin-page')).toBeVisible();
      await expect(adminPage.locator('.fin-head-title h1')).toContainText(item.heading);
      const overflow = await adminPage.evaluate(() => {
        return document.documentElement.scrollWidth > document.documentElement.clientWidth + 2;
      });
      expect(overflow, `${item.path} 存在页面级横向溢出`).toBe(false);
    }

    expect(pageErrors, `存在未捕获页面异常：${pageErrors.join(' | ')}`).toEqual([]);
    expect(consoleErrors, `存在控制台错误：${consoleErrors.join(' | ')}`).toEqual([]);
  });

  test('会计账簿支持五页签切换及本年连续与仅看当月区间切换', async ({ adminPage, isMobile }) => {
    test.skip(!!isMobile, '管理端桌面版');
    await adminPage.goto('/finance/ledger');
    await expect(adminPage.locator('.fin-ledger-tabs .fin-ledger-tab')).toHaveCount(5);

    const tabLabels = ['总账', '银行分户明细账', '往来单位明细账', '末级明细账', '科目余额表（含末级）'];
    for (const label of tabLabels) {
      await adminPage.locator('.fin-ledger-tab').filter({ hasText: label }).click();
      await expect(adminPage.locator('.fin-ledger-tab.active')).toContainText(label);
    }

    await adminPage.getByText('仅看当月', { exact: true }).click();
    await adminPage.getByText('本年连续（01月起）', { exact: true }).click();
    await expect(adminPage.locator('.fin-balance-bar')).toBeVisible();
  });

  test('财务报表展示四大勾稽校验并支持会企 01 至 04 四页签切换', async ({ adminPage, isMobile }) => {
    test.skip(!!isMobile, '管理端桌面版');
    await adminPage.goto('/finance/report');
    await expect(adminPage.locator('.fin-recon-chip')).toHaveCount(4);
    await expect(adminPage.locator('.fin-ledger-tab')).toHaveCount(4);

    for (const label of ['利润表（会企02）', '现金流量表（会企03）', '所有者权益变动表（会企04）', '资产负债表（会企01）']) {
      await adminPage.locator('.fin-ledger-tab').filter({ hasText: label }).click();
      await expect(adminPage.locator('.fin-ledger-tab.active')).toContainText(label);
    }
  });

  test('核心财务读取接口返回业务码 0', async ({ isMobile }) => {
    test.skip(!!isMobile, '仅执行一次接口校验');
    const ctx = await request.newContext();
    const loginResp = await ctx.post(`${API}/auth/login`, {
      data: { username: 'admin', password: ADMIN_PASS },
    });
    expect(loginResp.ok()).toBe(true);
    const loginBody = await loginResp.json();
    const token: string = loginBody.data?.access_token ?? loginBody.access_token ?? '';
    expect(token.length).toBeGreaterThan(0);

    const optResp = await ctx.get(`${API}/company-scope/options`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(optResp.ok()).toBe(true);
    const optBody = await optResp.json();
    const firstCompany = (optBody.data ?? [])[0];
    expect(firstCompany?.id).toBeTruthy();

    const headers = {
      Authorization: `Bearer ${token}`,
      'X-Company-Profile-Id': String(firstCompany.id),
    };
    const endpoints = [
      `${API}/finance/setup/overview`,
      `${API}/finance/ledger/trial-balance`,
      `${API}/finance/period/checks`,
      `${API}/finance/reports/financial`,
    ];
    for (const url of endpoints) {
      const resp = await ctx.get(url, { headers });
      expect(resp.ok(), `${url} HTTP 状态异常`).toBe(true);
      const body = await resp.json();
      expect(body.code, `${url} 业务码异常`).toBe(0);
    }
    await ctx.dispose();
  });
});
