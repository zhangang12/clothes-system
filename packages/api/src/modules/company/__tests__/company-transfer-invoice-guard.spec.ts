import { UserRole } from '@i9/types';
import { withCompany } from '../../../common/company-scope';
import { CompanyTransferService } from '../company-transfer.service';

const DATAI = { id: 1, name: '南京达泰服装有限公司' };
const TAOYUAN = { id: 3, name: '江苏滔远体育户外用品有限公司' };

describe('达泰 → 滔远修改公司主体时保护达泰出口发票不被连带拖走', () => {
  const actor = { id: 7, role: UserRole.BUSINESS, menu_keys: null };

  interface Fixture {
    docs: Array<{ kind: string; id: number; no: string; companyId: number; createdBy: number; state?: string | null; modified?: string }>;
    edges: Array<{ relationId: number; leftId: number; rightId: number }>;
    settlements?: Array<{ settlement_no: string; company_id: number; status: string; profit_reviewed_at: any }>;
    linkedItems?: Array<{ settled_at: any; order_currency: string; invoice_currency: string }>;
    domesticReceipts?: Array<{ id: number }>;
    fromId?: number;
    toId?: number;
  }

  function makeService(fx: Fixture) {
    const updates: Array<{ sql: string; params: any[] }> = [];
    const logs: any[] = [];
    const manager: any = {
      query: jest.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('FROM company_profile WHERE id IN')) return [DATAI, TAOYUAN];
        if (sql.includes('FROM company_profile WHERE deleted=0')) return [DATAI, TAOYUAN];
        if (sql.startsWith("SELECT '")) {
          const allIds = new Set(params.flat().map(Number));
          return fx.docs
            .filter((d) => sql.includes(`SELECT '${d.kind}' kind`) && allIds.has(d.id))
            .map((d) => ({
              kind: d.kind, id: d.id, no: d.no, companyId: d.companyId, createdBy: d.createdBy,
              customerId: null, buyerId: null, state: d.state ?? null, modified: d.modified ?? '2026-12-22 10:00:00',
            }));
        }
        if (sql.includes('SELECT DISTINCT') && sql.includes('relationId')) {
          return fx.edges.filter((e) => {
            const pFlat = params.flat().map(Number);
            return pFlat.includes(e.leftId) || pFlat.includes(e.rightId);
          });
        }
        if (sql.includes('FROM settlement') && sql.includes('profit_reviewed_at')) {
          return fx.settlements ?? [];
        }
        if (sql.includes('o.settled_at, o.currency AS order_currency')) {
          return fx.linkedItems ?? [{ settled_at: null, order_currency: 'USD', invoice_currency: 'USD' }];
        }
        if (sql.includes('FROM domestic_receipt WHERE export_invoice_id')) {
          return fx.domesticReceipts ?? [];
        }
        if (sql.includes('SELECT id FROM ') && sql.includes('FOR UPDATE')) {
          const ids: number[] = params[0] ?? [];
          return ids.map((id) => ({ id }));
        }
        if (sql.startsWith('UPDATE ')) {
          updates.push({ sql, params });
          return { affectedRows: (params[1] ?? []).length };
        }
        if (sql.startsWith('INSERT INTO change_log')) {
          logs.push(...(params[0] ?? []));
          return { affectedRows: (params[0] ?? []).length };
        }
        return [];
      }),
    };
    const db: any = {
      transaction: jest.fn(async (_iso: any, cb: any) => cb(manager)),
    };
    const customers: any = { visibleCustomerIds: jest.fn(async () => null) };
    const service = new CompanyTransferService(db, customers);
    return { service, updates, logs };
  }

  // relations 索引：contract->order_main = 5，export_invoice->order_main = 21，settlement->order_main = 18
  const REL_CONTRACT_ORDER = 5;
  const REL_SETTLEMENT_ORDER = 18;
  const REL_INVOICE_ORDER = 21;

  it('达泰订单（含拼柜出口发票）改到滔远：出口发票留在达泰，不拖走同票其他订单，变更日志留痕', async () => {
    const { service, updates, logs } = makeService({
      docs: [
        { kind: 'order_main', id: 232, no: 'O-20261204-018', companyId: 1, createdBy: 7 },
        { kind: 'order_main', id: 233, no: 'O-20261204-019', companyId: 1, createdBy: 7 },
        { kind: 'contract', id: 501, no: 'HT-20261204-001', companyId: 1, createdBy: 7 },
        { kind: 'export_invoice', id: 10, no: 'S26DTX0110', companyId: 1, createdBy: 2 },
      ],
      edges: [
        { relationId: REL_CONTRACT_ORDER, leftId: 501, rightId: 232 },
        { relationId: REL_INVOICE_ORDER, leftId: 10, rightId: 232 },
        { relationId: REL_INVOICE_ORDER, leftId: 10, rightId: 233 },
      ],
    });

    const preview = await withCompany(1, () => service.preview(actor, { kind: 'order_main', id: 232 }, 3));
    expect(preview.blockers).toEqual([]);
    expect(preview.retainedInvoices).toEqual(['S26DTX0110']);
    expect(preview.documents.map((d) => `${d.kind}:${d.id}`)).toEqual(['order_main:232', 'contract:501']);

    await withCompany(1, () => service.apply(actor, { kind: 'order_main', id: 232 }, 3, preview.token));
    expect(updates.map((u) => u.sql)).not.toEqual(expect.arrayContaining([expect.stringContaining('UPDATE export_invoice')]));
    expect(updates.some((u) => u.sql.startsWith('UPDATE order_main') && u.params[1].join(',') === '232')).toBe(true);
    expect(updates.some((u) => u.sql.startsWith('UPDATE contract') && u.params[1].join(',') === '501')).toBe(true);
    expect(logs.every((row) => String(row[4]).includes('关联出口发票 S26DTX0110 保留在原公司'))).toBe(true);
  });

  it('达泰订单或结算单在达泰已有结算草稿/已确认结算时，保留达泰出口发票并明确阻断', async () => {
    const baseDocs = [
      { kind: 'order_main', id: 220, no: 'O-20261204-006', companyId: 1, createdBy: 7 },
      { kind: 'settlement', id: 90, no: 'JS-I27.105.00563-001', companyId: 1, createdBy: 2, state: 'DRAFT' },
      { kind: 'export_invoice', id: 3, no: 'S26DTX0107', companyId: 1, createdBy: 2 },
    ];
    const baseEdges = [
      { relationId: REL_SETTLEMENT_ORDER, leftId: 90, rightId: 220 },
      { relationId: REL_INVOICE_ORDER, leftId: 3, rightId: 220 },
    ];

    const draft = await withCompany(1, () => makeService({
      docs: baseDocs,
      edges: baseEdges,
      settlements: [{ settlement_no: 'JS-I27.105.00563-001', company_id: 1, status: 'DRAFT', profit_reviewed_at: null }],
    }).service.preview(actor, { kind: 'order_main', id: 220 }, 3));
    expect(draft.retainedInvoices).toEqual(['S26DTX0107']);
    expect(draft.documents.some((d) => d.kind === 'export_invoice')).toBe(false);
    expect(draft.blockers.some((b) => b.includes('JS-I27.105.00563-001') && b.includes('删除旧草稿'))).toBe(true);

    const confirmed = await withCompany(1, () => makeService({
      docs: baseDocs,
      edges: baseEdges,
      settlements: [{ settlement_no: 'JS-I27.105.00563-001', company_id: 1, status: 'CONFIRMED', profit_reviewed_at: null }],
    }).service.preview(actor, { kind: 'order_main', id: 220 }, 3));
    expect(confirmed.blockers.some((b) => b.includes('已确认'))).toBe(true);
  });

  it('已结清订单、币种不一致、保留发票已用于内销抵减均阻断拆分', async () => {
    const base = {
      docs: [
        { kind: 'order_main', id: 232, no: 'O-1', companyId: 1, createdBy: 7 },
        { kind: 'export_invoice', id: 10, no: 'S26DTX0110', companyId: 1, createdBy: 2 },
      ],
      edges: [{ relationId: REL_INVOICE_ORDER, leftId: 10, rightId: 232 }],
    };

    const settled = await withCompany(1, () => makeService({
      ...base,
      linkedItems: [{ settled_at: '2026-12-20 00:00:00', order_currency: 'USD', invoice_currency: 'USD' }],
    }).service.preview(actor, { kind: 'order_main', id: 232 }, 3));
    expect(settled.blockers.some((b) => b.includes('已结清'))).toBe(true);

    const mismatch = await withCompany(1, () => makeService({
      ...base,
      linkedItems: [{ settled_at: null, order_currency: 'CNY', invoice_currency: 'USD' }],
    }).service.preview(actor, { kind: 'order_main', id: 232 }, 3));
    expect(mismatch.blockers.some((b) => b.includes('币种不一致'))).toBe(true);

    const offset = await withCompany(1, () => makeService({
      ...base,
      domesticReceipts: [{ id: 88 }],
    }).service.preview(actor, { kind: 'order_main', id: 232 }, 3));
    expect(offset.blockers.some((b) => b.includes('内销美元抵减'))).toBe(true);
  });

  it('反向（滔远 → 达泰）及直接对出口发票本身改主体不受此限制', async () => {
    const admin = { id: 1, role: UserRole.ADMIN, menu_keys: null };

    // 滔远 → 达泰：订单连同滔远出口发票一并转去达泰
    const toDatai = await withCompany(3, () => makeService({
      docs: [
        { kind: 'order_main', id: 232, no: 'O-1', companyId: 3, createdBy: 7 },
        { kind: 'export_invoice', id: 10, no: 'S26DTX0110', companyId: 3, createdBy: 2 },
      ],
      edges: [{ relationId: REL_INVOICE_ORDER, leftId: 10, rightId: 232 }],
    }).service.preview(admin, { kind: 'order_main', id: 232 }, 1));
    expect(toDatai.retainedInvoices).toBeUndefined();
    expect(toDatai.documents.map((d) => `${d.kind}:${d.id}`)).toEqual(['order_main:232', 'export_invoice:10']);

    // 直接从出口发票入口改主体（达泰 → 滔远）：明确操作出口发票本身时正常纳入
    const directInvoice = await withCompany(1, () => makeService({
      docs: [
        { kind: 'order_main', id: 232, no: 'O-1', companyId: 1, createdBy: 7 },
        { kind: 'export_invoice', id: 10, no: 'S26DTX0110', companyId: 1, createdBy: 2 },
      ],
      edges: [{ relationId: REL_INVOICE_ORDER, leftId: 10, rightId: 232 }],
    }).service.preview(admin, { kind: 'export_invoice', id: 10 }, 3));
    expect(directInvoice.retainedInvoices).toBeUndefined();
    expect(directInvoice.documents.map((d) => `${d.kind}:${d.id}`)).toEqual(['order_main:232', 'export_invoice:10']);
  });
});
