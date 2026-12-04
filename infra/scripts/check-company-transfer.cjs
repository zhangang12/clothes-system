// 连接本机测试 API 和 MySQL，创建两笔合并付款的订单，结束时清理本次单据。
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const path = require('node:path');
const api = path.resolve(__dirname, '../../packages/api');
process.loadEnvFile(path.join(api, '.env.local'));
const mysql = createRequire(path.join(api, 'package.json'))('mysql2/promise');
const base = new URL('/api/v1/', process.env.TEST_API_URL || 'http://127.0.0.1:3001');
const local = ['localhost', '127.0.0.1'];
assert(local.includes(base.hostname) && local.includes(process.env.DB_HOST));

async function run() {
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
    user: process.env.DB_USER, password: process.env.DB_PASS, database: process.env.DB_NAME });
  const tag = 'CT' + randomUUID().slice(0, 8);
  const inserted = [];
  const journal = [];
  let source, target;
  async function insert(table, fields) {
    const [result] = await db.query('INSERT INTO ' + table + ' SET ?', fields);
    inserted.push([table, result.insertId]);
    return result.insertId;
  }
  async function call(method, route, user, body, status, company = source) {
    const res = await fetch(new URL(route, base), { method, headers: { 'Content-Type': 'application/json',
      ...(user ? { Authorization: 'Bearer ' + user } : {}), 'X-Company-Profile-Id': String(company) }, body: JSON.stringify(body) });
    const result = await res.json();
    assert.equal(res.status, status, method + ' ' + route + ' ' + JSON.stringify(result));
    return result.data;
  }
  const login = async username => (await call('POST', 'auth/login', null,
    { username, password: process.env.TEST_LOGIN_PASSWORD || 'Admin@123' }, 201)).access_token;
  const preview = (kind, id, user, status = 201, company = source, destination = target) =>
    call('POST', 'company-scope/' + kind + '/' + id + '/transfer-preview', user, {companyId: destination}, status, company);
  const apply = (kind, id, user, version, status = 201) =>
    call('POST', 'company-scope/' + kind + '/' + id + '/transfer', user, {companyId: target, version, note: tag}, status);
  try {
    source = await insert('company_profile', {name: tag + '原公司'});
    target = await insert('company_profile', {name: tag + '正确公司'});
    const admin = await login('supervisor_user'), business = await login('business_user'), finance = await login('finance_user');
    const [[employee]] = await db.query('SELECT id FROM sys_user WHERE username=?', ['business_user']);
    const factory = await insert('factory', {factory_no: tag, name: tag});
    const shared = await insert('quotation', {quote_no: tag, customer_id: 1, created_by: employee.id});
    const doc = (table, data) => insert(table, {company_id: source, created_by: employee.id, ...data});
    const pr = await doc('payment_request', {pr_no: tag, type: 'CONTRACT', approval_status: 'PAID',
      factory_id: factory, amount: 300, paid_total: 300, actual_pay: 300});
    await insert('payment_record', {pr_id: pr, amount: 300, pay_date: '2026-12-04', created_by: employee.id});
    const orders = [], contracts = [];
    for (let i = 1; i <= 2; i++) {
      const order = await doc('order_main', {order_no: tag + i, customer_id: 1, quote_id: shared});
      orders.push(order);
      const contract = await doc('contract', {contract_no: tag + 'C' + i, factory_id: factory, type: 'MATERIAL', order_id: order, total_amount: 1000});
      contracts.push(contract);
      const recon = await doc('reconciliation', {reconcile_no: tag + 'R' + i, type: 'CONTRACT', status: 'CONFIRMED',
        factory_id: factory, contract_id: contract, total_amount: i * 100});
      await insert('payment_request_line', {pr_id: pr, line_no: i, line_type: 'RECONCILE', line_status: 'APPROVED',
        reconcile_id: recon, amount: i * 100, created_by: employee.id});
    }
    const route = 'payments/prepayments/contract-balances?factory_id=' + factory + '&contract_ids=' + contracts.join(',');
    const originalBalances = await call('GET', route, finance, undefined, 200);
    assert.equal(originalBalances.group_remaining, 1700);
    const plan = await preview('order_main', orders[0], admin);
    assert.deepEqual(plan.blockers, []);
    assert.equal(plan.fromCompany.id, source);
    assert.equal(plan.toCompany.id, target);
    assert.equal(plan.documents.length, 7);
    assert.deepEqual(plan.documents.filter(d => d.kind === 'order_main').map(d => d.id), orders);
    assert.deepEqual((await preview('payment_request', pr, business)).documents, plan.documents);
    const pendingNo = tag + '待归类';
    const pendingRec = await doc('reconciliation', {company_id: null, created_by: 1, reconcile_no: pendingNo,
      factory_id: factory, contract_id: contracts[0], total_amount: 10});
    const held = await preview('order_main', orders[0], admin);
    assert(held.blockers.some(message => message.includes(pendingNo)));
    const limited = await preview('order_main', orders[0], business);
    assert(limited.blockers.length && !limited.blockers.some(message => message.includes(pendingNo)));
    await apply('order_main', orders[0], admin, held.version, 409);
    await db.query('UPDATE reconciliation SET deleted=1 WHERE id=?', [pendingRec]);
    // 部分单据原本已经正确：合并付款仍可用于查出第二笔订单，其自身无需再修改。
    await db.query('UPDATE payment_request SET company_id=? WHERE id=?', [target, pr]);
    const partial = await preview('order_main', orders[0], admin);
    assert.deepEqual(partial.blockers, []);
    assert.deepEqual(partial.documents, plan.documents.filter(d => d.kind !== 'payment_request'));
    await db.query('UPDATE payment_request SET company_id=? WHERE id=?', [source, pr]);
    await preview('quotation', shared, admin, 400);
    await preview('order_main', orders[0], admin, 404, target, source);
    const unrelated = await doc('order_main', {order_no: tag + 'Z', customer_id: 1, quote_id: shared});
    const otherInvoice = await doc('export_invoice', {invoice_no: tag + 'Other', created_by: 1});
    await preview('export_invoice', otherInvoice, business, 403);
    assert.equal((await preview('export_invoice', otherInvoice, finance)).documents.length, 1);
    const invoice = await doc('export_invoice', {invoice_no: tag + 'Inv', total_amount: 60});
    await insert('export_invoice_item', {invoice_id: invoice, order_id: orders[0], amount: 60});
    await apply('order_main', orders[0], admin, plan.version, 409);
    assert.equal(+(await call('GET', 'orders/' + orders[0], admin, undefined, 200)).company_id, source);
    const updated = await preview('order_main', orders[0], admin);
    assert.equal(updated.documents.length, 8);
    for (const row of updated.documents) journal.push([({order_main: 'ORDER', quotation: 'QUOTE'})[row.kind] || row.kind.toUpperCase(), row.id]);
    const confirm = () => fetch(new URL('company-scope/order_main/' + orders[0] + '/transfer', base), {
      method: 'POST', headers: {Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json', 'X-Company-Profile-Id': String(source)},
      body: JSON.stringify({companyId: target, version: updated.version, note: tag})});
    const responses = await Promise.all([confirm(), confirm()]);
    assert.deepEqual(responses.map(r => r.status).sort(), [201, 404]);
    assert.equal((await responses.find(r => r.ok).json()).data.count, 8);
    const balances = await call('GET', route, finance, undefined, 200, target);
    assert.deepEqual(balances, originalBalances);
    await call('GET', 'orders/' + orders[0], admin, undefined, 404);
    await call('GET', 'orders/' + unrelated, admin, undefined, 200);
    for (const row of updated.documents) {
      const [[record]] = await db.query('SELECT company_id FROM ' + row.kind + ' WHERE id=?', [row.id]);
      assert.equal(+record.company_id, target);
      const logs = await call('GET', 'company-assignments/' + row.kind + '/' + row.id, admin, undefined, 200, target);
      assert.equal(logs.length, 1);
      assert(logs[0].description.includes(tag));
    }
    const paid = await call('GET', 'payments/requests/' + pr, finance, undefined, 200, target);
    assert.equal(paid.approval_status, 'PAID');
    assert.equal(+paid.paid_total, 300);
    assert.equal(paid.records.length, 1);
    const [[quotation]] = await db.query('SELECT company_id FROM quotation WHERE id=?', [shared]);
    assert.equal(quotation.company_id, null);
    console.log('通过：合并付款两笔订单、扩展预览、整组权限、共享资料、过期确认、并发重复提交、按公司查原单、合同余额、实付与逐张留痕。');
  } finally {
    try {
      for (const [type, id] of journal) await db.query("DELETE FROM change_log WHERE biz_type=? AND biz_id=? AND field='company_id'", [type, id]);
      for (const [table, id] of inserted.reverse()) await db.query('DELETE FROM ' + table + ' WHERE id=?', [id]);
    } finally { await db.end(); }
  }
}
run().catch(err => { console.error(err.message); process.exitCode = 1; });
