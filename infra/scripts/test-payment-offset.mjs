import assert from 'node:assert/strict';
const url = 'http://127.0.0.1:3001/api/v1';
const tag = 'off' + Date.now(),
  password = process.env.PW || 'Admin@123';
let token;
async function req(method, path, body, code, auth = token, company = '1') {
  const r = await fetch(url + path, {
    method,
    headers: {
      'content-type': 'application/json',
      Authorization: 'Bearer ' + auth,
      'X-Company-Profile-Id': company,
    },
    body: JSON.stringify(body),
  });
  const json = await r.json();
  if (code ? r.status !== code : !r.ok)
    throw Error(method + ' ' + path + ' ' + r.status + ' ' + json.msg + ' expected ' + (code || 'ok'));
  return json.data;
}
const login = async (username) => (await req('POST', '/auth/login', { username, password })).access_token;
token = await login('admin');
const business = await login('business_user'),
  finance = await login('finance_user');
const contacts = [{ name: '测试', mobile: '13900000000' }];
const customer = await req('POST', '/customers', {
  name: 'C_' + tag,
  type: 'MIDDLEMAN',
  grade: 'A',
  currency: 'USD',
  contacts,
});
const factory = await req('POST', '/factories', {
  name: 'F_' + tag,
  type: 'FABRIC',
  portalAccount: tag,
  portalPassword: password,
  contacts,
});
const fid = +factory.id;
async function contract(ix) {
  const order = await req('POST', '/orders', {
    customer_id: +customer.id,
    style_no: tag + ix,
    qty_total: 2000,
    currency: 'CNY',
    unit_price: 30,
  });
  await req('PATCH', '/orders/' + order.id + '/advance');
  return +(
    await req('POST', '/contracts', {
      type: 'MATERIAL',
      factory_id: fid,
      order_id: +order.id,
      currency: 'CNY',
      materials: [{ item_name: '测试面料', unit: '米', qty: 2000, unit_price: 4 }],
    })
  ).id;
}
const A = await contract('a'),
  B = await contract('b');
async function pre(amount, contract_id) {
  return +(await req('POST', '/payments/prepayments', { factory_id: fid, amount, contract_id, pay_date: '2026-12-12' }))
    .id;
}
const free = await pre(1200),
  other = await pre(1800, B),
  own = await pre(250, A);
const root = '/payments/requests/';
const create = async (amount, contract_id, auth = business) =>
  +(
    await req(
      'POST',
      '/payments/requests',
      { factory_id: fid, amount, type: 'CONTRACT', contract_id, description: tag },
      null,
      auth,
    )
  ).id;
const detail = (id) => req('GET', root + id);
const balance = async (id) =>
  +(await req('GET', '/payments/prepayments/balance-breakdown?factory_id=' + fid)).items.find((p) => +p.id === id)
    ?.balance || 0;
const submit = (id, data = {}, code, auth = business) => req('PATCH', root + id + '/submit', data, code, auth);
const reverse = (id, entry, auth, code, company = '1', reason = '误选预付') =>
  req('PATCH', root + id + '/offsets/' + entry + '/reverse', { reason }, code, auth, company);
const id = await create(989.4, A);
const options = await req('GET', root + id + '/offset-options', undefined, null, business);
assert.deepEqual(
  options.items.filter((p) => p.suggested).map((p) => [p.id, p.suggested]),
  [[own, 250]],
);
await submit(id, { plan: 'stale' }, 400);
const first = await submit(id);
assert.equal(+first.prepay_offset, 250);
assert.equal(+first.actual_pay, 739.4);
assert.equal(await balance(free), 1200);
assert.equal(await balance(other), 1800);
const src = (prepayment_id, amount) => ({ prepayment_id, amount });
const offset = (body, code) => req('PATCH', root + id + '/prepay-offset', body, code, finance);
await offset({ amount: 20 }, 400);
await offset({ amount: 20, sources: [src(free, 10), src(free, 10)] }, 400);
await offset({ amount: 20, sources: [src(99999999, 20)] }, 400);
await offset({ amount: 739.4, expected_unpaid: 739.4, sources: [src(free, 739.4)] });
const full = await detail(id);
assert.equal(full.approval_status, 'PAID');
assert.equal(full.records.length, 0);
assert.equal(full.offsets.length, 2);
const entry = full.offsets[0].id;
await reverse(id, entry, business, 400, '1', '  ');
await reverse(id, entry, business, 404, '2');
const result = await reverse(id, entry, business);
assert.equal(result.unpaid, 739.4);
assert.equal(await balance(free), 1200);
await reverse(id, entry, business, 400);
assert.equal((await detail(id)).approval_status, 'APPROVED');
await reverse(id, full.offsets[1].id, finance);
assert.equal(await balance(own), 250);
assert.equal(+(await detail(id)).actual_pay, 989.4);
const someone = await create(100, A, token);
await submit(someone, {}, null, token);
const otherEntry = (await detail(someone)).offsets[0].id;
await reverse(someone, otherEntry, business, 403);
await reverse(someone, otherEntry, token);
const noLink = await create(123);
assert.equal(+(await submit(noLink)).prepay_offset, 0);
const manual = await create(400);
await submit(manual, { sources: [src(free, 200), src(other, 200)], expected_unpaid: 400 });
const two = await detail(manual);
assert.equal(two.offsets.length, 2);
assert.equal(two.approval_status, 'PAID');
assert.equal(await balance(other), 1600);
const results = await Promise.allSettled([
  reverse(manual, two.offsets[0].id, business),
  reverse(manual, two.offsets[0].id, business),
]);
assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
assert.equal(await balance(other), 1800);
assert.equal(+(await detail(manual)).actual_pay, 200);
console.log(
  'PASS',
  tag,
  id,
  manual,
  A,
  B,
  'same contract / optional sources / permissions / cross-company / reversal / replay',
);

