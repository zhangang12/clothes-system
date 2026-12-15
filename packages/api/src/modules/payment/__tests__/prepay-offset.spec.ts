/**
 * #160 qiao「预付款发票上传后可以更改为货款吧」（2026-10-07 老板拍板 A）：
 *  - 财务批准时定冲抵预付多少（覆盖建单时填的），全额冲抵批准即已付；
 *  - 已批准、还没付清的申请可以「用预付冲抵」，抵完即已付，对账单一起转已付；
 *  - 两处都不能超过该厂可用预付余额、不能超过应付/未付，冲抵不记付款流水。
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
import { PaymentApprovalStatus, ReconcileType } from '@i9/types';

const S = PaymentApprovalStatus;

/** 内存「库」：一张付款申请、该厂若干笔预付、对账单若干、明细行 */
function fakeDb(pr: any, prepays: any[], opts: { recs?: any[]; lines?: any[] } = {}) {
  const db: any = {
    pr: { prepay_offset: 0, paid_total: 0, pending_line_count: 0, deleted: 0, company_id:1, factory_id: 5, ...pr },
    prepays: prepays.map((p) => ({ used_amount: 0, company_id:1, factory_id: 5, ...p })),
    recs: new Map((opts.recs ?? []).map((r) => [r.id, { ...r }])),
    lines: (opts.lines ?? []).map((l) => ({ deleted: 0, ...l })),
    saved: [] as any[],
  };
  const manager: any = {
    findOne: jest.fn(async (E: any, o: any) => {
      if (E === PaymentRequest) return Number(o.where.id) === Number(db.pr.id) ? db.pr : null;
      if (E === Reconciliation) return db.recs.get(Number(o.where.id)) ?? null;
      return null;
    }),
    find: jest.fn(async (E: any, o: any) => {
      if (E === Prepayment) return db.prepays.filter((p: any) => Number(p.factory_id) === Number(o.where.factory_id));
      if (E === PaymentRequestLine) {
        return db.lines.filter((l: any) => Number(l.pr_id) === Number(o.where.pr_id) && !l.deleted
          && (o.where.line_status === undefined || l.line_status === o.where.line_status));
      }
      return [];
    }),
    save: jest.fn(async (E: any, v: any) => { db.saved.push([E, v]); return v; }),
    create: jest.fn((_E: any, v: any) => ({ ...v })),
    update: jest.fn(async (E: any, where: any, patch: any) => {
      if (E === Reconciliation) {
        const r = db.recs.get(Number(where.id));
        if (r && r.status === where.status) { Object.assign(r, patch); return { affected: 1 }; }
        return { affected: 0 };
      }
      return { affected: 1 };
    }),
    count: jest.fn(async () => 0),
    query: jest.fn(async () => []),
  };
  return { db, manager };
}

async function build(manager: any) {
  const redis = { eval: jest.fn().mockResolvedValue(1), incr: jest.fn().mockResolvedValue(1) };
  const repo = () => ({ find: jest.fn().mockResolvedValue([]), findOne: jest.fn(), update: jest.fn(), save: jest.fn(), create: jest.fn((v: any) => v) });
  const mod = await Test.createTestingModule({
    providers: [
      PaymentService,
      { provide: getRepositoryToken(Prepayment), useValue: repo() },
      { provide: getRepositoryToken(PaymentRequest), useValue: repo() },
      { provide: getRepositoryToken(PaymentRecord), useValue: repo() },
      { provide: getRepositoryToken(PaymentRequestLine), useValue: repo() },
      { provide: getRepositoryToken(Reconciliation), useValue: repo() },
      { provide: NumberingService, useValue: new NumberingService(redis as any) },
      { provide: DataSource, useValue: { query: jest.fn().mockResolvedValue([]), transaction: jest.fn((isolationOrWork: any, work?: any) => (work ?? isolationOrWork)(manager)) } },
      { provide: REDIS_CLIENT, useValue: redis },
    ],
  }).compile();
  return mod.get(PaymentService);
}

const recordSaves = (db: any) => db.saved.filter(([E]: any[]) => E === PaymentRecord);
const conf = (id: number) => ({ id, status: ReconciliationStatus.CONFIRMED, type: ReconcileType.CONTRACT });

