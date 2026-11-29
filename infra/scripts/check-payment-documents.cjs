// 在本机测试库复核 #182 水单与 #183 关联发票。运行 node infra/scripts/check-payment-documents.cjs
// 使用本项目 API 的 .env.local。所有凭证按本次生成的 ID 清理。
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');

const apiDir = path.resolve(__dirname, '../../packages/api');
process.chdir(apiDir);
if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const api = createRequire(path.join(apiDir, 'package.json'));
api('ts-node/register/transpile-only');
api('reflect-metadata');
const { ConfigService } = api('@nestjs/config');
const { DataSource } = api('typeorm');
const { databaseConfig } = api('./src/config/database.config');
const { readPrepaymentSlips, savePrepaymentSlip } = api('./src/modules/payment/prepayment-slips');
const { attachSupplierInvoices } = api('./src/modules/payment/supplier-invoice-view');

async function checkSlips(db) {
  const original = '/uploads/previous-receipt.pdf';
  const payment = await db.query(
    'INSERT INTO prepayment(factory_id,amount,balance,pay_date,slip_url,created_by) VALUES(1,10000,10000,CURRENT_DATE,?,1)',
    [original],
  );
  const id = payment.insertId;
  try {
    const read = () => readPrepaymentSlips(db, id);
    const save = (row) => savePrepaymentSlip(db, id, row, 1);
    const old = await read();
    assert.equal(old.items[0].allocated_amount, null);
    assert.equal(old.pending, 10000);
    const first = {
      slip_key: 'primary', revision: 0, slip_url: original,
      receipt_total: 9000, allocated_amount: 6000, remark: '分摊面料款',
    };
    await save(first);
    await save(first);
    assert.equal((await read()).history.length, 2, '旧原件与本次登记各一条；同一请求重试不增加版本');
    await assert.rejects(save('/uploads/replacement.pdf'), { status: 409 });
    await assert.rejects(save({ ...first, revision: 1, allocated_amount: 9000.0001 }), { status: 400 });
    await assert.rejects(save({ ...first, remark: '以旧版本更正' }), { status: 409 });

    const corrections = await Promise.allSettled(['更正甲', '更正乙'].map(
      (remark) => save({ ...first, revision: 1, remark }),
    ));
    assert.deepEqual(statuses(corrections), [200, 409], '相同版次的并发更正仅成功一次');
    const allocations = await Promise.allSettled(['second-a', 'second-b'].map(
      (key) => save({
        slip_key: key, revision: 0, slip_url: '/uploads/' + key + '.pdf',
        receipt_total: 4500, allocated_amount: 4000,
      }),
    ));
    assert.deepEqual(statuses(allocations), [200, 400], '并发分摊同一剩余余额仅成功一次');
    const summary = await read();
    assert.equal(summary.allocated, 10000);
    assert.equal(summary.pending, 0);
    assert.equal(summary.history.length, 4);
    const [p] = await db.query('SELECT amount,balance,used_amount FROM prepayment WHERE id=?', [id]);
    assert.deepEqual([+p.amount, +p.balance, +p.used_amount], [10000, 10000, 0]);
  } finally {
    await db.query('DELETE FROM prepayment_slip_revision WHERE prepayment_id=?', [id]);
    await db.query('DELETE FROM prepayment WHERE id=?', [id]);
  }
}

function statuses(results) {
  return results.map((r) => r.status === 'fulfilled' ? 200 : r.reason.status).sort((a, b) => a - b);
}

async function checkInvoices(db) {
  const qr = db.createQueryRunner();
  await qr.connect();
  await qr.startTransaction();
  try {
    const manager = qr.manager;
    const tag = 'QA' + randomUUID().slice(0, 13);
    const file = '/uploads/' + tag + '.pdf';
    const owners = await manager.query("SELECT id FROM sys_user WHERE username IN ('business_user','finance_user') ORDER BY id");
    assert.equal(owners.length, 2, '本机测试库应含初始化的业务和财务账号');
    const rids = [];
    for (const [suffix, owner, no, url, amount] of [
      ['A', owners[0].id, tag, file, 5000],
      ['B', owners[1].id, tag, file, 3000],
      ['X', owners[1].id, tag + 'X', null, 100],
    ]) {
      const rec = await manager.query(
        'INSERT INTO reconciliation(reconcile_no,invoice_group,invoice_no,invoice_url,created_by,total_amount) VALUES(?,?,?,?,?,?)',
        [tag + suffix, no, no, url, owner, amount],
      );
      rids.push(rec.insertId);
    }
    const pr = await manager.query(
      "INSERT INTO payment_request(pr_no,type,factory_id,reconcile_id,amount,created_by) VALUES(?,'CONTRACT',1,?,8000,?)",
      [tag, rids[0], owners[1].id],
    );
    for (const [i, rid] of rids.entries()) {
      await manager.query(
        "INSERT INTO payment_request_line(pr_id,line_type,reconcile_id,amount,line_status,created_by) VALUES(?,'RECONCILE',?,?,?,?)",
        [pr.insertId, rid, [5000, 3000, 100][i], i === 2 ? 'REJECTED' : 'APPROVED', owners[1].id],
      );
    }
    const result = { id: pr.insertId, type: 'CONTRACT' };
    await attachSupplierInvoices(manager, [result]);
    assert.equal(result.supplier_invoice_status, '有原件');
    assert.equal(result.supplier_file_count, 1);
    assert.equal(result.supplier_invoices.length, 1);
    const [invoice] = result.supplier_invoices;
    assert.deepEqual(invoice.files, [file]);
    assert.deepEqual(invoice.sources.map((s) => +s.rid), rids.slice(0, 2));
    assert.deepEqual(invoice.sources.map((s) => +s.owner_id), owners.map((u) => +u.id));
    await manager.query('UPDATE reconciliation SET invoice_url=NULL WHERE id IN (?)', [rids]);
    await attachSupplierInvoices(manager, [result]);
    assert.equal(result.supplier_invoice_status, '仅登记票号');
    await manager.query('UPDATE reconciliation SET invoice_no=NULL WHERE id IN (?)', [rids]);
    await attachSupplierInvoices(manager, [result]);
    assert.equal(result.supplier_invoice_status, '尚未登记');
  } finally {
    await qr.rollbackTransaction();
    await qr.release();
  }
}

async function main() {
  const options = databaseConfig(new ConfigService());
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(options.host), '仅支持本机测试数据库');
  const db = new DataSource({ ...options, synchronize: false, logging: false });
  await db.initialize();
  try {
    await checkSlips(db);
    await checkInvoices(db);
    console.log('付款凭证回归通过：金额上限、并发更正、并发分摊、历史原件及合票来源。');
  } finally {
    await db.destroy();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
