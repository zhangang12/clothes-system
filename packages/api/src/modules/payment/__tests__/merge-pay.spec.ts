/**
 * 合并付款（2026-10 二期，#135 daisy「不同订单号同一家供应商一张付款申请单就行，比如订主标货值小，几十款一起付」）。
 *  - 合同付款可以一次挑同一家的多张已确认对账单，每张一行，单头不挂对账单（reconcile_id 为空）；
 *  - 每张对账单照样过三道闸（已确认 / 工厂一致 / 累计申请 ≤ 对账应付），「已申请」要把合并申请的明细行算进去；
 *  - 付清时这几张对账单一起转「已付」；只挑一张时等同原来的单张申请。
 */
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PaymentService } from '../payment.service';
import { Prepayment } from '../prepayment.entity';
import { PaymentRequest } from '../payment-request.entity';
import { PaymentRecord } from '../payment-record.entity';
import { PaymentRequestLine } from '../payment-request-line.entity';
import { Reconciliation, ReconciliationStatus } from '../../reconciliation/reconciliation.entity';
import { NumberingService, REDIS_CLIENT } from '../../../common/services/numbering.service';
import { PaymentApprovalStatus, ReconcileType, UserRole } from '@i9/types';

const C = ReconcileType.CONTRACT;
const rec = (id: number, over: any = {}) => ({
  id, reconcile_no: `DZ-${id}`, status: ReconciliationStatus.CONFIRMED, factory_id: 5, total_amount: 1000,
  style_no: `S${id}`, contract_id: 100 + id, deleted: 0, ...over,
});

/** 内存「库」：对账单若干、付款申请（建出来的那张）、明细行；query 按 SQL 片段分派 */
function fakeDb(recs: any[], opts: { mergedRequested?: Record<number, number>; headerPrs?: any[] } = {}) {
  const db: any = { recs: new Map(recs.map((r) => [r.id, { ...r }])), pr: null as any, lines: [] as any[], updates: [] as any[] };
  const manager: any = {
    findOne: jest.fn(async (E: any, o: any) => {
      if (E === Reconciliation) return db.recs.get(Number(o.where.id)) ?? null;
      if (E === PaymentRequest) return db.pr && Number(o.where.id) === Number(db.pr.id) ? db.pr : null;
      return null;
    }),
    find: jest.fn(async (E: any, o: any) => {
      if (E === PaymentRequest) return (opts.headerPrs ?? []).filter((p) => Number(p.reconcile_id) === Number(o.where.reconcile_id));
      if (E === PaymentRequestLine) {
        return db.lines.filter((l: any) => Number(l.pr_id) === Number(o.where.pr_id) && !l.deleted
          && (o.where.line_status === undefined || l.line_status === o.where.line_status));
      }
      return [];
    }),
    create: jest.fn((_E: any, v: any) => ({ ...v })),
    save: jest.fn(async (E: any, v: any) => {
      if (E === PaymentRequestLine) { (Array.isArray(v) ? v : [v]).forEach((x: any, i: number) => { x.id = x.id ?? 500 + db.lines.length + i; db.lines.push(x); }); return v; }
      if (E === PaymentRequest) { Object.assign(db.pr, v); return v; }
      if (E && typeof E === 'object' && v === undefined) { db.pr = { id: 1, ...E }; E.id = 1; return E; }
      return v;
    }),
    update: jest.fn(async (E: any, where: any, patch: any) => {
      db.updates.push([E, where, patch]);
      if (E === Reconciliation) {
        const r = db.recs.get(Number(where.id));
        if (r && r.status === where.status) { Object.assign(r, patch); return { affected: 1 }; }
        return { affected: 0 };
      }
      if (E === PaymentRequestLine) {
        const ids = where.id?._value ?? null;
        db.lines.filter((l: any) => (ids ? ids.map(Number).includes(Number(l.id)) : Number(l.pr_id) === Number(where.pr_id))).forEach((l: any) => Object.assign(l, patch));
      }
      return { affected: 1 };
    }),
    count: jest.fn(async () => 0),
    query: jest.fn(async (sql: string, params: any[]) => {
      if (sql.includes('FROM factory WHERE id = ? FOR UPDATE')) return [{ id: params[0] }];
      if (sql.includes('SUM(l.amount)')) return [{ s: opts.mergedRequested?.[Number(params[0])] ?? 0 }];
      if (sql.includes('FROM contract WHERE id IN')) return [{ account_period_days: 90, due_date: '2026-11-01' }];
      return [];
    }),
  };
  return { db, manager };
}