describe('#160 批准时定冲抵', () => {
  it('门户自动建的单（建单冲抵 0）批准时填部分冲抵：应付减少、预付从最早一笔扣、仍是已批准等付款', async () => {
    const { db, manager } = fakeDb(
      { id: 1, approval_status: S.PENDING, amount: 21000, actual_pay: 21000, reconcile_id: 9 },
      [{ id: 2, amount: 5000, balance: 5000 }, { id: 3, amount: 14000, balance: 14000 }],
      { recs: [conf(9)] },
    );
    const svc = await build(manager);
    const res = await svc.approvePaymentRequest(1, 7, 8000, {sources:[{prepayment_id:2,amount:5000},{prepayment_id:3,amount:3000}]});
    expect(res.approval_status).toBe(S.APPROVED);
    expect(+db.pr.prepay_offset).toBe(8000);
    expect(+db.pr.actual_pay).toBe(13000);
    expect(db.prepays.map((p: any) => [p.balance, p.used_amount])).toEqual([[0, 5000], [11000, 3000]]);
    expect(db.recs.get(9).status).toBe(ReconciliationStatus.CONFIRMED); // 没付清不联动
    expect(recordSaves(db)).toHaveLength(0);
  });

  it('全额冲抵：批准即已付、对账单转已付、不补付款流水', async () => {
    const { db, manager } = fakeDb(
      { id: 1, approval_status: S.PENDING, amount: 19000, actual_pay: 19000, reconcile_id: 9 },
      [{ id: 2, amount: 19000, balance: 19000 }], { recs: [conf(9)] },
    );
    const svc = await build(manager);
    const res = await svc.approvePaymentRequest(1, 7, 19000, {sources:[{prepayment_id:2,amount:19000}]});
    expect(res.approval_status).toBe(S.PAID);
    expect(+db.pr.actual_pay).toBe(0);
    expect(db.pr.paid_by).toBe(7);
    expect(db.recs.get(9).status).toBe(ReconciliationStatus.PAID);
    expect(db.prepays[0].balance).toBe(0);
    expect(recordSaves(db)).toHaveLength(0);
  });

  it('财务改小建单时填的冲抵（填 0 = 不冲）：按财务填的扣，不按建单时的扣', async () => {
    const { db, manager } = fakeDb(
      { id: 1, approval_status: S.PENDING, amount: 1000, prepay_offset: 600, actual_pay: 400 },
      [{ id: 2, amount: 900, balance: 900 }],
    );
    const svc = await build(manager);
    await svc.approvePaymentRequest(1, 7, 0);
    expect(+db.pr.prepay_offset).toBe(0);
    expect(+db.pr.actual_pay).toBe(1000);
    expect(db.prepays[0].balance).toBe(900);
  });

  it('仅有旧拟冲抵金额不能扣减，必须确认来源', async () => {
    const { db, manager } = fakeDb(
      { id: 1, approval_status: S.PENDING, amount: 1000, prepay_offset: 600, actual_pay: 400 },
      [{ id: 2, amount: 900, balance: 900 }],
    );
    const svc = await build(manager);
    await expect(svc.approvePaymentRequest(1, 7)).rejects.toThrow(/来源/);
    expect(+db.pr.prepay_offset).toBe(600);
    expect(+db.pr.actual_pay).toBe(400);
    expect(db.prepays[0].balance).toBe(900);
  });

  it('超过余额 / 超过申请金额都拦下，单据与预付不动', async () => {
    for (const [offset, msg] of [[901, /超过可用余额/], [1000.01, /不能超过付款申请金额/]] as const) {
      const { db, manager } = fakeDb(
        { id: 1, approval_status: S.PENDING, amount: 1000, actual_pay: 1000 },
        [{ id: 2, amount: 2000, balance: offset === 901 ? 900 : 2000 }],
      );
      const svc = await build(manager);
      await expect(svc.approvePaymentRequest(1, 7, offset)).rejects.toThrow(msg);
      expect(db.pr.approval_status).toBe(S.PENDING);
      expect(+db.pr.prepay_offset).toBe(0);
      expect(db.prepays[0].used_amount).toBe(0);
    }
  });

  it('已批准的单审追加行时不接受改冲抵（追加行不冲抵，要冲去「用预付冲抵」）', async () => {
    const { db, manager } = fakeDb(
      { id: 1, approval_status: S.APPROVED, amount: 1500, actual_pay: 1000, pending_line_count: 1, type: ReconcileType.NO_CONTRACT },
      [{ id: 2, amount: 900, balance: 900 }],
      { lines: [{ id: 11, pr_id: 1, amount: 500, line_status: 'PENDING' }] },
    );
    const svc = await build(manager);
    await expect(svc.approvePaymentRequest(1, 7, 100)).rejects.toThrow(/用预付冲抵/);
    expect(+db.pr.actual_pay).toBe(1000);
    expect(db.prepays[0].balance).toBe(900);
  });
});

