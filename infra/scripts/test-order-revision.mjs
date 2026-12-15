import assert from 'node:assert/strict';
const url = 'http://127.0.0.1:3001/api/v1';
const tag = 'rev' + Date.now(),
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
  pm = await login('pm_user');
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
const root = await req('POST', '/orders', {
  customer_id: +customer.id,
  style_no: tag,
  customer_po: 'Q-' + tag,
  qty_total: 0,
  currency: 'CNY',
  unit_price: 31.92,
  materials: [
    { item_name: '测试面料', unit: '米', net_usage: 1.5, loss_rate: 0, unit_price: 4, supplier: factory.name },
  ],
});
const path = '/orders/' + root.id,
  get = () => req('GET', path),
  revise = (body, code, user = business, company) => req('POST', path + '/revisions', body, code, user, company);
console.log('test order', root.id, root.order_no);
await req('PATCH', path + '/advance');
const mat = (await get()).materials[0];
const c = await req('POST', '/contracts', {
  type: 'MATERIAL',
  factory_id: +factory.id,
  order_id: +root.id,
  currency: 'CNY',
  materials: [{ item_name: mat.item_name, unit: '米', order_material_id: +mat.id, qty: 0, unit_price: 4 }],
});
const cp = '/contracts/' + c.id;
await req('PATCH', cp + '/push', {}, 400);
const orig = await get();
assert.equal(orig.status, 'CONTRACTED');
const matrix = (m, l) => ({
  pos: [{ po_no: 'PO1' }],
  rows: [
    { color: '黑', size: 'M', qtys: [m] },
    { color: '黑', size: 'L', qtys: [l] },
  ],
});
const b = {
  base: orig.revision_key,
  matrix: matrix(600, 900),
  customer_po: 'PO1',
  unit_price: 32,
  remark: '客户改版',
  delivery_date: '2027-02-20',
  att_packing: 'packing.pdf',
};
await revise({ ...b, matrix: matrix(-1, 1) }, 400);
await revise({ ...b, qty_total: 1000 }, 400);
await revise(b, 403, pm);
await revise(b, 404, business, '2');
const p = await revise(b);
assert.equal(+p.after.total_amount, 48000);
assert.equal(p.effects[0].changes[0].after, 2250);
assert.equal(+(await get()).qty_total, 0);
const apply = { ...b, sync: [+c.id], token: p.token };
await revise(apply);
await revise(apply, 409);
const saved = await get();
assert.equal(+saved.qty_total, 1500);
assert.equal(saved.remark, b.remark);
assert.equal(saved.materials[0].id, mat.id);
assert.equal(+saved.materials[0].final_purchase, 2250);
assert.equal(+(await req('GET', cp)).total_amount, 9000);
console.log('PASS zero, permissions, company, preview, stale, order, material, contract');
await req('PATCH', cp + '/push');
const more = { base: saved.revision_key, matrix: matrix(800, 800) };
const pp = await revise(more);
assert.equal(pp.effects[0].status, 'PUSHED');
await revise({ ...more, token: pp.token, sync: [+c.id] });
const recalled = await req('GET', cp);
assert.equal(recalled.portal_status, 'DRAFT');
assert.equal(+recalled.total_amount, 9600);
await req('PATCH', cp + '/push');
const beforeStamp = { base: (await get()).revision_key, matrix: matrix(900, 800) };
const stampPreview = await revise(beforeStamp);
const portal = (await req('POST', '/auth/portal/login', { username: tag, password })).access_token;
await req('PATCH', '/portal' + cp + '/stamp', { agreed: true }, undefined, portal);
await revise({ ...beforeStamp, token: stampPreview.token, sync: [+c.id] }, 409);
const keep = await revise(beforeStamp);
assert.equal(keep.effects[0].safe, false);
await revise({ ...beforeStamp, token: keep.token, sync: [+c.id] }, 400);
await revise({ ...beforeStamp, token: keep.token, sync: [] });
assert.equal(+(await req('GET', cp)).total_amount, 9600);
await req('POST', path + '/shipments', { shipment_date: '2026-12-15', qty: 100 });
const produced = await get();
assert.equal(produced.status, 'PRODUCING');
await revise({ base: produced.revision_key, matrix: matrix(90, 0) }, 400);
const price = { base: produced.revision_key, unit_price: 30, currency: 'USD' };
const plan = await revise(price);
assert.equal(plan.effects.length, 0);
await revise({ ...price, token: plan.token });
assert.equal(+(await get()).total_amount, 51000);
assert.equal((await req('GET', path + '/revisions')).length, 4);
console.log('PASS recall, stale after stamp, protected stamp, shipment floor, price, history');
const prev = await req('GET', '/config/thresholds');
const supervisor = await login('supervisor_user');
try {
  await req('PUT', '/config/thresholds', { order: 1 });
  for (const decision of ['cancel', 'approve']) {
    const request = { base: (await get()).revision_key, unit_price: 31 };
    const preview = await revise(request);
    assert.ok(preview.approval);
    assert.ok((await revise({ ...request, token: preview.token })).pending);
    assert.equal(+(await get()).unit_price, 30);
    const [pending] = await req('GET', path + '/revisions');
    assert.equal(pending.state, 'PENDING');
    await req('PATCH', path + '/revisions/' + pending.id + '/approve', {}, 403, business);
    await req('PATCH', path + '/revisions/' + pending.id + '/' + decision, {}, undefined, supervisor);
    assert.equal(+(await get()).unit_price, decision === 'approve' ? 31 : 30);
  }
  console.log('PASS approval, cancellation, authorisation');
} finally {
  await req('PUT', '/config/thresholds', { order: prev.order });
}