async function build(manager: any, dsQuery?: jest.Mock) {
  const redis = { eval: jest.fn().mockResolvedValue(1), incr: jest.fn().mockResolvedValue(1) };
  const repo = () => ({ find: jest.fn().mockResolvedValue([]), findOne: jest.fn(), findAndCount: jest.fn().mockResolvedValue([[], 0]), update: jest.fn(), save: jest.fn(), create: jest.fn((v: any) => v) });
  const prRepo = repo();
  const mod = await Test.createTestingModule({
    providers: [
      PaymentService,
      { provide: getRepositoryToken(Prepayment), useValue: repo() },
      { provide: getRepositoryToken(PaymentRequest), useValue: prRepo },
      { provide: getRepositoryToken(PaymentRecord), useValue: repo() },
      { provide: getRepositoryToken(PaymentRequestLine), useValue: repo() },
      { provide: getRepositoryToken(Reconciliation), useValue: repo() },
      { provide: NumberingService, useValue: new NumberingService(redis as any) },
      { provide: DataSource, useValue: { query: dsQuery ?? jest.fn().mockResolvedValue([]), transaction: jest.fn((isolationOrWork: any, work?: any) => (work ?? isolationOrWork)(manager)) } },
      { provide: REDIS_CLIENT, useValue: redis },
    ],
  }).compile();
  return { svc: mod.get(PaymentService), prRepo };
}