describe('#160 已批准未付清：用预付冲抵', () => {
  it('部分冲抵：应付减少、冲抵累加、预付扣减，仍是已批准；不记付款流水', async () => {
    const { db, manager } = fakeDb(
      { id: 1, approval_status: S.APPROVED, amount: 21000, prepay_offset: 100, actual_pay: 20900, paid_total: 0, reconcile_id: 9 },
      [{ id: 2, amount: 19000, balance: 19000 }], { recs: [conf(9)] },
    );
    const svc = await build(manager);
    const res: any = await svc.offsetWithPrepay(1, 19000, 7, {sources:[{prepayment_id:2,amount:19000}]});
    expect(res.offset).toBe(19000);
    expect(res.balance).toBe(1900);
    expect(db.pr.approval_status).toBe(S.APPROVED);
    expect(+db.pr.prepay_offset).toBe(19100);
    expect(+db.pr.actual_pay).toBe(1900);
    expect(db.prepays[0]).toMatchObject({ balance: 0, used_amount: 19000 });
    expect(db.recs.get(9).status).toBe(ReconciliationStatus.CONFIRMED);
    expect(recordSaves(db)).toHaveLength(0);
  });

  it('已付一部分、剩下的全用预付抵：转已付，合并申请的每张对账单都转已付', async () => {
    const { db, manager } = fakeDb(
      { id: 1, approval_status: S.APPROVED, amount: 3000, actual_pay: 3000, paid_total: 1000, reconcile_id: null },
      [{ id: 2, amount: 2500, balance: 2500 }],
      { recs: [conf(7), conf(8)], lines: [
        { id: 11, pr_id: 1, reconcile_id: 7, amount: 1000, line_status: 'APPROVED' },
        { id: 12, pr_id: 1, reconcile_id: 8, amount: 2000, line_status: 'APPROVED' },
      ] },
    );
    const svc = await build(manager);
    const res: any = await svc.offsetWithPrepay(1, 2000, 7, {sources:[{prepayment_id:2,amount:2000}]});
    expect(res.balance).toBe(0);
    expect(db.pr.approval_status).toBe(S.PAID);
    expect(db.pr.paid_by).toBe(7);
    expect(+db.pr.paid_total).toBe(1000); // 已付不动，只认真实流水
    expect([db.recs.get(7).status, db.recs.get(8).status]).toEqual([ReconciliationStatus.PAID, ReconciliationStatus.PAID]);
  });

  it('超过未付余额 / 超过预付余额都拦下，什么都不动', async () => {
    const cases: [number, number, RegExp][] = [[1500.01, 5000, /超过未付余额 1500.00/], [1200, 1199.99, /超过该厂可用预付余额 1199.99/]];
    for (const [amt, bal, msg] of cases) {
      const { db, manager } = fakeDb(
        { id: 1, approval_status: S.APPROVED, amount: 2000, actual_pay: 2000, paid_total: 500 },
        [{ id: 2, amount: bal, balance: bal }],
      );
      const svc = await build(manager);
      await expect(svc.offsetWithPrepay(1, amt, 7)).rejects.toThrow(msg);
      expect(+db.pr.actual_pay).toBe(2000);
      expect(+db.pr.prepay_offset).toBe(0);
      expect(db.prepays[0].used_amount).toBe(0);
    }
  });

  it('只给已批准的单：待审批 / 已付清 / 草稿都拒', async () => {
    for (const [st, msg] of [[S.PENDING, /批准时填冲抵/], [S.PAID, /已付清/], [S.DRAFT, /只有已批准/]] as const) {
      const { db, manager } = fakeDb({ id: 1, approval_status: st, amount: 100, actual_pay: 100 }, [{ id: 2, amount: 100, balance: 100 }]);
      const svc = await build(manager);
      await expect(svc.offsetWithPrepay(1, 50, 7)).rejects.toThrow(msg);
      expect(db.prepays[0].balance).toBe(100);
    }
  });

  it('对账单状态已漂移（不是已确认）：抵完要转已付时整笔报错（事务回滚）', async () => {
    const { manager } = fakeDb(
      { id: 1, approval_status: S.APPROVED, amount: 100, actual_pay: 100, reconcile_id: 9 },
      [{ id: 2, amount: 100, balance: 100 }], { recs: [{ id: 9, status: ReconciliationStatus.PAID }] },
    );
    const svc = await build(manager);
    await expect(svc.offsetWithPrepay(1, 100, 7, {sources:[{prepayment_id:2,amount:100}]})).rejects.toThrow(/非已确认状态/);
  });
});
