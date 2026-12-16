// Authentication E2E tests: login, JWT guards and supplier account isolation.

import * as request from 'supertest';
import { randomBytes } from 'node:crypto';
import { FactoryType } from '@i9/types';
import { initApp, getApp, adminAuth, authHeader } from './e2e-helpers';

const BASE = '/api/v1';

describe('Auth (e2e)', () => {
  beforeAll(async () => {
    await initApp();
  });
  // ── POST /auth/login ───────────────────────────────────────────────────────

  describe('POST /auth/login', () => {
    it('returns 201 + access_token + role for valid admin credentials', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/auth/login`)
        .send({ username: 'e2e_admin', password: 'Admin@123' });

      expect(res.status).toBe(201);
      // ResponseInterceptor wraps the payload in { code, msg, data }
      expect(res.body.code).toBe(0);
      expect(res.body.data).toHaveProperty('access_token');
      expect(typeof res.body.data.access_token).toBe('string');
      expect(res.body.data.role).toBe('ADMIN');
      expect(res.body.data.real_name).toBe('E2E Admin');
    });

    it('returns 401 for a wrong password', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/auth/login`)
        .send({ username: 'e2e_admin', password: 'WrongPassword!' });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe(4001);
    });

    it('returns 401 for a non-existent username', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/auth/login`)
        .send({ username: 'no_such_user', password: 'Admin@123' });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe(4001);
    });

    it('returns 400 when request body is missing required fields', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/auth/login`)
        .send({ username: 'e2e_admin' }); // missing password

      expect(res.status).toBe(400);
    });
  });

  // ── JWT guard on a protected route ────────────────────────────────────────

  describe('JWT guard on protected routes', () => {
    it('returns 401 when Authorization header is absent', async () => {
      const res = await request(getApp().getHttpServer()).get(`${BASE}/factories`);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe(4001);
    });

    it('returns 401 when Authorization header contains a malformed token', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/factories`)
        .set('Authorization', 'Bearer this.is.not.a.valid.jwt');
      expect(res.status).toBe(401);
    });

    it('returns 401 when Authorization header contains a token with wrong secret', async () => {
      // Manually craft a JWT signed with the wrong secret.
      const fakeToken =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
        'eyJzdWIiOjEsInVzZXJuYW1lIjoiYWRtaW4iLCJyb2xlIjoiQURNSU4iLCJ0eXBlIjoiYWRtaW4ifQ.' +
        'INVALID_SIGNATURE';
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/factories`)
        .set('Authorization', `Bearer ${fakeToken}`);
      expect(res.status).toBe(401);
    });

    it('passes through with a valid token', async () => {
      const res = await request(getApp().getHttpServer())
        .get(`${BASE}/factories`)
        .set(adminAuth());
      expect(res.status).toBe(200);
    });
  });

  // ── Supplier portal login ─────────────────────────────────────────────────

  describe('POST /auth/portal/login', () => {
    it('trims the supplier account only, enforces portal isolation and revokes access on disable', async () => {
      const server = getApp().getHttpServer();
      const username = 'e2e_s_' + randomBytes(8).toString('hex');
      const password = ' Test7_' + randomBytes(12).toString('hex') + ' ';
      const factory = await request(server).post(`${BASE}/factories`).set(adminAuth())
        .send({ type: FactoryType.FABRIC, name: username, contacts: [{ name: '登录测试' }],
          portalAccount: username, portalPassword: password }).expect(201);
      const accounts = await request(server).get(`${BASE}/auth/admin/suppliers`).set(adminAuth()).expect(200);
      const account = accounts.body.data.find((s: { account: string }) => s.account === username);
      expect(Number(account.factory_id)).toBe(Number(factory.body.data.id));
      const login = (pwd: string) => request(server).post(`${BASE}/auth/portal/login`)
        .send({ username: '　' + username + ' ', password: pwd });
      await login(password.trim()).expect(401);
      const loggedIn = await login(password).expect(201);
      expect(Number(loggedIn.body.data.factory_id)).toBe(Number(factory.body.data.id));
      const session = authHeader(loggedIn.body.data.access_token);
      await request(server).get(`${BASE}/portal/contracts`).set(session).expect(200);
      await request(server).get(`${BASE}/factories`).set(session).expect(403);
      await request(server).patch(`${BASE}/auth/admin/suppliers/${account.id}`)
        .set(adminAuth()).send({ status: 0 }).expect(200);
      await request(server).get(`${BASE}/portal/contracts`).set(session).expect(401);
      await login(password).expect(401);
      await request(server).delete(`${BASE}/factories/${factory.body.data.id}`).set(adminAuth()).expect(200);
    });

    it('returns 401 for non-existent supplier account', async () => {
      const res = await request(getApp().getHttpServer())
        .post(`${BASE}/auth/portal/login`)
        .send({ username: 'no_supplier', password: 'validPassword123' });

      expect(res.status).toBe(401);
    });
  });
});