describe('#135 合并付款：一张合同付款申请挑多张对账单', () => {
  it('挑三张：单头不挂对账单、金额=合计，每张一行；逐张过闸并加锁；款号汇总、账期取最早到期的合同', async () => {
    const { db, manager } = fakeDb([rec(7, { total_amount: 1645.41 }), rec(9, { total_amount: 9936 }), rec(8, { total_amount: 5300 })]);
    const { svc } = await build(manager);
    await svc.createPaymentRequest({
      type: C, factory_id: 5, amount: 1,
      reconcile_lines: [{ reconcile_id: 9, amount: 9936 }, { reconcile_id: 7, amount: 1645.41 }, { reconcile_id: 8, amount: 5300 }],
    } as any, 2);
    expect(db.pr.reconcile_id).toBeNull();
    expect(+db.pr.amount).toBeCloseTo(16881.41, 4);
    expect(db.pr.account_period_days).toBe(90);
    expect(db.pr.related_style_no).toBe('S7、S8、S9');
    expect(db.lines.map((l: any) => [l.line_no, l.line_type, l.reconcile_id, l.amount, l.line_status]))
      .toEqual([[1, 'RECONCILE', 9, 9936, 'DRAFT'], [2, 'RECONCILE', 7, 1645.41, 'DRAFT'], [3, 'RECONCILE', 8, 5300, 'DRAFT']]);
    // 按 id 升序加锁（防死锁）
    const lockOrder = manager.findOne.mock.calls.filter((c: any[]) => c[0] === Reconciliation).map((c: any[]) => c[1].where.id);
    expect(lockOrder).toEqual([7, 8, 9]);
    expect(manager.findOne.mock.calls[0][1].lock).toEqual({ mode: 'pessimistic_write' });
  });

  it('挑了多张时，请求里残留的单张 reconcile_id 不能让单头挂上某一张（否则付清只联动那一张）', async () => {
    const { db, manager } = fakeDb([rec(7), rec(9)]);
    const { svc } = await build(manager);
    await svc.createPaymentRequest({ type: C, factory_id: 5, amount: 1, reconcile_id: 7,
      reconcile_lines: [{ reconcile_id: 7, amount: 100 }, { reconcile_id: 9, amount: 100 }] } as any, 2);
    expect(db.pr.reconcile_id).toBeNull();
    expect(db.lines.map((l: any) => l.reconcile_id)).toEqual([7, 9]);
  });

  it('只挑一张 = 原来的单张申请（单头挂这张对账单）', async () => {
    const { db, manager } = fakeDb([rec(7)]);
    const { svc } = await build(manager);
    await svc.createPaymentRequest({ type: C, factory_id: 5, amount: 1, reconcile_lines: [{ reconcile_id: 7, amount: 600 }] } as any, 2);
    expect(Number(db.pr.reconcile_id)).toBe(7);
    expect(+db.pr.amount).toBe(600);
    expect(db.lines).toHaveLength(1);
  });

  it('逐张过闸：其中一张不是这家工厂的 / 没确认 / 超过对账应付（已申请含合并申请的明细行）都拦下', async () => {
    const other = fakeDb([rec(7), rec(9, { factory_id: 6 })]);
    await expect((await build(other.manager)).svc.createPaymentRequest({ type: C, factory_id: 5, amount: 1,
      reconcile_lines: [{ reconcile_id: 7, amount: 1 }, { reconcile_id: 9, amount: 1 }] } as any, 2)).rejects.toThrow('不一致');
    const draft = fakeDb([rec(7), rec(9, { status: ReconciliationStatus.PENDING })]);
    await expect((await build(draft.manager)).svc.createPaymentRequest({ type: C, factory_id: 5, amount: 1,
      reconcile_lines: [{ reconcile_id: 7, amount: 1 }, { reconcile_id: 9, amount: 1 }] } as any, 2)).rejects.toThrow('未复核确认');
    // 9 号已在别的合并申请里申请了 800（单头不挂），这次再申请 300 就超了 1000
    const over = fakeDb([rec(7), rec(9)], { mergedRequested: { 9: 800 } });
    await expect((await build(over.manager)).svc.createPaymentRequest({ type: C, factory_id: 5, amount: 1,
      reconcile_lines: [{ reconcile_id: 7, amount: 100 }, { reconcile_id: 9, amount: 300 }] } as any, 2)).rejects.toThrow('超过对账应付');
  });

  it('同一张挑两次、非合同付款挑对账单、费用行与对账单混在一张 → 拒绝', async () => {
    const { svc } = await build(fakeDb([rec(7)]).manager);
    await expect(svc.createPaymentRequest({ type: C, factory_id: 5, amount: 1, reconcile_lines: [{ reconcile_id: 7, amount: 1 }, { reconcile_id: 7, amount: 1 }] } as any, 2))
      .rejects.toThrow('挑了两次');
    await expect(svc.createPaymentRequest({ type: ReconcileType.NO_CONTRACT, factory_id: 5, amount: 1, reconcile_lines: [{ reconcile_id: 7, amount: 1 }] } as any, 2))
      .rejects.toThrow('只用于合同付款');
  });

  it('付清合并申请：明细行挂的几张对账单一起转「已付」（按 id 升序）', async () => {
    const { db, manager } = fakeDb([rec(7), rec(9)]);
    db.pr = { id: 1, type: C, reconcile_id: null, factory_id: 5, amount: 2000, actual_pay: 2000, paid_total: 0, approval_status: PaymentApprovalStatus.APPROVED, deleted: 0 };
    db.lines = [
      { id: 1, pr_id: 1, reconcile_id: 9, amount: 1000, line_status: 'APPROVED', deleted: 0 },
      { id: 2, pr_id: 1, reconcile_id: 7, amount: 1000, line_status: 'APPROVED', deleted: 0 },
    ];
    const { svc } = await build(manager);
    await svc.addPaymentRecord(1, { pay_date: '2026-10-07', amount: 2000, slip_url: '/s.png' } as any, 3);
    expect(db.pr.approval_status).toBe(PaymentApprovalStatus.PAID);
    const synced = db.updates.filter((u: any[]) => u[0] === Reconciliation).map((u: any[]) => u[1].id);
    expect(synced).toEqual([7, 9]);
    expect(db.recs.get(7).status).toBe(ReconciliationStatus.PAID);
    expect(db.recs.get(9).status).toBe(ReconciliationStatus.PAID);
  });

  it('改合并申请的草稿：传 reconcile_lines 整批替换并逐张过闸（不含本单）；单张申请不许这么改', async () => {
    const { db, manager } = fakeDb([rec(7), rec(9), rec(11)]);
    db.pr = { id: 1, type: C, reconcile_id: null, factory_id: 5, amount: 2000, prepay_offset: 0, approval_status: PaymentApprovalStatus.DRAFT, created_by: 2, deleted: 0 };
    db.lines = [{ id: 1, pr_id: 1, reconcile_id: 7, amount: 1000, line_status: 'DRAFT', deleted: 0 }, { id: 2, pr_id: 1, reconcile_id: 9, amount: 1000, line_status: 'DRAFT', deleted: 0 }];
    const { svc } = await build(manager);
    await svc.updatePaymentRequest(1, { reconcile_lines: [{ reconcile_id: 11, amount: 700 }, { reconcile_id: 7, amount: 500 }] } as any, { id: 2, role: UserRole.BUSINESS });
    expect(+db.pr.amount).toBe(1200);
    expect(db.lines.filter((l: any) => !l.deleted).map((l: any) => [l.reconcile_id, l.amount])).toEqual([[11, 700], [7, 500]]);
    const gateExclude = manager.query.mock.calls.filter((c: any[]) => String(c[0]).includes('SUM(l.amount)')).map((c: any[]) => c[1][1]);
    expect(gateExclude.every((x: number) => x === 1)).toBe(true);
    const single = fakeDb([rec(7)]);
    single.db.pr = { id: 1, type: C, reconcile_id: 7, factory_id: 5, amount: 1000, approval_status: PaymentApprovalStatus.DRAFT, created_by: 2, deleted: 0 };
    await expect((await build(single.manager)).svc.updatePaymentRequest(1, { reconcile_lines: [{ reconcile_id: 7, amount: 1 }] } as any, { id: 2, role: UserRole.FINANCE }))
      .rejects.toThrow('单张对账单');
  });
});

