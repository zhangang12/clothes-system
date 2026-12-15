/**
 * 付款申请明细行（2026-10 一期，#157 qiao「付款管理里边可以一张表格里边反复添加付款申请吗」）。
 * 她在老系统里是一张申请单挂一年的国际快递费：每月加一行、付一笔、挂一张发票。
 * 规则（方案页推荐项，老板 10-07「启动剩余的反馈的开发」）：
 *  - 非合同付款可按行填费用，单头金额 = 未驳回、未删除的行合计；
 *  - 首次提交/审批随单头整单走；批准后追加的行单独审批，已批准的部分照常付款；
 *  - 追加：建单人与财务/管理员；撤回：追加人本人或财务/管理员；
 *  - 行发票可一行一票、也可同一张票挂本单多行，但不能挂到别的申请上；
 *  - 已付清、无待审批行才能「结束本单」，结束后不能再追加。
 */
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PaymentService } from '../payment.service';
import { Prepayment } from '../prepayment.entity';
import { PaymentRequest } from '../payment-request.entity';
import { PaymentRecord } from '../payment-record.entity';
import { PaymentRequestLine, PrLineStatus } from '../payment-request-line.entity';
import { Reconciliation } from '../../reconciliation/reconciliation.entity';
import { NumberingService, REDIS_CLIENT } from '../../../common/services/numbering.service';
import { PaymentApprovalStatus, ReconcileType, UserRole } from '@i9/types';

const S = PaymentApprovalStatus;
const FIN = { id: 3, role: UserRole.FINANCE };
const BIZ = { id: 42, role: UserRole.BUSINESS };
const OTHER_BIZ = { id: 77, role: UserRole.BUSINESS };

