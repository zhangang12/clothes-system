// Payment E2E tests
// Covers: prepayments (create, list, balance), payment requests (full workflow:
// DRAFT → APPROVED → PAID), and error guard when offset exceeds balance.

import * as request from 'supertest';
import { randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import { initApp, getApp, adminAuth, financeAuth, authHeader } from './e2e-helpers';
import { FactoryType, ReconcileType, PaymentApprovalStatus, UserRole } from '@i9/types';

const BASE = '/api/v1';
const contacts = [{ name: '回归联系人', phone: '13800138000' }];

describe('Payments (e2e)', () => {
  let factoryId: number;
  let prepaymentId: number;
  const testUsers: number[] = [];

  async function createRoleSession(role: UserRole, menuKeys?: string[]) {
    const username = 'e2e_pay_' + randomBytes(8).toString('hex');
    const password = 'Test7_' + randomBytes(12).toString('hex');
    const server = getApp().getHttpServer();
    const created = await request(server).post(`${BASE}/auth/admin/users`).set(adminAuth())
      .send({ username, real_name: '付款权限测试', role, password, menuKeys }).expect(201);
    testUsers.push(Number(created.body.data.id));
    const login = await request(server).post(`${BASE}/auth/login`).send({ username, password }).expect(201);
    expect(login.body.data.role).toBe(role);
    return authHeader(login.body.data.access_token);
  }

  // 目前新单提交后直接进入已批准。只对本用例新建的草稿模拟升级前遗留的待审批单，
  // 实际审批、驳回和角色判定仍走 API。
  async function legacyPending(amount: number) {
    const created = await request(getApp().getHttpServer()).post(`${BASE}/payments/requests`)
      .set(adminAuth()).send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId, amount }).expect(201);
    const { id, pr_no, approval_status } = created.body.data;
    expect(approval_status).toBe(PaymentApprovalStatus.DRAFT);
    const result = await getApp().get(DataSource).query(
      "UPDATE payment_request SET approval_status='PENDING',submitted_by=created_by,submitted_at=NOW() " +
      "WHERE id=? AND factory_id=? AND pr_no=? AND approval_status='DRAFT' AND deleted=0",
      [id, factoryId, pr_no],
    );
    expect(result.affectedRows).toBe(1);
    return Number(id);
  }

  const tag = `pay-${Date.now()}`;

  // Track created payment-request IDs for cleanup (only DRAFT can be deleted).
  const createdPrIds: number[] = [];

  beforeAll(async () => {
    await initApp();

    // Create a dedicated factory for all payment tests.
    const res = await request(getApp().getHttpServer())
      .post(`${BASE}/factories`)
      .set(adminAuth())
      .send({ contacts, name: `PayFactory-${tag}`, type: FactoryType.FABRIC });

    expect(res.status).toBe(201);
    factoryId = Number(res.body.data.id);
  });

  afterAll(async () => {
    for (const id of testUsers) {
      await request(getApp().getHttpServer()).patch(`${BASE}/auth/admin/users/${id}`)
        .set(adminAuth()).send({ status: 0 }).expect(200);
    }
    for (const id of createdPrIds) {
      await request(getApp().getHttpServer())
        .delete(`${BASE}/payments/requests/${id}`)
        .set(adminAuth());
    }
    if (factoryId) {
      await request(getApp().getHttpServer())
        .delete(`${BASE}/factories/${factoryId}`)
        .set(adminAuth());
    }
  });

  // ── POST /payments/prepayments ─────────────────────────────────────────────

  describe('POST /payments/prepayments', () => {
    it('returns 401 without a token', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/prepayments`)
        .send({ factory_id: factoryId, amount: 500, pay_date: '2026-01-01' });

      expect(res.status).toBe(401);
    });

    it('creates a prepayment and returns 201 (admin)', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/prepayments`)
        .set(adminAuth())
        .send({
          factory_id: factoryId,
          amount: 1000,
          pay_date: '2026-01-15',
          remark: 'e2e prepay',
        });

      expect(res.status).toBe(201);
      expect(res.body.code).toBe(0);
      prepaymentId = Number(res.body.data.id);
      expect(Number(res.body.data.amount)).toBe(1000);
      expect(Number(res.body.data.balance)).toBe(1000);
      expect(Number(res.body.data.used_amount)).toBe(0);
    });

    it('creates a prepayment with FINANCE role (201)', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/prepayments`)
        .set(financeAuth())
        .send({ factory_id: factoryId, amount: 500, pay_date: '2026-02-01' });

      expect(res.status).toBe(201);
    });

    it('returns 400 when amount is 0 or negative', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/prepayments`)
        .set(adminAuth())
        .send({ factory_id: factoryId, amount: 0, pay_date: '2026-01-01' });

      // amount has @Min(0.0001) validation
      expect(res.status).toBe(400);
    });

    it('returns 400 when pay_date is not ISO date string', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/prepayments`)
        .set(adminAuth())
        .send({ factory_id: factoryId, amount: 100, pay_date: 'not-a-date' });

      expect(res.status).toBe(400);
    });
  });

  // ── GET /payments/prepayments/balance ─────────────────────────────────────

  describe('GET /payments/prepayments/balance', () => {
    it('returns 200 + numeric balance for known factory', async () => {
      // We already created prepayments above (1000 + 500 = 1500 total balance).
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/payments/prepayments/balance?factory_id=${factoryId}`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      // Balance = sum of all balances for the factory.
      expect(typeof res.body.data).toBe('number');
      expect(res.body.data).toBe(1500);
    });

    it('returns 200 with balance 0 for a factory with no prepayments', async () => {
      // Create a new factory that has no prepayments.
      const fRes = await request(getApp().getHttpServer())
        .post(`${BASE}/factories`)
        .set(adminAuth())
        .send({ contacts, name: `NoPrepayFactory-${tag}`, type: FactoryType.OUTSOURCE });
      expect(fRes.status).toBe(201);
      const emptyFactoryId = fRes.body.data.id;

      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/payments/prepayments/balance?factory_id=${emptyFactoryId}`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.data).toBe(0);

      // Clean up.
      await request(getApp().getHttpServer())
        .delete(`${BASE}/factories/${emptyFactoryId}`)
        .set(adminAuth());
    });
  });

  // ── GET /payments/prepayments ─────────────────────────────────────────────

  describe('GET /payments/prepayments', () => {
    it('returns 200 + paginated list', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/payments/prepayments`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(typeof res.body.total).toBe('number');
    });

    it('filters by factory_id', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/payments/prepayments?factory_id=${factoryId}`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      (res.body.data as any[]).forEach((item) => {
        expect(Number(item.factory_id)).toBe(factoryId);
      });
    });
  });

  // ── POST /payments/requests ───────────────────────────────────────────────

  describe('POST /payments/requests', () => {
    it('creates a DRAFT payment request and returns 201', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/requests`)
        .set(adminAuth())
        .send({
          type: ReconcileType.NO_CONTRACT,
          factory_id: factoryId,
          amount: 200,
          description: 'e2e payment request',
        });

      expect(res.status).toBe(201);
      expect(res.body.data.approval_status).toBe(PaymentApprovalStatus.DRAFT);
      expect(Number(res.body.data.amount)).toBe(200);
      expect(Number(res.body.data.prepay_offset)).toBe(0);
      expect(Number(res.body.data.actual_pay)).toBe(200);
      expect(res.body.data.pr_no).toBeTruthy();

      createdPrIds.push(res.body.data.id);
    });

    it('creates a request with prepay_offset and validates the net actual_pay', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/requests`)
        .set(adminAuth())
        .send({
          type: ReconcileType.NO_CONTRACT,
          factory_id: factoryId,
          amount: 300,
          prepay_offset: 100, // within the ≥1500 balance
        });

      expect(res.status).toBe(201);
      expect(Number(res.body.data.amount)).toBe(300);
      expect(Number(res.body.data.prepay_offset)).toBe(100);
      expect(Number(res.body.data.actual_pay)).toBe(200);

      createdPrIds.push(res.body.data.id);
    });

    it('returns 400 when prepay_offset exceeds the payment amount', async () => {
      const res = await request(getApp().getHttpServer()).post(`${BASE}/payments/requests`).set(adminAuth())
        .send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId, amount: 100, prepay_offset: 101 })
        .expect(400);
      expect(res.body.msg).toContain('不能超过付款申请金额');
    });

    it('returns 400 when prepay_offset exceeds available balance', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/requests`)
        .set(adminAuth())
        .send({
          type: ReconcileType.NO_CONTRACT,
          factory_id: factoryId,
          amount: 5000,
          prepay_offset: 1501, // within requested amount, over the available balance
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(1001);
      expect(res.body.msg).toContain('超过可用余额');
    });

    it('returns 403 when a non-permitted role creates the request', async () => {
      const denied = await createRoleSession(UserRole.PATTERNMAKER);
      const res = await request(getApp().getHttpServer()).post(`${BASE}/payments/requests`)
        .set(denied).send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId, amount: 50 });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(4003);
    });

    it('allows FINANCE to create a request', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/requests`)
        .set(financeAuth())
        .send({
          type: ReconcileType.NO_CONTRACT,
          factory_id: factoryId,
          amount: 50,
        });

      expect(res.status).toBe(201);
      createdPrIds.push(res.body.data.id);
    });
  });

  // ── Full workflow: DRAFT → APPROVED → PAID ──────────────────────

  describe('Payment request workflow', () => {
    let prId: number;

    beforeAll(async () => {
      // Create the payment request that we'll walk through the full workflow.
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/requests`)
        .set(adminAuth())
        .send({
          type: ReconcileType.NO_CONTRACT,
          factory_id: factoryId,
          amount: 150,
          description: 'workflow test',
        });
      expect(res.status).toBe(201);
      prId = res.body.data.id;
      // Do NOT push to createdPrIds – this will be walked through to PAID and cleaned up naturally.
    });

    it('PATCH /payments/requests/:id/submit – DRAFT → APPROVED without a second approval (200)', async () => {
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/payments/requests/${prId}/submit`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.data.approval_status).toBe(PaymentApprovalStatus.APPROVED);
      expect(res.body.data.approved_at).toBeTruthy();
      expect(Number(res.body.data.prepay_offset)).toBe(0);
      expect(Number(res.body.data.actual_pay)).toBe(150);
      expect(res.body.data.submitted_at).toBeTruthy();
    });

    it('PATCH /payments/requests/:id/submit – returns 400 if already submitted', async () => {
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/payments/requests/${prId}/submit`)
        .set(adminAuth());

      expect(res.status).toBe(400);
    });

    it('does not approve a newly submitted request twice', async () => {
      await request(getApp().getHttpServer()).patch(`${BASE}/payments/requests/${prId}/approve`)
        .set(adminAuth()).expect(400);
    });

    it('admin approves legacy PENDING requests', async () => {
      const legacyId = await legacyPending(60);
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/payments/requests/${legacyId}/approve`).set(adminAuth()).expect(200);
      expect(res.body.data.approval_status).toBe(PaymentApprovalStatus.APPROVED);
      expect(res.body.data.approved_at).toBeTruthy();
    });

    it('BUSINESS cannot approve a legacy request, FINANCE can approve the unchanged request', async () => {
      const legacyId = await legacyPending(30);
      const business = await createRoleSession(UserRole.BUSINESS);
      const url = `${BASE}/payments/requests/${legacyId}/approve`;
      const denied = await request(getApp().getHttpServer()).patch(url).set(business).expect(403);
      expect(denied.body.code).toBe(4003);
      const allowed = await request(getApp().getHttpServer()).patch(url).set(financeAuth()).expect(200);
      expect(allowed.body.data.approval_status).toBe(PaymentApprovalStatus.APPROVED);
    });

    it('PATCH /payments/requests/:id/paid – APPROVED → PAID (200)', async () => {
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/payments/requests/${prId}/paid`)
        .set(adminAuth())
        .send({ slip_url: 'https://example.com/slip/001.pdf' });

      expect(res.status).toBe(200);
      expect(res.body.data.approval_status).toBe(PaymentApprovalStatus.PAID);
      expect(res.body.data.slip_url).toBe('https://example.com/slip/001.pdf');
      expect(res.body.data.slip_uploaded_at).toBeTruthy();
    });

    it('PATCH /payments/requests/:id/paid – returns 400 when not APPROVED', async () => {
      // prId is now PAID; calling paid again should fail.
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/payments/requests/${prId}/paid`)
        .set(adminAuth())
        .send({ slip_url: 'https://example.com/slip/002.pdf' });

      expect(res.status).toBe(400);
    });
  });

  describe('PATCH /payments/requests/:id/void', () => {
    it('only permits an authorized finance user to void an unpaid duplicate once, with a reason', async () => {
      const server = getApp().getHttpServer();
      const business = await createRoleSession(UserRole.BUSINESS);
      const restricted = await createRoleSession(UserRole.FINANCE, ['dashboard']);
      const created = await request(server).post(`${BASE}/payments/requests`).set(business)
        .send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId, amount: 66 }).expect(201);
      const path = `${BASE}/payments/requests/${created.body.data.id}`;
      await request(server).patch(`${path}/submit`).set(business).expect(200);
      const reason = '重复申请';
      await request(server).patch(`${path}/void`).set(business).send({ reason }).expect(403);
      await request(server).patch(`${path}/void`).set(restricted).send({ reason }).expect(403);
      for (const invalid of [{ reason: '   ' }, { reason: '重'.repeat(301) }, { reason, voided_by: 1 }]) {
        await request(server).patch(`${path}/void`).set(financeAuth()).send(invalid).expect(400);
      }
      const result = await request(server).patch(`${path}/void`).set(financeAuth()).send({ reason: ' 重复申请 ' }).expect(200);
      expect(result.body.data.approval_status).toBe(PaymentApprovalStatus.VOIDED);
      const [saved] = await getApp().get(DataSource).query(
        'SELECT p.void_reason,p.voided_at,u.username FROM payment_request p JOIN sys_user u ON p.voided_by=u.id WHERE p.id=?',
        [created.body.data.id],
      );
      expect(saved).toMatchObject({ void_reason: reason, username: 'e2e_finance' });
      expect(saved.voided_at).toBeTruthy();
      await request(server).patch(`${path}/void`).set(financeAuth()).send({ reason }).expect(400);
    });
  });

  // ── Prepayment offset deduction on approve ────────────────────────────────

  describe('Prepayment offset deduction', () => {
    it('deducts used_amount from prepayment balance after approval', async () => {
      // Get current balance before.
      const balBefore = await request(getApp().getHttpServer())
        .get(`${BASE}/payments/prepayments/balance?factory_id=${factoryId}`)
        .set(adminAuth());
      const previousBalance: number = balBefore.body.data;

      const offset = 50;

      // A prepay_offset on a draft requires an explicit source at submission.
      const createRes = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/requests`)
        .set(adminAuth())
        .send({
          type: ReconcileType.NO_CONTRACT,
          factory_id: factoryId,
          amount: 200,
          prepay_offset: offset,
        });
      expect(createRes.status).toBe(201);
      const prId = createRes.body.data.id;

      const url = `${BASE}/payments/requests/${prId}/submit`;
      // 草稿上的拟冲抵额不是授权。明确选定预付款后才可扣余额。
      const denied = await request(getApp().getHttpServer()).patch(url).set(adminAuth()).expect(400);
      expect(denied.body.msg).toContain('重新选择来源');
      const submitted = await request(getApp().getHttpServer()).patch(url).set(adminAuth())
        .send({ sources: [{ prepayment_id: prepaymentId, amount: offset }], expected_unpaid: 200 }).expect(200);
      expect(submitted.body.data.approval_status).toBe(PaymentApprovalStatus.APPROVED);
      expect(Number(submitted.body.data.prepay_offset)).toBe(offset);
      expect(Number(submitted.body.data.actual_pay)).toBe(150);
      await request(getApp().getHttpServer()).patch(`${BASE}/payments/requests/${prId}/void`)
        .set(financeAuth()).send({ reason: '存在冲抵，不能作废' }).expect(400);

      // Balance should have dropped by exactly `offset`.
      const balAfter = await request(getApp().getHttpServer())
        .get(`${BASE}/payments/prepayments/balance?factory_id=${factoryId}`)
        .set(adminAuth());

      expect(balAfter.body.data).toBeCloseTo(previousBalance - offset, 2);
    });
  });

  // ── Reject workflow ────────────────────────────────────────────────────────

  describe('PATCH /payments/requests/:id/reject', () => {
    let prId: number;

    beforeAll(async () => {
      prId = await legacyPending(75);
    });

    it('rejects a PENDING request and returns REJECTED status', async () => {
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/payments/requests/${prId}/reject`)
        .set(adminAuth())
        .send({ reason: 'Budget exceeded' });

      expect(res.status).toBe(200);
      expect(res.body.data.approval_status).toBe(PaymentApprovalStatus.REJECTED);
      expect(res.body.data.reject_reason).toBe('Budget exceeded');
    });

    it('returns 400 when trying to reject a non-PENDING request', async () => {
      // prId is already REJECTED.
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/payments/requests/${prId}/reject`)
        .set(adminAuth())
        .send({ reason: 'Again' });

      expect(res.status).toBe(400);
    });
  });

  // ── DELETE /payments/requests/:id ─────────────────────────────────────────

  describe('DELETE /payments/requests/:id', () => {
    it('soft-deletes a DRAFT payment request and returns 200', async () => {
      const createRes = await request(getApp().getHttpServer())
        .post(`${BASE}/payments/requests`)
        .set(adminAuth())
        .send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId, amount: 20 });
      expect(createRes.status).toBe(201);
      const id = createRes.body.data.id;

      const delRes = await request(getApp().getHttpServer())
        .delete(`${BASE}/payments/requests/${id}`)
        .set(adminAuth());

      expect(delRes.status).toBe(200);
    });

    it('returns 404 for a non-existent payment request', async () => {
      const res = await request(getApp().getHttpServer())
        .delete(`${BASE}/payments/requests/999999999`)
        .set(adminAuth());

      expect(res.status).toBe(404);
    });
  });

  // ── GET /payments/requests ─────────────────────────────────────────────────

  describe('GET /payments/requests', () => {
    it('returns 200 + paginated list', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/payments/requests`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('filters by approval_status', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/payments/requests?approval_status=DRAFT`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      (res.body.data as any[]).forEach((item) => {
        expect(item.approval_status).toBe('DRAFT');
      });
    });
  });
});