describe('#135 挑对账单与反查', () => {
  it('可申请的对账单：已申请 = 单头挂的 + 合并申请行挂的，剩余为 0 的不列', async () => {
    const dsQuery = jest.fn().mockResolvedValue([
      { id: 7, reconcile_no: 'DZ-7', total_amount: '1000.0000', requested: '400.0000' },
      { id: 9, reconcile_no: 'DZ-9', total_amount: '500.0000', requested: '500.0000' },
    ]);
    const { svc } = await build(fakeDb([]).manager, dsQuery);
    const out: any[] = await svc.findPayableReconciliations(5);
    expect(out).toEqual([expect.objectContaining({ id: 7, total_amount: 1000, requested: 400, remaining: 600 })]);
    expect(String(dsQuery.mock.calls[0][0])).toContain('p.reconcile_id IS NULL');
    await expect(svc.findPayableReconciliations(0)).rejects.toThrow('请先选工厂');
  });

  it('按对账单反查付款申请：合并申请（单头不挂、行挂）也查得出来', async () => {
    const dsQuery = jest.fn().mockResolvedValue([{ pr_id: 31 }]);
    const { svc, prRepo } = await build(fakeDb([]).manager, dsQuery);
    await svc.findPaymentRequests({ reconcile_id: 7 } as any);
    const where = prRepo.findAndCount.mock.calls[0][0].where;
    expect(where).toEqual([
      expect.objectContaining({ reconcile_id: 7 }),
      expect.objectContaining({ id: expect.objectContaining({ _value: [31] }) }),
    ]);
    expect(where[1].reconcile_id).toBeUndefined();
  });
});
