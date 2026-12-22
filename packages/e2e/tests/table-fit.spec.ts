import { test, expect, type Page } from '@playwright/test';

// 只验证布局和操作，所有业务数据均为模拟数据，不访问订单库。
async function mockOrders(page: Page) {
  const pos = [
    { po_no: '6800183718', bds_order_no: 'APP-SS27-051', order_qty: 1500, invoice_qty: 1491, currency: 'USD', unit_price: 8.2, amount: 12300 },
    { po_no: '6800183719', bds_order_no: 'APP-SS27-052', order_qty: 900, invoice_qty: 893, currency: 'CNY', unit_price: 52, amount: 46800 },
  ];
  const order = {
    id: 701, company_id: 1, status: 'CONFIRMED', order_no: 'O-20261204-007', style_no: 'I27.340.07736',
    buyer_name: 'Riachuelo', delivery_date: '2026-12-20', salesperson: '张明', qty_total: 2400,
    po_details: pos, po_totals: pos.map(({ currency, amount }) => ({ currency, amount })),
    matrix: { matrix_data: { pos, rows: [{ style_no: 'I27.340.07736', color: '藏青', size: 'M', qtys: [1500, 900] }] } },
    materials: ['平纹布', '透气网布', '拉链', '松紧带', '水洗标', '吊牌'].map((item_name, index) => ({
      id: index + 1, item_name, part: index < 2 ? '里料' : '辅料', color: '藏青', supplier: '华新纺织',
      unit: index < 2 ? '米' : '个', unit_price: 4.5, net_usage: 0.82, loss_rate: 3, shipped_qty: 1800,
    })),
  };
  await page.addInitScript(() => {
    localStorage.setItem('token', 'test.' + btoa(JSON.stringify({ sub: 701 })) + '.test');
    localStorage.setItem('role', 'ADMIN');
    localStorage.setItem('realName', '测试用户');
  });
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1/'.length);
    const responses: Record<string, unknown> = {
      'company-scope/options': [{ id: 1, name: '南京达泰服装有限公司', is_default: 1 }],
      'factories/select': [{ id: 1, name: '华新纺织' }],
      orders: [order], 'orders/701': order,
    };
    const data = responses[path] ?? [];
    await route.fulfill({ json: { code: 0, data, total: Array.isArray(data) ? data.length : 1 } });
  });
}

test('订单列表及材料明细保持单行横向排版，支持列设置隐藏并保留勾选与输入', async ({ page, isMobile }, info) => {
  test.skip(!!isMobile, '管理端桌面版');
  await mockOrders(page);
  await page.setViewportSize({ width: 1366, height: 850 });
  await page.goto('/orders');
  const list = page.locator('.list-page .business-list-table');
  const row = list.locator('tr.el-table__row').first();
  await expect(row).toContainText('6800183718');
  await expect(row).toContainText('6800183719');
  await expect(row).toContainText('USD 12300.00');
  await expect(row).toContainText('CNY 46800.00');
  await expect(list).not.toHaveAttribute('data-fit-wrapped', '');
  await expect(list.locator('thead th.order-po-cell').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('orders.png') });

  const checkbox = row.locator('.el-checkbox');
  await checkbox.click();
  // 订单列表支持用户自定义隐藏列，勾选状态不丢失
  await page.locator('.list-page .table-cols-trigger').click();
  await page.locator('.table-cols-item').filter({ hasText: 'BDS订单号' }).click();
  await expect(list.locator('thead')).not.toContainText('BDS订单号');
  await page.locator('.table-cols-head button').filter({ hasText: '全部显示' }).click();
  await expect(list.locator('thead')).toContainText('BDS订单号');
  await expect(checkbox.locator('input')).toBeChecked();

  await row.locator('.action-more').click();
  await expect(page.locator('.doc-actions-popper').getByText('查看', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page).toHaveURL(/\/orders\/701\/edit/);

  const materials = page.locator('.form-body .business-list-table');
  const rows = materials.locator('tr.el-table__row');
  await expect(rows).toHaveCount(6);
  await expect(materials).not.toHaveAttribute('data-fit-wrapped', '');
  await expect(materials.locator('thead th.mat-primary')).toBeVisible();

  const settings = page.locator('.mat-columns-trigger');
  await settings.evaluate(el => {
    el.scrollIntoView({ block: 'start' });
    const scroller = el.closest('.el-main') ?? document.scrollingElement;
    scroller?.scrollBy({ top: -120, behavior: 'instant' });
  });
  await page.screenshot({ path: info.outputPath('materials.png') });
  const first = rows.first();
  for (const label of ['品名', '系统采购量', '最终采购量', '实际发货数量']) {
    await expect(materials.locator('thead th').filter({ hasText: label })).toBeVisible();
  }
  await expect(first.locator('td.mat-final input')).toHaveValue('2028');
  await expect.poll(() => first.evaluate(tr => new Set([...tr.cells].map(td => td.offsetTop)).size)).toBe(1);
  await first.locator('.el-checkbox').click();
  const name = first.locator('.mat-name input');
  await name.fill('平纹布（调整）');
  await settings.click();
  await page.getByRole('button', { name: '全部显示', exact: true }).click();
  await expect(materials.locator('thead')).toContainText('码带');
  await page.locator('.mat-columns-list label').filter({ hasText: '码带' }).click();
  await expect(materials.locator('thead')).not.toContainText('码带');
  await settings.click();
  await page.getByRole('button', { name: '添加行', exact: true }).click();
  await expect(rows).toHaveCount(7);
  await expect(first.locator('.el-checkbox input')).toBeChecked();
  await expect(name).toHaveValue('平纹布（调整）');
});
