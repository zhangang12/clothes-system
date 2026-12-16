// Reconciliation E2E tests
// Covers: create (DRAFT), list, detail with shipments, confirm (DRAFT→REVIEWED→CONFIRMED),
//         double-confirm guard (400), delete DRAFT (200), delete CONFIRMED (400).

import * as request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { initApp, getApp, adminAuth, financeAuth, authHeader } from './e2e-helpers';
import { FactoryType, ReconcileType } from '@i9/types';

const BASE = '/api/v1';

describe('Reconciliations (e2e)', () => {
  // Shared factory created once for all reconciliation tests.
  const tag = 'RC' + Date.now().toString(36).toUpperCase();
  let factoryId: number, contractId: number, supervisorId: number;
  let supervisorAuth: ReturnType<typeof authHeader>, db: DataSource;
  const shipments: { shipment_id: number; item_name: string; qty: number; snapshot_unit_price: number }[] = [];

  async function submit(id: number, token = adminAuth()) {
    const res = await request(getApp().getHttpServer())
      .patch(`${BASE}/reconciliations/${id}/submit`).set(token).expect(200);
    expect(res.body.data.status).toBe('REVIEWED');
    expect(res.body.data.reviewed_at).toBeTruthy();
    return res.body.data;
  }
  // IDs tracked for cleanup.
  const createdReconcileIds: number[] = [];

  beforeAll(async () => {
    await initApp();
    db = getApp().get(DataSource);
    const username = tag + 'Supervisor';
    supervisorId = Number((await db.query(
      "INSERT INTO sys_user (username,password,real_name,role,status) VALUES (?, 'unusable', ?, 'SUPERVISOR', 1)",
      [username, tag])).insertId);
    supervisorAuth = authHeader(getApp().get(JwtService).sign({
      sub: supervisorId, username, role: 'SUPERVISOR', type: 'admin',
    }));

    const res = await request(getApp().getHttpServer())
      .post(`${BASE}/factories`)
      .set(adminAuth())
      .send({
        name: `ReconcileFactory-${Date.now()}`,
        type: FactoryType.FABRIC,
        contacts: [{ name: '对账测试联系人' }],
      });

    expect(res.status).toBe(201);
    factoryId = Number(res.body.data.id);
    // 使用本次测试的真实发货批次，避免固定编号误占其他合同的发货记录。
    contractId = Number((await db.query(
      `INSERT INTO contract (company_id,contract_no,type,factory_id,total_amount,created_by,portal_status,shipped_qty)
         VALUES (1,?,'MATERIAL',?,2260,?,'SHIPPING',136)`, [tag, factoryId, supervisorId])).insertId);
    for (const [item_name, qty, price] of [
      ['T-Shirt Blue', 100, 10], ['T-Shirt Red', 10, 10], ['Jacket', 20, 50], ['Pants', 5, 30],
      ['Return test', 1, 10],
    ] as const) {
      const material = await db.query(
        'INSERT INTO contract_material (contract_id,item_name,qty,unit_price,amount) VALUES (?,?,?,?,?)',
        [contractId, item_name, qty, price, qty * price]);
      const batch = await db.query(
        "INSERT INTO contract_shipment (contract_id,qty,snapshot_unit_price,amount,approval_status) VALUES (?,?,?,?,'APPROVED')",
        [contractId, qty, price, qty * price]);
      await db.query(
        'INSERT INTO contract_shipment_item (shipment_id,material_id,item_name,qty,unit_price,amount) VALUES (?,?,?,?,?,?)',
        [batch.insertId, material.insertId, item_name, qty, price, qty * price]);
      shipments.push({ shipment_id: Number(batch.insertId), item_name, qty, snapshot_unit_price: price });
    }
  });

  afterAll(async () => {
    // Best-effort cleanup: only DRAFT reconciliations can be deleted.
    for (const id of createdReconcileIds) {
      await request(getApp().getHttpServer())
        .delete(`${BASE}/reconciliations/${id}`)
        .set(adminAuth());
    }
    // 主管确认后的单据无法在界面删除。仅清理本次新建工厂生成的测试数据。
    if (factoryId) {
      await db.query('DELETE rs FROM reconciliation_shipment rs JOIN reconciliation r ON r.id=rs.reconcile_id WHERE r.factory_id=?', [factoryId]);
      await db.query('DELETE e FROM reconciliation_expense_item e JOIN reconciliation r ON r.id=e.reconcile_id WHERE r.factory_id=?', [factoryId]);
      await db.query('DELETE FROM reconciliation WHERE factory_id=?', [factoryId]);
      if (contractId) {
        await db.query('DELETE FROM contract_portal_log WHERE contract_id=?', [contractId]);
        await db.query('DELETE i FROM contract_shipment_item i JOIN contract_shipment s ON s.id=i.shipment_id WHERE s.contract_id=?', [contractId]);
        await db.query('DELETE FROM contract_shipment WHERE contract_id=?', [contractId]);
        await db.query('DELETE FROM contract_material WHERE contract_id=?', [contractId]);
        await db.query('DELETE FROM contract WHERE id=?', [contractId]);
      }
      await db.query('DELETE FROM factory_contact WHERE factory_id=?', [factoryId]);
      await db.query('DELETE FROM factory WHERE id=?', [factoryId]);
    }
    if (supervisorId) await db.query('DELETE FROM sys_user WHERE id=?', [supervisorId]);
  });

  // ── POST /reconciliations ──────────────────────────────────────────────────

  describe('POST /reconciliations', () => {
    it('returns 401 without a token', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId });

      expect(res.status).toBe(401);
    });

    it('creates a DRAFT reconciliation (admin) and returns 201', async () => {
      const payload = {
        type: ReconcileType.CONTRACT,
        contract_id: contractId,
        factory_id: factoryId,
        tax_rate: 13,
        invoice_no: tag + '-001',
        invoice_amount: 1100,
        description: 'e2e test reconcile',
        shipments: shipments.slice(0, 2),
      };

      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send(payload);

      expect(res.status).toBe(201);
      expect(res.body.code).toBe(0);
      expect(res.body.data.status).toBe('DRAFT');
      expect(Number(res.body.data.factory_id)).toBe(factoryId);
      expect(Number(res.body.data.contract_id)).toBe(contractId);
      expect(Number(res.body.data.company_id)).toBe(1);
      // total_amount = 10 * 100 + 10 * 10 = 1100
      expect(Number(res.body.data.total_amount)).toBe(1100);
      // tax_amount = 1100 * 13 / 100 = 143
      expect(Number(res.body.data.tax_amount)).toBeCloseTo(143, 2);
      // invoice_diff = invoice_amount - total_amount = 1100 - 1100 = 0
      expect(Number(res.body.data.invoice_diff)).toBeCloseTo(0, 4);
      expect(res.body.data.reconcile_no).toBeTruthy();

      createdReconcileIds.push(res.body.data.id);
    });

    it('creates a reconciliation with FINANCE role (201)', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(financeAuth())
        .send({
          type: ReconcileType.CONTRACT,
          contract_id: contractId,
          factory_id: factoryId,
          shipments: [],
        });

      expect(res.status).toBe(201);
      expect(res.body.data.status).toBe('DRAFT');
      createdReconcileIds.push(res.body.data.id);
    });

    it('sums two expense lines for a no-contract draft, including tax and invoice difference', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`).set(adminAuth())
        .send({
          type: ReconcileType.NO_CONTRACT,
          factory_id: factoryId,
          invoice_no: tag + '-002', invoice_amount: 1100, tax_rate: 13,
          expenses: [
            { expense_name: '运费', qty: 100, unit_price: 10, amount: 1000 },
            { expense_name: '快递费', qty: 10, unit_price: 10, amount: 100 },
          ],
        }).expect(201);
      const result = res.body.data;
      createdReconcileIds.push(result.id);
      expect(result.status).toBe('DRAFT');
      expect(result.type).toBe(ReconcileType.NO_CONTRACT);
      expect(Number(result.total_amount)).toBe(1100);
      expect(Number(result.tax_amount)).toBeCloseTo(143, 2);
      expect(result.invoice_diff).not.toBeNull();
      expect(Number(result.invoice_diff)).toBeCloseTo(0, 4);
    });

    it('creates a reconciliation with no shipments (total_amount = 0)', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send({
          type: ReconcileType.NO_CONTRACT,
          factory_id: factoryId,
        });

      expect(res.status).toBe(201);
      expect(Number(res.body.data.total_amount)).toBe(0);
      createdReconcileIds.push(res.body.data.id);
    });

    it('returns 400 when required fields are missing', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send({ factory_id: factoryId }); // missing `type`

      expect(res.status).toBe(400);
    });
  });

  // ── GET /reconciliations ───────────────────────────────────────────────────

  describe('GET /reconciliations', () => {
    it('returns 200 + paginated list', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/reconciliations`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(typeof res.body.total).toBe('number');
    });

    it('filters by factory_id', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/reconciliations?factory_id=${factoryId}`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      // Every returned item must belong to the test factory.
      expect(res.body.data.length).toBeGreaterThan(0);
      (res.body.data as any[]).forEach((item) => {
        expect(Number(item.factory_id)).toBe(factoryId);
      });
    });

    it('filters by status=DRAFT', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/reconciliations?status=DRAFT`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      (res.body.data as any[]).forEach((item) => {
        expect(item.status).toBe('DRAFT');
      });
    });
  });

  // ── GET /reconciliations/:id ───────────────────────────────────────────────

  describe('GET /reconciliations/:id', () => {
    let reconId: number;

    beforeAll(async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send({
          type: ReconcileType.CONTRACT,
          contract_id: contractId,
          factory_id: factoryId,
          shipments: [shipments[2]],
        });
      expect(res.status).toBe(201);
      reconId = res.body.data.id;
      createdReconcileIds.push(reconId);
    });

    it('returns 200 + detail including shipments array', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/reconciliations/${reconId}`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(Number(res.body.data.id)).toBe(Number(reconId));
      expect(Array.isArray(res.body.data.shipments)).toBe(true);
      expect(res.body.data.shipments).toHaveLength(1);
      expect(res.body.data.shipments[0].item_name).toBe('Jacket');
    });

    it('returns 404 for a non-existent id', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/reconciliations/999999999`)
        .set(adminAuth());

      expect(res.status).toBe(404);
    });
  });

  // ── PATCH /reconciliations/:id/confirm ────────────────────────────────────

  describe('PATCH /reconciliations/:id/confirm', () => {
    let reconId: number;

    beforeAll(async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send({
          type: ReconcileType.CONTRACT,
          contract_id: contractId,
          factory_id: factoryId,
          shipments: [shipments[3]],
        });
      expect(res.status).toBe(201);
      reconId = res.body.data.id;
      // Do NOT add to createdReconcileIds – we want to keep it CONFIRMED for further checks.
    });

    it('requires submission and a separate supervisor for DRAFT → REVIEWED → CONFIRMED', async () => {
      await request(getApp().getHttpServer())
        .patch(`${BASE}/reconciliations/${reconId}/confirm`).set(supervisorAuth).expect(400);
      const reviewed = await submit(reconId);
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/reconciliations/${reconId}/confirm`)
        .set(supervisorAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('CONFIRMED');
      expect(res.body.data.confirmed_at).toBeTruthy();
      expect(Number(res.body.data.confirmed_by)).toBe(supervisorId);
      expect(Number(reviewed.reviewed_by)).not.toBe(supervisorId);
    });

    it('returns 400 when trying to confirm an already-CONFIRMED reconciliation', async () => {
      const res = await request(getApp().getHttpServer())
        .patch(`${BASE}/reconciliations/${reconId}/confirm`)
        .set(supervisorAuth);

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(1001);
    });

    it('returns 403 when a non-permitted role tries to confirm', async () => {
      // Create a fresh DRAFT first.
      const createRes = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId });
      expect(createRes.status).toBe(201);
      const id = createRes.body.data.id;
      createdReconcileIds.push(id);

      await submit(id, financeAuth());
      const finRes = await request(getApp().getHttpServer())
        .patch(`${BASE}/reconciliations/${id}/confirm`)
        .set(financeAuth());
      expect(finRes.status).toBe(403);
      await request(getApp().getHttpServer())
        .patch(`${BASE}/reconciliations/${id}/confirm`).set(adminAuth()).expect(403);
    });

    it('rejects approval by the same supervisor who submitted', async () => {
      const created = await request(getApp().getHttpServer()).post(`${BASE}/reconciliations`)
        .set(adminAuth()).send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId }).expect(201);
      const id = created.body.data.id;
      await submit(id, supervisorAuth);
      const result = await request(getApp().getHttpServer())
        .patch(`${BASE}/reconciliations/${id}/confirm`).set(supervisorAuth).expect(403);
      expect(result.body.msg).toContain('复核人和审批人不能是同一个人');
    });
  });

  it('财务可将本司未付的已确认合同对账单退回原合同，释放发货批次并留痕', async () => {
    const server = getApp().getHttpServer();
    const shipment = shipments[4];
    const created = await request(server).post(`${BASE}/reconciliations`).set(adminAuth()).send({
      type: ReconcileType.CONTRACT, contract_id: contractId, factory_id: factoryId, shipments: [shipment],
    }).expect(201);
    const id = created.body.data.id;
    const path = `${BASE}/reconciliations/${id}`;
    await submit(id);
    await request(server).patch(path + '/confirm').set(supervisorAuth).expect(200);
    await request(server).delete(path).set(financeAuth()).expect(400);
    const rollback = (reason: string) => request(server).patch(path + '/return-contract')
      .set(financeAuth()).send({ reason, cancel_requests: false });
    await rollback('  ').expect(400);
    const result = await rollback('实发数量填错').expect(200);
    expect(result.body.data.contract_no).toBe(tag);
    await request(server).get(path).set(financeAuth()).expect(404);
    const [released] = await db.query(
      'SELECT reconcile_id, approval_status FROM contract_shipment WHERE id=?', [shipment.shipment_id]);
    expect(released).toMatchObject({ reconcile_id: null, approval_status: 'PENDING' });
    const [log] = await db.query(
      `SELECT l.remark, u.role FROM contract_portal_log l JOIN sys_user u ON l.operator = u.id
       WHERE l.contract_id=? AND l.action='RETURN_RECONCILIATION'`, [contractId]);
    expect(log).toMatchObject({ role: 'FINANCE', remark: expect.stringContaining('实发数量填错') });
  });

  // ── DELETE /reconciliations/:id ────────────────────────────────────────────

  describe('DELETE /reconciliations/:id', () => {
    it('soft-deletes a DRAFT reconciliation and returns 200', async () => {
      const createRes = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId });
      expect(createRes.status).toBe(201);
      const id = createRes.body.data.id;

      const delRes = await request(getApp().getHttpServer())
        .delete(`${BASE}/reconciliations/${id}`)
        .set(adminAuth());
      expect(delRes.status).toBe(200);

      // Should now be invisible.
      const getRes = await request(getApp().getHttpServer())
        .get(`${BASE}/reconciliations/${id}`)
        .set(adminAuth());
      expect(getRes.status).toBe(404);
    });

    it('returns 400 when trying to delete a CONFIRMED reconciliation', async () => {
      // Create + confirm.
      const createRes = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId });
      expect(createRes.status).toBe(201);
      const id = createRes.body.data.id;

      await submit(id);
      const confirmed = await request(getApp().getHttpServer())
        .patch(`${BASE}/reconciliations/${id}/confirm`)
        .set(supervisorAuth).expect(200);
      expect(confirmed.body.data.status).toBe('CONFIRMED');

      const delRes = await request(getApp().getHttpServer())
        .delete(`${BASE}/reconciliations/${id}`)
        .set(adminAuth());

      expect(delRes.status).toBe(400);
    });

    it('财务可删除管理员创建的本司对账草稿', async () => {
      const createRes = await request(getApp().getHttpServer())
        .post(`${BASE}/reconciliations`)
        .set(adminAuth())
        .send({ type: ReconcileType.NO_CONTRACT, factory_id: factoryId });
      expect(createRes.status).toBe(201);
      const id = createRes.body.data.id;
      await request(getApp().getHttpServer())
        .delete(`${BASE}/reconciliations/${id}`).set(financeAuth()).expect(200);
      await request(getApp().getHttpServer())
        .get(`${BASE}/reconciliations/${id}`).set(financeAuth()).expect(404);
    });

    it('returns 404 for a non-existent reconciliation id', async () => {
      const res = await request(getApp().getHttpServer())
        .delete(`${BASE}/reconciliations/999999999`)
        .set(adminAuth());

      expect(res.status).toBe(404);
    });
  });
});
