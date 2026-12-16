import { ConflictException, ForbiddenException } from '@nestjs/common';
import { withCompany } from '../../../common/company-scope';
import { MaterialLinkController } from '../material-link.controller';

describe('合同明细核对来源', () => {
  const line = { id: 290, contract_id: 63, order_id: 35, style_no: 'MNA263F522', item_name: '0.1双面胶', unit_price: '15.0000', qty: 70 };
  const candidate = { id: 419, order_id: 40, order_no: 'O-20260811-003', ordered: '66.1878', unit_price: '15.0000' };
  function context(rows: object[] = [candidate], linked: number[] = [], settlements: object[] = []) {
    const manager = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('SELECT cm.id, cm.order_material_id')) return [line];
        if (sql.includes('SELECT cm.id FROM')) return [];
        if (sql.includes('SELECT id FROM order_main')) return [{ id: 40 }];
        if (sql.includes('FROM settlement s')) return settlements;
        if (sql.includes('SELECT m.id,m.order_id')) return rows;
        if (sql.includes('SELECT cm.order_material_id FROM')) return linked.map(order_material_id => ({ order_material_id }));
        if (sql.startsWith('UPDATE contract_material')) return { affectedRows: 1 };
        throw Error(sql);
      }),
      insert: jest.fn(),
    };
    const controller = new MaterialLinkController({ transaction: (work: Function) => work(manager) } as any);
    const preview = () => withCompany(1, () => controller.choices(290));
    return { controller, preview, manager };
  }

  it('只为唯一且同价的可用候选给出提示，预览不写数据', async () => {
    const { preview, manager } = context();
    expect((await preview()).suggestedId).toBe(419);
    expect(manager.insert).not.toHaveBeenCalled();
    expect(manager.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
    for (const rows of [[candidate, { ...candidate, id: 420 }], [{ ...candidate, unit_price: '13.0000' }]]) {
      expect((await context(rows).preview()).suggestedId).toBeNull();
    }
    expect((await context([candidate], [419]).preview()).candidates).toEqual([]);
  });

  it('本司上下文缺失或双主体权限不满足时拒绝', async () => {
    const { controller } = context();
    await expect(controller.choices(290)).rejects.toBeInstanceOf(ForbiddenException);
    const cross = context([candidate], [], [{ status: 'DRAFT', settlement_scope: 'CROSS_COMPANY', company_id: 1, cost_company_id: 2 }]);
    await expect(cross.preview()).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('核对后原始信息发生变化，旧预览不可提交', async () => {
    const { revision } = await context().preview();
    const { controller, manager } = context([{ ...candidate, ordered: 77 }]);
    const save = () => controller.bind(290, { revision, materialId: 419, basis: '盖章合同' }, { user: { id: 2 } });
    await expect(withCompany(1, save)).rejects.toBeInstanceOf(ConflictException);
    expect(manager.insert).not.toHaveBeenCalled();
  });
});
