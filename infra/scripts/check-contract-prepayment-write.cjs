// node infra/scripts/check-contract-prepayment-write.cjs
// 使用本机测试账号、真实 HTTP 控制器与 MySQL 事务，按本轮供应商 ID 清理测试单据。
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const apiDir = path.resolve(__dirname, '../../packages/api');
process.chdir(apiDir);
if (existsSync('.env.local')) process.loadEnvFile('.env.local');
process.env.NODE_ENV = 'test';
assert.ok(['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST), '仅在本机测试库执行');
const api = createRequire(path.join(apiDir, 'package.json'));
api('ts-node/register/transpile-only');
api('reflect-metadata');
const { NestFactory } = api('@nestjs/core');
const { ValidationPipe, BadRequestException } = api('@nestjs/common');
const { DataSource } = api('typeorm');
const request = api('supertest');
const { AppModule } = api('./src/app.module');
const { ResponseInterceptor } = api('./src/common/interceptors/response.interceptor');
const { REDIS_CLIENT } = api('./src/common/services/numbering.service');
const { PrepaymentContract } = api('./src/modules/payment/prepayment-contract.entity');

async function exercise(app, db, factoryId, otherFactory, tag) {
  const http = request(app.getHttpServer());
  const base = '/api/v1/payments/prepayments';
  async function login(username) {
    const res = await http.post('/api/v1/auth/login').send({ username, password: process.env.TEST_LOGIN_PASSWORD || 'Admin@123' }).expect(201);
    return 'Bearer ' + res.body.data.access_token;
  }
  const finance = await login('finance_user');
  const business = await login('business_user');
  const profiles = await db.query('SELECT id FROM company_profile WHERE deleted=0 ORDER BY is_default DESC,id LIMIT 2');
  assert.ok(profiles.length, '本机测试需要本司主体');
  const active = +profiles[0].id;
  async function contract(suffix, face, factory = factoryId, currency = 'CNY', company = active) {
    const result = await db.query(
      "INSERT INTO contract(contract_no,type,factory_id,total_amount,currency,created_by,company_id) VALUES(?,'MATERIAL',?,?,?,1,?)",
      [tag + suffix, factory, face, currency, company]);
    return result.insertId;
  }
  const create = (amount, fields) => http.post(base).set('Authorization', business).send({
    factory_id: factoryId, amount, pay_date: '2026-11-30', ...fields,
  });
  const split = (id, amount) => ({ contract_id: id, amount });
  async function balances(ids) {
    const res = await http.get(base + '/contract-balances').set('Authorization', business)
      .query({ factory_id: factoryId, contract_ids: ids.join(',') }).expect(200);
    return res.body.data;
  }
  async function listing() {
    return (await http.get(base).query({ factory_id: factoryId }).set('Authorization', finance).expect(200)).body.data;
  }
  const a = await contract('A', 100);
  const b = await contract('B', 150);
  const foreignFactory = await contract('F', 100, otherFactory);
  const usd = await contract('U', 150, factoryId, 'USD');
  await create(1, { contract_ids: [a, foreignFactory] }).expect(400);
  await create(1, { contract_ids: [a, usd] }).expect(400);
  await create(1, { contract_id: usd }).expect(400);
  await create(20, { contract_ids: [a, b], contract_allocations: [split(a, 10), split(b, 9)] }).expect(400);
  await create(20, { contract_ids: [a, b], contract_allocations: [split(a, 10), split(a, 10)] }).expect(400);
  await create(20, { contract_ids: [a, b], contract_allocations: [split(a, 10), split(foreignFactory, 10)] }).expect(400);
  await create(1, { contract_id: a, contract_allocations: [split(a, 1.00001)] }).expect(400);
  await create(101, { contract_ids: [a, b], contract_allocations: [split(a, 101), split(b, 0)] }).expect(400);

  // 同一工厂有两家公司：无归属旧合同不能预付，已归属的另一家公司也不能混付。
  const pending = await contract('P', 30, factoryId, 'CNY', null);
  await create(1, { contract_id: pending }).expect(400);
  if (profiles.length > 1) {
    const second = +profiles[1].id;
    const other = await contract('C', 60, factoryId, 'CNY', second);
    await create(1, { contract_ids: [a, other] }).expect(400);
    const own = await create(25, { contract_id: other }).set('X-Company-Profile-Id', String(second)).expect(201);
    assert.equal(+own.body.data.company_id, second);
    await http.get(base + '/' + own.body.data.id + '/slips').set('Authorization', finance).expect(404);
    const scopedBalance = async (company) => (await http.get(base + '/balance').query({ factory_id: factoryId })
      .set('Authorization', finance).set('X-Company-Profile-Id', String(company)).expect(200)).body.data;
    assert.equal(await scopedBalance(active), 0);
    assert.equal(await scopedBalance(second), 25);
    const requests = '/api/v1/payments/requests';
    const createRequest = (company, data) => http.post(requests).set('Authorization', business)
      .set('X-Company-Profile-Id', String(company)).send({ type: 'CONTRACT', factory_id: factoryId, amount: 30, ...data });
    await createRequest(active, { contract_id: other }).expect(400);
    await createRequest(active, { prepay_offset: 10 }).expect(400);
    const req = (await createRequest(second, { contract_id: other, prepay_offset: 10 }).expect(201)).body.data;
    assert.equal(+req.company_id, second);
    await http.get(requests + '/' + req.id).set('Authorization', finance).expect(404);
    await http.get(requests + '/' + req.id + '/records').set('Authorization', finance).expect(404);
    const act = (path, token, company) => http.patch(requests + '/' + req.id + '/' + path)
      .set('Authorization', token).set('X-Company-Profile-Id', String(company));
    await act('submit', finance, active).expect(404);
    await act('submit', finance, second).expect(200);
    await act('approve', await login('admin'), second).send({ prepay_offset: 10 }).expect(200);
    assert.equal(await scopedBalance(second), 15);
    assert.equal(await scopedBalance(active), 0);
    // 回单已识别付款公司，但关联的对账单仍在共用清单。本笔不能据此继续登记实付。
    const ambiguous = await db.query(
      "INSERT INTO reconciliation(reconcile_no,type,factory_id,contract_id,total_amount,status,created_by) VALUES(?,'CONTRACT',?,?,30,'CONFIRMED',1)",
      [tag+'D', factoryId, other]);
    const oldPr = await db.query(
      "INSERT INTO payment_request(pr_no,type,factory_id,reconcile_id,company_id,amount,actual_pay,approval_status,created_by) VALUES(?,'CONTRACT',?,?,?,30,30,'APPROVED',1)",
      [tag+'R', factoryId, ambiguous.insertId, second]);
    const record = (amount) => http.post(requests+'/'+oldPr.insertId+'/records').set('Authorization',finance)
      .set('X-Company-Profile-Id',String(second)).send({amount,pay_date:'2026-11-30',slip_url:'/local-test.pdf'});
    await record(10).expect(400);
    await db.query('UPDATE reconciliation SET company_id=? WHERE id=?', [second, ambiguous.insertId]);
    await record(10).expect(201);
    const finalRecords = await Promise.all([record(20), record(20)]);
    assert.deepEqual(finalRecords.map(r => r.status).sort(), [201,400], '同一笔尾款并发登记只允许一笔');
    const [paid] = await db.query('SELECT COUNT(*) n,SUM(amount) total FROM payment_record WHERE pr_id=?',[oldPr.insertId]);
    assert.equal(+paid.n,2);
    assert.equal(+paid.total,30);

    const makeRec = async (suffix, amount) => (await db.query(
      "INSERT INTO reconciliation(reconcile_no,type,factory_id,contract_id,company_id,total_amount,status,created_by) VALUES(?,'CONTRACT',?,?,?,?,'CONFIRMED',1)",
      [tag+suffix, factoryId, other, second, amount])).insertId;
    const left = await makeRec('L',3), right = await makeRec('K',4), shared = await makeRec('S',20);
    const reqLine = (id, amount) => ({reconcile_id:id,amount});
    const attempts = await Promise.all([
      createRequest(second,{reconcile_lines:[reqLine(left,3),reqLine(shared,20)]}),
      createRequest(second,{reconcile_lines:[reqLine(right,4),reqLine(shared,20)]}),
    ]);
    assert.deepEqual(attempts.map(r => r.status).sort(),[201,400],'同期的两张合并申请不能重复用同一对账余额');
    const stmt = (await http.get('/api/v1/payments/factory-statement').query({ factory_id: factoryId })
      .set('Authorization', finance).set('X-Company-Profile-Id', String(second)).expect(200)).body.data;
    assert.deepEqual(stmt.prepayments.map(row => +row.id), [+own.body.data.id]);
  }

  // 在第二个合同落表时制造受控失败，观察整个事务回滚。
  const failure = { listenTo: () => PrepaymentContract, afterInsert(event) {
    if (event.entity.contract_id === b) throw new BadRequestException('本机回滚测试');
  } };
  db.subscribers.push(failure);
  try {
    await create(20, { contract_ids: [a, b], contract_allocations: [split(a, 10), split(b, 10)] }).expect(400);
  } finally {
    db.subscribers.splice(db.subscribers.indexOf(failure), 1);
  }
  assert.equal((await listing()).length, 0);
  assert.equal((await balances([a, b])).group_remaining, 250);
  await create(0.0003, { contract_allocations: [split(a, 0.0001), split(b, 0.0002)] }).expect(201);
  await create(9.9999, { contract_id: a }).expect(201);
  assert.equal((await balances([a, b])).group_remaining, 239.9998);
  const old = (await create(60, { contract_ids: [a, b, a] }).expect(201)).body.data;
  assert.equal((await balances([a])).group_remaining, null);
  assert.equal((await balances([a, b])).group_remaining, 179.9998);
  const oldRow = (await listing()).find((row) => +row.id === +old.id);
  assert.equal(oldRow.needs_contract_allocation, true);
  assert.deepEqual(oldRow.contract_allocations.map((row) => row.amount), [null, null]);
  await create(1, { contract_id: a }).expect(400);

  // 存量已发生冲抵时，补归属也须保持原本金、已用金额和可冲抵余额。
  await db.query('UPDATE prepayment SET used_amount=10,balance=50 WHERE id=?', [old.id]);
  const payload = { contract_allocations: [split(a, 40), split(b, 20)], note: '原付款凭证与采购合同核对' };
  const confirm = (body, auth = finance) => http.post(base + '/' + old.id + '/contract-allocations').set('Authorization', auth).send(body);
  await confirm(payload, business).expect(403);
  await confirm({ ...payload, note: '  ' }).expect(400);
  await confirm({ ...payload, contract_allocations: [split(a, 40), split(b, 19)] }).expect(400);
  await confirm({ ...payload, contract_allocations: [split(a, 40), split(foreignFactory, 20)] }).expect(400);
  await Promise.all([confirm(payload).expect(201), confirm(payload).expect(201)]);
  await confirm({ ...payload, contract_allocations: [split(a, 39), split(b, 21)] }).expect(400);
  const row = (await listing()).find((item) => +item.id === +old.id);
  assert.deepEqual([+row.amount, +row.used_amount, +row.balance], [60, 10, 50]);
  assert.equal(row.allocation_note, payload.note);
  assert.ok(row.allocated_by_name && row.allocated_at);
  assert.equal(row.needs_contract_allocation, false);
  assert.deepEqual(row.contract_allocations.map((link) => link.amount), [40, 20]);
  assert.equal((await balances([a])).group_remaining, 50);

  const competing = await Promise.all([create(40, { contract_id: a }), create(40, { contract_id: a })]);
  assert.deepEqual(competing.map((res) => res.status).sort(), [201, 400]);
  assert.equal((await balances([a])).group_remaining, 10);
  const merged = (await create(139.9998, { contract_ids: [a, b] }).expect(201)).body.data;
  const settled = (await listing()).find((item) => +item.id === +merged.id);
  assert.deepEqual(settled.contract_allocations.map((link) => link.amount), [10, 129.9998]);
  assert.equal((await balances([a, b])).group_remaining, 0);
}

async function main() {
  const app = await NestFactory.create(AppModule, { logger: false });
  const db = app.get(DataSource);
  const redis = app.get(REDIS_CLIENT);
  const ids = [];
  try {
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    const tag = 'qa189-' + randomUUID().slice(0, 11);
    for (const suffix of ['1', '2']) {
      const row = await db.query('INSERT INTO factory(factory_no,name) VALUES(?,?)', [tag + suffix, tag + suffix]);
      ids.push(row.insertId);
    }
    await exercise(app, db, ids[0], ids[1], tag);
    console.log('真实 HTTP 与 MySQL 校验通过：主体隔离、历史归属闸门、尾款和合并申请并发、逐合同分摊与冲抵、事务回滚。');
  } finally {
    try {
      if (ids.length) {
        await db.transaction(async (manager) => {
          await manager.query('DELETE t FROM payment_record t JOIN payment_request p ON p.id=t.pr_id WHERE p.factory_id IN (?)', [ids]);
          await manager.query('DELETE l FROM payment_request_line l JOIN payment_request p ON p.id=l.pr_id WHERE p.factory_id IN (?)', [ids]);
          await manager.query('DELETE FROM payment_request WHERE factory_id IN (?)', [ids]);
          await manager.query('DELETE pc FROM prepayment_contract pc JOIN prepayment p ON p.id=pc.prepayment_id WHERE p.factory_id IN (?)', [ids]);
          await manager.query('DELETE FROM prepayment WHERE factory_id IN (?)', [ids]);
          await manager.query('DELETE FROM reconciliation WHERE factory_id IN (?)', [ids]);
          await manager.query('DELETE FROM contract WHERE factory_id IN (?)', [ids]);
          await manager.query('DELETE FROM factory WHERE id IN (?)', [ids]);
        });
      }
    } finally {
      await app.close();
      redis.disconnect();
    }
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
