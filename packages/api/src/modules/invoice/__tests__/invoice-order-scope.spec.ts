import { UserRole } from '@i9/types';
import { withCompany } from '../../../common/company-scope';
import { checkIncomeOwner, invoiceCostCompany, selectedCostCompany } from '../invoice-order-scope';

const actor = { id: 9, role: UserRole.FINANCE, menu_keys: ['settlements', 'export-invoices'] };
const companies = [{ id: 12, name: '南京达泰服装有限公司' }, { id: 14, name: '江苏滔远体育户外用品有限公司' }];
function database(grant?: string) {
  return { query: jest.fn(async (sql: string) => sql.includes('company_profile') ? companies
    : sql.includes('sys_config') && grant ? [{ cfg_value: grant }] : []) } as any;
}

describe('达泰出口发票的订单范围', () => {
  it.each([UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR])('仅允许 %s 在达泰选择滔远', async role => {
    const db = database();
    const user = { ...actor, role };
    await withCompany(12, async () => {
      expect(await selectedCostCompany(db, user)).toBeNull();
      expect(db.query).not.toHaveBeenCalled();
      expect(await selectedCostCompany(db, user, 14)).toBe(14);
      await expect(selectedCostCompany(db, user, 9)).rejects.toMatchObject({ status: 403 });
    });
    expect(await withCompany(14, () => invoiceCostCompany(db, user))).toBeNull();
  });

  it('业务账号、缺菜单、单主体授权均不可选外司订单', async () => {
    await withCompany(12, async () => {
      for (const user of [{ ...actor, role: UserRole.BUSINESS }, { ...actor, menu_keys: ['export-invoices'] },
        { ...actor, menu_keys: ['settlements'] }]) {
        await expect(selectedCostCompany(database(), user, 14)).rejects.toMatchObject({ status: 403 });
      }
      await expect(selectedCostCompany(database('[12]'), actor, 14)).rejects.toMatchObject({ status: 403 });
      await expect(selectedCostCompany(database('[12,14]'), actor, 14)).resolves.toBe(14);
    });
  });

  it('同一订单已开内销发票、已有其他公司发票或已确认结算均须先核对', async () => {
    await withCompany(12, async () => {
      for (const table of ['domestic_invoice_order', 'export_invoice_item', 'settlement']) {
        const db = { query: jest.fn(async (sql: string) => sql.includes('FROM ' + table) ? [{}] : []) } as any;
        await expect(checkIncomeOwner(db, [81], true)).rejects.toThrow();
      }
    });
  });
});