/** 内存版「数据库」：单头一张、明细行若干。按 TypeORM 的 where/In 语义过滤，足够跑通服务里的读写 */
function fakeDb(prInit: any, linesInit: any[] = []) {
  const db: any = {
    pr: prInit ? { pending_line_count: 0, paid_total: 0, prepay_offset: 0, closed_at: null, deleted: 0, ...prInit } : null,
    lines: linesInit.map((l, i) => ({ id: i + 1, deleted: 0, added_after_approval: 0, line_no: i + 1, ...l })),
    dupLine: null as null | string,
    dupRec: null as null | string,
    nextId: 100,
  };
  const val = (v: any) => (v && typeof v === 'object' && '_type' in v ? v : null);
  const match = (row: any, where: any) => Object.entries(where).every(([k, v]) => {
    const op = val(v);
    if (op?._type === 'in') return (op._value as any[]).map(Number).includes(Number(row[k]));
    return String(row[k]) === String(v);
  });
  const manager: any = {
    findOne: jest.fn(async (E: any, o: any) => {
      if (E === PaymentRequest) return db.pr && match(db.pr, o.where) ? db.pr : null;
      if (E === PaymentRequestLine) return db.lines.find((l: any) => match(l, o.where)) ?? null;
      return null;
    }),
    find: jest.fn(async (E: any, o: any) => (E === PaymentRequestLine ? db.lines.filter((l: any) => match(l, o.where)) : [])),
    count: jest.fn(async (E: any, o: any) => (E === PaymentRequestLine ? db.lines.filter((l: any) => match(l, o.where)).length : 0)),
    create: jest.fn((_E: any, v: any) => ({ ...v })),
    save: jest.fn(async (E: any, v: any) => {
      if (E === PaymentRequestLine) {
        const arr = Array.isArray(v) ? v : [v];
        for (const x of arr) { if (!x.id) { x.id = db.nextId++; x.deleted ??= 0; x.added_after_approval ??= 0; db.lines.push(x); } }
        return v;
      }
      if (E === PaymentRequest) { if (!db.pr) { db.pr = { id: 1, ...v }; v.id = 1; } else Object.assign(db.pr, v); return v; }
      // save(entity) 单参形式（建单头）
      if (E && typeof E === 'object' && v === undefined) { db.pr = { id: 1, ...E }; E.id = 1; return E; }
      return v;
    }),
    update: jest.fn(async (E: any, where: any, patch: any) => {
      if (E !== PaymentRequestLine) return { affected: 0 };
      const hit = db.lines.filter((l: any) => match(l, where));
      hit.forEach((l: any) => Object.assign(l, patch));
      return { affected: hit.length };
    }),
    query: jest.fn(async (sql: string) => {
      if (sql.includes('MAX(line_no)')) return [{ mx: Math.max(0, ...db.lines.map((l: any) => +l.line_no)) }];
      if (sql.includes('FROM payment_request_line l JOIN payment_request p')) return db.dupLine ? [{ pr_no: db.dupLine }] : [];
      if (sql.includes('SELECT reconcile_no,company_id FROM reconciliation WHERE')) return db.dupRec ? [{ reconcile_no: db.dupRec }] : [];
      return [];
    }),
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

const active = (db: any) => db.lines.filter((l: any) => !l.deleted);
const NC = ReconcileType.NO_CONTRACT;

describe('#157 建单与改草稿：按行填费用', () => {
  it('非合同付款按行填：单头金额取各行合计（不信前端传的 amount），行号从 1 起、状态草稿', async () => {
    const { db, manager } = fakeDb(null);
    const svc = await build(manager);
    await svc.createPaymentRequest({
      type: NC, factory_id: 5, amount: 1,
      lines: [
        { expense_name: ' 国际快递费 ', period: '2026-01', amount: 27749.05 },
        { expense_name: '国际快递费', period: '2026-02', amount: 10610.94, invoice_no: '2632200000117' },
      ],
    } as any, BIZ.id);
    expect(+db.pr.amount).toBeCloseTo(38359.99, 4);
    expect(+db.pr.actual_pay).toBeCloseTo(38359.99, 4);
    expect(active(db).map((l: any) => [l.line_no, l.expense_name, l.period, l.line_status, l.created_by]))
      .toEqual([[1, '国际快递费', '2026-01', 'DRAFT', 42], [2, '国际快递费', '2026-02', 'DRAFT', 42]]);
    expect(active(db)[1].invoice_no).toBe('2632200000117');
  });

  it('只给单金额（合同付款 / 老页面）：由单头生成唯一一行', async () => {
    const { db, manager } = fakeDb(null);
    const svc = await build(manager);
    await svc.createPaymentRequest({ type: NC, factory_id: 5, amount: 1418, description: '进仓费1148+装卸270' } as any, BIZ.id);
    expect(active(db)).toHaveLength(1);
    expect(active(db)[0]).toMatchObject({ line_type: 'EXPENSE', amount: 1418, expense_name: '进仓费1148+装卸270', line_status: 'DRAFT' });
  });

  it('合同付款不能按行填；行名为空、金额 ≤0 都报出是第几行', async () => {
    const svc = await build(fakeDb(null).manager);
    await expect(svc.createPaymentRequest({ type: ReconcileType.CONTRACT, factory_id: 5, amount: 1, lines: [{ expense_name: 'x', amount: 1 }] } as any, 1))
      .rejects.toThrow('只用于非合同付款');
    await expect(svc.createPaymentRequest({ type: NC, factory_id: 5, amount: 1, lines: [{ expense_name: 'a', amount: 1 }, { expense_name: ' ', amount: 1 }] } as any, 1))
      .rejects.toThrow('第 2 行：请填写费用名称');
    await expect(svc.createPaymentRequest({ type: NC, factory_id: 5, amount: 1, lines: [{ expense_name: 'a', amount: 0 }] } as any, 1))
      .rejects.toThrow('第 1 行：金额须大于 0');
    await expect(svc.createPaymentRequest({ type: NC, factory_id: 5, amount: 1, lines: [] } as any, 1))
      .rejects.toThrow('至少要有一行费用');
  });

  it('行上的发票号已登记在别的申请上 → 拒绝（防重复付款）', async () => {
    const { db, manager } = fakeDb(null);
    db.dupLine = 'PR-NC-20260814-001';
    const svc = await build(manager);
    await expect(svc.createPaymentRequest({ type: NC, factory_id: 5, amount: 1, lines: [{ expense_name: 'a', amount: 1, invoice_no: 'X1' }] } as any, 1))
      .rejects.toThrow('已登记在付款申请 PR-NC-20260814-001');
  });

  it('改草稿传 lines：旧行作废、按新行重建，金额跟着变', async () => {
    const { db, manager } = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 300, actual_pay: 300, approval_status: S.DRAFT, created_by: 42 },
      [{ expense_name: '旧', amount: 300, line_status: 'DRAFT', pr_id: 1 }]);
    const svc = await build(manager);
    await svc.updatePaymentRequest(1, { lines: [{ expense_name: '新A', amount: 100 }, { expense_name: '新B', amount: 50.5 }] } as any, BIZ);
    expect(+db.pr.amount).toBeCloseTo(150.5, 4);
    expect(active(db).map((l: any) => l.expense_name)).toEqual(['新A', '新B']);
    expect(db.lines.find((l: any) => l.expense_name === '旧').deleted).toBe(1);
  });

  it('多行的草稿只改单金额（不带 lines）→ 拒绝，让人去明细里改；单行的照旧同步那一行', async () => {
    const multi = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 300, approval_status: S.DRAFT, created_by: 42 },
      [{ amount: 100, line_status: 'DRAFT', pr_id: 1 }, { amount: 200, line_status: 'DRAFT', pr_id: 1 }]);
    await expect((await build(multi.manager)).updatePaymentRequest(1, { amount: 500 } as any, BIZ)).rejects.toThrow('请在明细里改金额');
    const single = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 300, approval_status: S.DRAFT, created_by: 42 },
      [{ amount: 300, line_status: 'DRAFT', pr_id: 1 }]);
    await (await build(single.manager)).updatePaymentRequest(1, { amount: 500 } as any, BIZ);
    expect(+active(single.db)[0].amount).toBe(500);
  });
});

