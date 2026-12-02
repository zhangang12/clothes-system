import { strict as assert } from 'node:assert';
import { DataSource } from 'typeorm';
import { loadOrderCosts, mergeEstimate, publicOrderCosts } from '../src/modules/settlement/order-costs';
import { readMaterialCosts } from '../src/modules/settlement/material-cost-report';
import { maskSettlement } from '../src/common/masking/field-mask';

describe('结算按款材料成本 #180', () => {
  const db = new DataSource({
    type: 'mysql',
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 3306),
    username: process.env.DB_USER ?? 'i9test',
    password: process.env.DB_PASS ?? 'i9test123',
    database: process.env.DB_NAME ?? 'i9_test',
  });
  beforeAll(() => db.initialize());
  afterAll(() => db.isInitialized && db.destroy());
  it('混款合同分别归集材料，按成衣实发计算单价，无法溯源的历史批次保留待核', async () => {
    const qr = db.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      const db = qr.manager,
        tag = 'T180' + Date.now().toString(36),
        style = tag + 'ST',
        query = (s, ...p) => db.query(s, p);
      const ins = async (t: string, data: Record<string, unknown>) => {
        const keys = Object.keys(data),
          m = await db.query(
            'INSERT INTO ' +
              t +
              ' (' +
              keys.map((k) => '`' + k + '`').join(',') +
              ') VALUES (' +
              keys.map(() => '?').join(',') +
              ')',
            Object.values(data),
          );
        return String(m.insertId);
      };
      const order = async (n, c, st = style) =>
        ins('order_main', { order_no: tag + n, style_no: st, customer_id: c, created_by: 1 });
      const a = await order('a', 1),
        b = await order('b', 1),
        outs = await order('c', 2),
        foreign = await order('d', 1, tag + 'x');
      const mat = (o, n) => ins('order_material', { order_id: o, item_name: n });
      const fabric = await mat(a, '主面料'),
        zip = await mat(b, '拉链'),
        foreignmat = await mat(foreign, '他款面料');
      await mat(a, '洗标');
      const ship = (o, n) => ins('order_shipment', { order_id: o, shipment_date: '2026-11-01', qty: n, created_by: 1 });
      await ship(a, 400);
      await ship(b, 600);
      await ship(outs, 900);
      const contracts = async (n, total, o = a, type = 'MATERIAL') =>
        ins('contract', {
          contract_no: tag + n,
          order_id: o,
          type,
          factory_id: 1,
          total_amount: total,
          portal_status: 'STAMPED',
          created_by: 1,
        });
      const c = await contracts('C', 21000, foreign),
        cz = await contracts('Z', 2000, a);
      const line = (c, m, n, q, v) =>
        ins('contract_material', {
          contract_id: c,
          order_material_id: m,
          item_name: n,
          qty: q,
          unit_price: v,
          amount: q * v,
        });
      const f = await line(c, fabric, '主面料', 1000, 10),
        other = await line(c, foreignmat, '他款面料', 100, 110);
      await line(cz, zip, '拉链', 2000, 1);
      const rec = async (n, ct, total, styleNo = style, type = 'CONTRACT') =>
        ins('reconciliation', {
          reconcile_no: tag + n,
          type,
          contract_id: ct,
          total_amount: total,
          status: 'CONFIRMED',
          created_by: 1,
          style_no: styleNo,
        });
      const dz = await rec('R', c, 9800);
      const cs = await ins('contract_shipment', {
        contract_id: c,
        qty: 1000,
        amount: 9800,
        approval_status: 'APPROVED',
      });
      const ri = await ins('reconciliation_shipment', {
        reconcile_id: dz,
        shipment_id: cs,
        contract_id: c,
        item_name: '批次',
        qty: 1000,
        snapshot_unit_price: 9.8,
        amount: 9800,
      });
      const si = await ins('contract_shipment_item', {
        shipment_id: cs,
        material_id: f,
        qty: 1000,
        unit_price: 9.8,
        amount: 9800,
      });
      await ins('payment_request', {
        pr_no: tag + 'P',
        reconcile_id: dz,
        factory_id: 1,
        amount: 9800,
        paid_total: 300,
        approval_status: 'APPROVED',
        created_by: 1,
      });
      const single = await loadOrderCosts(db, +a);
      assert(single.rows.some(r => r.name === '主面料'));
      assert(!single.rows.some(r => r.name === '拉链')); // 同款、同客户的另一订单
      const label = single.rows.find(r => r.name === '洗标');
      assert.equal(label.gross, null);
      const notes = {};
      mergeEstimate(single, notes, {material_id:Number(label.key),amount:113,tax_rate:13,basis:'印标供应商书面报价'}, 1);
      const saved = await loadOrderCosts(db,+a,notes);
      const estimatedLabel = saved.rows.find(r => r.key === label.key);
      assert.equal(estimatedLabel.gross, 113);
      assert(Math.abs(estimatedLabel.net - 100) < 0.0001);
      assert(!('gross' in publicOrderCosts(saved,false).rows[0]));
      const invoke = () => readMaterialCosts(db, +a);
      let v = await invoke();
      assert.equal(v.confirmed_per_piece, 9.8);
      assert.equal(v.estimated_per_piece, 11.8);
      assert.equal(v.shipped, 1000);
      assert.equal(v.rows.length, 3);
      assert.equal(v.order_count, 2);
      assert.equal(v.rows.find((r) => r.name === '主面料').paid_amount, 300);
      assert.equal(v.rows.find((r) => r.name === '洗标').contract_amount, 0);
      const masked = maskSettlement({ material_costs: structuredClone(v) }, 'BUSINESS').material_costs;
      assert.equal(masked.estimated_per_piece, null);
      assert.equal(masked.rows[0].contract_amount, null);
      await query('UPDATE reconciliation_shipment SET qty=401,amount=4030 WHERE id=?', ri);
      await query('UPDATE contract_shipment_item SET qty=400,amount=3920 WHERE id=?', si);
      await ins('contract_shipment_item', {
        shipment_id: cs,
        material_id: other,
        qty: 1,
        unit_price: 110,
        amount: 110,
      });
      await query('UPDATE reconciliation SET total_amount=4030 WHERE id=?', dz);
      await query('UPDATE payment_request SET amount=4030,paid_total=4030 WHERE reconcile_id=?', dz);
      v = await invoke();
      assert.equal(v.rows.find((r) => r.name === '主面料').paid_amount, 3920);
      await query('UPDATE payment_request SET paid_total=300 WHERE reconcile_id=?', dz);
      await query('UPDATE reconciliation SET total_amount=3980 WHERE id=?', dz);
      await ins('reconciliation_expense_item', { reconcile_id: dz, expense_name: '扣款', amount: -80 });
      const processing = await contracts('G', 500, a, 'PROCESS'),
        rproc = await rec('G', processing, 500);
      const rp = await ins('contract_shipment', {
        contract_id: processing,
        qty: 100,
        amount: 500,
        approval_status: 'APPROVED',
      });
      await ins('reconciliation_shipment', {
        reconcile_id: rproc,
        shipment_id: rp,
        contract_id: processing,
        item_name: '加工',
        qty: 100,
        snapshot_unit_price: 5,
        amount: 500,
      });
      const expense = dz;
      await ins('reconciliation_expense_item', {
        reconcile_id: expense,
        expense_name: '运费',
        style_no: style,
        amount: 30,
      });
      v = await invoke();
      assert.equal(v.confirmed_per_piece, 3.92);
      assert.equal(v.estimated_per_piece, 11.92);
      assert.equal(v.rows.find((r) => r.name === '主面料').paid_amount, null);
      assert(v.references.some((r) => r.kind === '扣款' && r.amount === -80));
      assert(v.references.some((r) => r.kind === '加工费' && r.amount === 500));
      assert(v.references.some((r) => r.kind === '费用' && r.amount === 30));
      assert(v.references.some((r) => r.kind === '实付待分配'));
      await query('DELETE FROM contract_shipment_item WHERE id=?', si);
      v = await invoke();
      assert.equal(v.estimated_per_piece, null);
      assert(v.references.some((r) => r.kind === '待分配' && r.amount === 4030));
      assert.equal(v.rows.find((r) => r.name === '主面料').estimated_amount, null);
      await query('DELETE FROM order_shipment WHERE order_id IN (?,?)', a, b);
      v = await invoke();
      assert.equal(v.confirmed_per_piece, null);
      assert.equal(v.shipped, 0);
      // 合同表头是其他款；旧行仅有明确行款号，没有订单用料 ID。同名跨客户不能互见。
      const history = await contracts('HIST', 800, foreign);
      const legacy = await line(history, null, '历史面料', 80, 10);
      await query('UPDATE contract_material SET style_no=? WHERE id=?', style, legacy);
      const legacyRec = await rec('HR', history, 800);
      const legacyBatch = await ins('contract_shipment', { contract_id: history, qty: 80, amount: 800 });
      await ins('reconciliation_shipment', {
        reconcile_id: legacyRec, shipment_id: legacyBatch, contract_id: history, item_name: '历史面料',
        qty: 80, snapshot_unit_price: 10, amount: 800,
      });
      const orphanFee = await rec('ORPHAN', null, 77, style, 'NO_CONTRACT');
      await ins('reconciliation_expense_item', { reconcile_id: orphanFee, expense_name: '仅有款号的运费', style_no: style, amount: 77 });
      const standalone = await contracts('ANON', 600, null);
      const anonymous = await line(standalone, null, '无客户历史材料', 60, 10);
      await query('UPDATE contract_material SET style_no=? WHERE id=?', style, anonymous);
      const isHistory = (ref) => [tag + 'HIST', tag + 'HR'].includes(ref.doc);
      v = await invoke();
      assert.equal(v.references.filter(isHistory).length, 2);
      assert(v.references.filter(isHistory).every((ref) => ref.kind === '待分配' && ref.amount === 800));
      assert.equal(v.estimated, null);
      assert(v.references.every((r) => ![tag + 'ANON', tag + 'ORPHAN'].includes(r.doc)));
      for (const otherOrder of [outs, foreign]) {
        const otherReport = await readMaterialCosts(db, +otherOrder);
        assert(!otherReport.references.some(isHistory));
        assert(!otherReport.references.some((r) => [tag + 'ANON', tag + 'ORPHAN'].includes(r.doc)));
      }
      // 即使行款号暂时只属于一个客户，合同缺少客户关系也不向该客户展示。
      await query('UPDATE contract_material SET style_no=? WHERE id=?', tag + 'x', anonymous);
      assert(!(await readMaterialCosts(db, +foreign)).references.some((r) => r.doc === tag + 'ANON'));
      // 删去行款号后，只能在该合同表头订单查看待核款项。
      await query('UPDATE contract_material SET style_no=NULL WHERE id=?', legacy);
      assert(!(await invoke()).references.some(isHistory));
      assert((await readMaterialCosts(db, +foreign)).references.some(isHistory));
    } finally {
      await qr.rollbackTransaction();
      await qr.release();
    }
  });
});