// 门户单张开票、合并开票、撤销后对账状态及实付保护。
const supplier = (await req('POST', '/auth/portal/login', { username: tag, password })).access_token;
const supervisor = await login('supervisor_user');
async function reconcile(cid, qty) {
  const url = '/portal/contracts/' + cid;
  await req('PATCH', '/contracts/' + cid + '/push');
  await req('PATCH', url + '/stamp', { agreed: true }, null, supplier);
  await req('PATCH', url + '/ship', { qty, express_company: '顺丰', express_no: tag + cid }, null, supplier);
  const batch = +(await req('GET', '/contracts/' + cid)).shipments[0].id;
  await req('PATCH', '/contracts/' + cid + '/shipments/' + batch + '/approval', { approve: true });
  const rec = await req(
    'POST',
    '/reconciliations',
    {
      type: 'CONTRACT',
      contract_id: cid,
      factory_id: fid,
      shipments: [{ shipment_id: batch, item_name: '测试面料', snapshot_unit_price: 4, qty }],
    },
    null,
    finance,
  );
  await req('PATCH', '/reconciliations/' + rec.id + '/submit', {}, null, finance);
  await req('PATCH', '/reconciliations/' + rec.id + '/confirm', {}, null, supervisor);
  return +rec.id;
}
const C = await contract('c'),
  D = await contract('d'),
  E = await contract('e');
const sourceC = await pre(800, C),
  sourceD = await pre(1000, D);
const rc = await reconcile(C, 200);
await req(
  'PATCH',
  '/portal/contracts/' + C + '/invoice',
  { invoice_amount: 800, invoice_no: 'P' + tag },
  null,
  supplier,
);
const findPr = async (rid) => (await req('GET', root.slice(0, -1) + '?reconcile_id=' + rid))[0];
const prC = await findPr(rc);
assert.equal(+prC.prepay_offset, 800);
assert.equal((await req('GET', '/reconciliations/' + rc)).status, 'PAID');
const fromPortal = await detail(prC.id);
assert.equal(+fromPortal.offsets[0].prepayment_id, sourceC);
await reverse(prC.id, fromPortal.offsets[0].id, supervisor);
assert.equal((await req('GET', '/reconciliations/' + rc)).status, 'CONFIRMED');
assert.equal(await balance(sourceC), 800);
const rd = await reconcile(D, 150),
  re = await reconcile(E, 100);
await req(
  'POST',
  '/portal/contracts/merge-invoice',
  { contract_ids: [D, E], invoice_no: 'M' + tag, invoice_amount: 1000 },
  null,
  supplier,
);
const prD = await findPr(rd);
assert.equal(+prD.prepay_offset, 600);
assert.equal(+prD.actual_pay, 400);
assert.equal(await balance(sourceD), 400);
assert.equal((await findPr(re)).id, prD.id);
await req(
  'POST',
  root + prD.id + '/records',
  { pay_method: 'BANK', pay_date: '2026-12-15', slip_url: 'https://example.test/test-receipt.pdf', amount: 400 },
  null,
  finance,
);
const paid = await detail(prD.id);
assert.equal(paid.approval_status, 'PAID');
await reverse(prD.id, paid.offsets[0].id, finance);
const restored = await detail(prD.id);
assert.equal(+restored.paid_total, 400);
assert.equal(+restored.actual_pay, 1000);
assert.equal(restored.records.length, 1);
for (const rid of [rd, re]) assert.equal((await req('GET', '/reconciliations/' + rid)).status, 'CONFIRMED');
console.log('PASS portal single, combined, supervisor, paid cash unchanged, reconciliations reopened');
console.log('UI', (await detail(manual)).pr_no, (await detail(await create(989.4, A))).pr_no);