describe('#157 提交与免审批生效：行随单头整单走', () => {
  it('提交：草稿行直接转已生效（APPROVED），待审批行数为 0', async () => {
    const { db, manager } = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 300, actual_pay: 300, approval_status: S.DRAFT, created_by: 42 },
      [{ amount: 100, line_status: 'DRAFT', pr_id: 1 }, { amount: 200, line_status: 'DRAFT', pr_id: 1 }]);
    const svc = await build(manager);
    await svc.submitPaymentRequest(1, FIN);
    expect(db.pr.approval_status).toBe(S.APPROVED);
    expect(db.pr.pending_line_count).toBe(0);
    expect(active(db).every((l: any) => l.line_status === 'APPROVED' && l.approved_by === FIN.id)).toBe(true);
  });

  it('首次驳回：单头已驳回，行一并已驳回并记原因', async () => {
    const { db, manager } = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 300, approval_status: S.PENDING, pending_line_count: 1, created_by: 42 },
      [{ amount: 300, line_status: 'PENDING', pr_id: 1 }]);
    await (await build(manager)).rejectPaymentRequest(1, FIN.id, '金额不对');
    expect(db.pr.approval_status).toBe(S.REJECTED);
    expect(active(db)[0]).toMatchObject({ line_status: 'REJECTED', reject_reason: '金额不对' });
  });
});

describe('#157 批准后追加一行', () => {
  // qiao 截图里的单：1–6 月已批准已付，9-28 追加 7、8 月
  const paidPr = () => fakeDb(
    { id: 1, type: NC, factory_id: 5, amount: 131718.97, actual_pay: 131718.97, paid_total: 131718.97, approval_status: S.PAID, created_by: 42 },
    [{ amount: 131718.97, line_status: 'APPROVED', pr_id: 1, expense_name: '国际快递费 1–6 月' }],
  );

  it('追加：行直接生效（APPROVED）、行号接着排；单头金额与应付同步加上，原来已付清的回到待付款（APPROVED）', async () => {
    const { db, manager } = paidPr();
    const svc = await build(manager);
    await svc.appendLine(1, { expense_name: '国际快递费', period: '2026-07', amount: 17043.45 } as any, BIZ);
    await svc.appendLine(1, { expense_name: '国际快递费', period: '2026-08', amount: 25702.88 } as any, FIN);
    const added = active(db).filter((l: any) => l.added_after_approval);
    expect(added.map((l: any) => [l.line_no, l.line_status, l.created_by])).toEqual([[2, 'APPROVED', 42], [3, 'APPROVED', 3]]);
    expect(+db.pr.amount).toBeCloseTo(174465.30, 4);
    expect(+db.pr.actual_pay).toBeCloseTo(174465.30, 4);
    expect(db.pr.pending_line_count).toBe(0);
    expect(db.pr.approval_status).toBe(S.APPROVED);
    expect(manager.find).not.toHaveBeenCalledWith(Prepayment, expect.anything());
  });

  it('历史待审追加行仍兼容审批/驳回/撤回', async () => {
    const { db, manager } = fakeDb(
      { id: 1, type: NC, factory_id: 5, amount: 148762.42, actual_pay: 131718.97, paid_total: 131718.97, approval_status: S.PAID, pending_line_count: 1, created_by: 42 },
      [
        { amount: 131718.97, line_status: 'APPROVED', pr_id: 1, expense_name: '1-6月' },
        { amount: 17043.45, line_status: 'PENDING', added_after_approval: 1, pr_id: 1, expense_name: '7月', created_by: 42 },
      ],
    );
    const svc = await build(manager);
    const out: any = await svc.approvePaymentRequest(1, FIN.id);
    expect(out.approved_line_count).toBe(1);
    expect(+db.pr.actual_pay).toBeCloseTo(148762.42, 4);
    expect(db.pr.approval_status).toBe(S.APPROVED);
    expect(db.pr.pending_line_count).toBe(0);

    const db2 = fakeDb(
      { id: 1, type: NC, factory_id: 5, amount: 148762.42, actual_pay: 131718.97, paid_total: 131718.97, approval_status: S.PAID, pending_line_count: 1, created_by: 42 },
      [
        { amount: 131718.97, line_status: 'APPROVED', pr_id: 1, expense_name: '1-6月' },
        { amount: 17043.45, line_status: 'PENDING', added_after_approval: 1, pr_id: 1, expense_name: '7月', created_by: 42 },
      ],
    );
    const outRej: any = await (await build(db2.manager)).rejectPaymentRequest(1, FIN.id, '7 月发票未到');
    expect(outRej.rejected_line_count).toBe(1);
    expect(db2.db.pr.approval_status).toBe(S.PAID);
    expect(+db2.db.pr.amount).toBeCloseTo(131718.97, 4);
  });

  it('不能追加的情况：合同付款 / 还没批准 / 已结束 / 别人建的单（业务）', async () => {
    const line = { expense_name: 'x', amount: 1 } as any;
    const contract = fakeDb({ id: 1, type: ReconcileType.CONTRACT, factory_id: 5, amount: 1, approval_status: S.APPROVED, created_by: 42 });
    await expect((await build(contract.manager)).appendLine(1, line, FIN)).rejects.toThrow('只用于非合同付款');
    const pending = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 1, approval_status: S.PENDING, created_by: 42 });
    await expect((await build(pending.manager)).appendLine(1, line, FIN)).rejects.toThrow('批准后才能追加');
    const closed = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 1, approval_status: S.PAID, closed_at: new Date(), created_by: 42 });
    await expect((await build(closed.manager)).appendLine(1, line, FIN)).rejects.toThrow('已结束');
    const others = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 1, approval_status: S.APPROVED, created_by: 42 });
    await expect((await build(others.manager)).appendLine(1, line, OTHER_BIZ)).rejects.toThrow(ForbiddenException);
  });

  it('撤回：只能撤批准后追加、还没审批的行；金额与待审批数还原；别的业务撤不了', async () => {
    const { db, manager } = fakeDb(
      { id: 1, type: NC, factory_id: 5, amount: 132717.97, actual_pay: 131718.97, paid_total: 131718.97, approval_status: S.PAID, pending_line_count: 1, created_by: 42 },
      [
        { amount: 131718.97, line_status: 'APPROVED', pr_id: 1, expense_name: '1-6月' },
        { amount: 999, line_status: 'PENDING', added_after_approval: 1, pr_id: 1, expense_name: '加错了', created_by: 42 },
      ],
    );
    const svc = await build(manager);
    await expect(svc.withdrawLine(1, 2, OTHER_BIZ)).rejects.toThrow(ForbiddenException);
    await svc.withdrawLine(1, 2, BIZ);
    expect(+db.pr.amount).toBeCloseTo(131718.97, 4);
    expect(db.pr.pending_line_count).toBe(0);
    await expect(svc.withdrawLine(1, 1, FIN)).rejects.toThrow('只有批准后追加、还没审批的行可以撤回');
  });
});

