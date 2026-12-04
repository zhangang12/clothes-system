// 本机已启动测试 API 时运行 node infra/scripts/check-void-payment.cjs。
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const { randomUUID } = require('node:crypto');
const apiPath = path.join(__dirname, '../../packages/api');
process.loadEnvFile(path.join(apiPath, '.env.local'));
const mysql = createRequire(path.join(apiPath, 'package.json'))('mysql2/promise');
const endpoint = new URL('/api/v1', process.env.TEST_API_URL || 'http://127.0.0.1:3001');
const local = ['localhost', '127.0.0.1'];
assert(local.includes(process.env.DB_HOST) && local.includes(endpoint.hostname));
async function main() {
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
    user: process.env.DB_USER, password: process.env.DB_PASS, database: process.env.DB_NAME });
  const tag = 'T204' + randomUUID().slice(0, 8);
  const [[company]] = await db.query('SELECT id FROM company_profile WHERE deleted=0 ORDER BY is_default DESC, id LIMIT 1');
  let factory, count = 0;
  async function http(method, route, token, body, expected, owner = company.id) {
    const response = await fetch(endpoint + route, { method, headers: { 'Content-Type': 'application/json',
      'X-Company-Profile-Id': String(owner), ...(token ? {Authorization: 'Bearer ' + token} : {}) }, body: JSON.stringify(body) });
    const result = await response.json();
    if (expected) assert.equal(response.status, expected, route + ' ' + JSON.stringify(result.message));
    return { status: response.status, data: result.data };
  }
  async function login(username) {
    const result = await http('POST', '/auth/login', null, { username, password: process.env.TEST_LOGIN_PASSWORD || 'Admin@123' }, 201);
    return result.data.access_token;
  }
  async function insert(table, fields) {
    const [result] = await db.query('INSERT INTO ' + table + ' SET ?', fields);
    return result.insertId;
  }
  try {
    const supervisor = await login('supervisor_user'), finance = await login('finance_user');
    factory = await insert('factory', {factory_no: tag, name: tag});
    const rec = await insert('reconciliation', {reconcile_no: tag, type:'CONTRACT', total_amount:2240,
      factory_id:factory, status:'CONFIRMED', company_id:company.id, created_by:1});
    const make = (fields = {}) => insert('payment_request', {pr_no:tag + (++count), type:'NO_CONTRACT', company_id:company.id,
      factory_id:factory, amount:2240, actual_pay:2240, approval_status:'APPROVED', approved_by:1, created_by:1, ...fields});
    const prefix = '/payments/requests/';
    const voidIt = (id, status, token = supervisor, reason = '重复登记，请保留原单', owner = company.id) =>
      http('PATCH', prefix + id + '/void', token, {reason}, status, owner);
    const payable = async () => (await http('GET', '/payments/payable-reconciliations?factory_id='+factory, finance, undefined,200)).data;
    const original = await make({type:'CONTRACT', reconcile_id:rec});
    assert.equal((await payable()).length, 0);
    await voidIt(original, 403, finance);
    await voidIt(original, 400, supervisor, ' ');
    const [companies] = await db.query('SELECT id FROM company_profile WHERE deleted=0 AND id<>? LIMIT 1',[company.id]);
    if (companies.length) await voidIt(original,404,supervisor,'错主体',companies[0].id);
    await voidIt(original,200);
    const detail = (await http('GET',prefix + original,supervisor,undefined,200)).data;
    assert.equal(detail.approval_status,'VOIDED');
    assert(detail.voided_by && detail.voided_at && detail.void_reason && detail.approved_by);
    assert.equal(+detail.amount,2240);
    assert.equal(+(await payable())[0].remaining,2240);
    await voidIt(original,400);
    assert.equal(+(await payable())[0].remaining,2240);
    const payment = {pay_date:'2026-12-04',amount:1,pay_method:'BANK',slip_url:'/uploads/local-test.png'};
    await http('POST',prefix+original+'/records',finance,payment,400);
    const merged = await make({type:'CONTRACT'});
    await insert('payment_request_line',{pr_id:merged,reconcile_id:rec,line_no:1,line_type:'RECONCILE',line_status:'APPROVED',amount:2240,created_by:1});
    assert.equal((await payable()).length,0);
    await voidIt(merged,200);
    assert.equal(+(await payable())[0].remaining,2240);
    for (const fields of [{prepay_offset:1},{slip_url:'/uploads/local-test.png'},{paid_total:1},{approval_status:'PAID'},{approval_status:'PENDING'}])
      await voidIt(await make(fields),400);
    const history = await make();
    await insert('payment_record',{pr_id:history,amount:1,pay_date:payment.pay_date,created_by:1});
    await voidIt(history,400);
    const race = await make();
    const results = await Promise.all([voidIt(race),http('POST',prefix+race+'/records',finance,payment)]);
    assert.equal(results.filter(r=>r.status>=200 && r.status<300).length,1);
    assert.equal(results.filter(r=>r.status===400).length,1);
    const raced = (await http('GET',prefix + race,supervisor,undefined,200)).data;
    assert(raced.approval_status==='VOIDED' ? raced.records.length===0 : +raced.paid_total===1 && raced.records.length===1);
    const ledger = (await http('GET','/payments/factory-statement?factory_id='+factory,finance,undefined,200)).data;
    assert.equal(ledger.summary.voided_count, raced.approval_status==='VOIDED' ? 3 : 2);
    console.log('#204 passed: permissions, reason, audit, single/merged release, retries, cash records, prepay, slips, concurrent payment and statement');
  } finally {
    if (factory) {
      for (const child of ['payment_record','payment_request_line'])
        await db.query('DELETE FROM '+child+' WHERE pr_id IN (SELECT id FROM payment_request WHERE factory_id=?)',[factory]);
      for (const table of ['payment_request','reconciliation']) await db.query('DELETE FROM '+table+' WHERE factory_id=?',[factory]);
      await db.query('DELETE FROM factory WHERE id=?',[factory]);
    }
    await db.end();
  }
}
main().catch(err=>{ console.error(err.message); process.exitCode=1; });