describe('#157 行发票与结束本单', () => {
  it('给一行传发票：只改这一行；同一张票挂在别的申请上就拒', async () => {
    const { db, manager } = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 300, approval_status: S.APPROVED, created_by: 42 },
      [{ amount: 100, line_status: 'APPROVED', pr_id: 1 }, { amount: 200, line_status: 'APPROVED', pr_id: 1 }]);
    const svc = await build(manager);
    await svc.attachLineInvoice(1, 2, { invoice_no: ' 26322000065 ', invoice_url: '/u/a.pdf' });
    expect(active(db)[1]).toMatchObject({ invoice_no: '26322000065', invoice_url: '/u/a.pdf' });
    expect(active(db)[0].invoice_no).toBeUndefined();
    db.dupRec = 'DZ-20260901-003';
    await expect(svc.attachLineInvoice(1, 1, { invoice_no: 'Y' })).rejects.toThrow('已登记在对账单 DZ-20260901-003');
  });

  it('结束本单：已付清且无待审批行才行；结束后不能再结束', async () => {
    const notPaid = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 1, approval_status: S.APPROVED, created_by: 42 });
    await expect((await build(notPaid.manager)).closeRequest(1, FIN.id)).rejects.toThrow('付清后才能结束');
    const pending = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 1, approval_status: S.PAID, pending_line_count: 1, created_by: 42 });
    await expect((await build(pending.manager)).closeRequest(1, FIN.id)).rejects.toThrow('还有待审批的行');
    const ok = fakeDb({ id: 1, type: NC, factory_id: 5, amount: 1, approval_status: S.PAID, created_by: 42 });
    const svc = await build(ok.manager);
    await svc.closeRequest(1, FIN.id);
    expect(ok.db.pr.closed_at).toBeInstanceOf(Date);
    expect(ok.db.pr.closed_by).toBe(FIN.id);
    await expect(svc.closeRequest(1, FIN.id)).rejects.toThrow(BadRequestException);
  });
});
