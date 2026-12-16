import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ApprovalStatus, APPROVAL_THRESHOLD_KEYS, OrderStatus } from '@i9/types';
import { CreateOrderDto } from '../dto/create-order.dto';
import { UpdateMatrixDto, UpdateOrderDto } from '../dto/update-order.dto';
import { OrderMain } from '../order-main.entity';
import { orderLines, poTotals } from '../order-po-lines';
import { approvalAmounts, orderPricing, poPricingChanged } from '../order-po-pricing';
import { alignOrderRefs } from '../order-po-refs';
import { normalizeMatrix, revisionKey, ReviseOrderDto } from '../order-revision';
import { OrderRevisionService } from '../order-revision.service';
import { OrderService } from '../order.service';
import { OrderSizeMatrix } from '../order-size-matrix.entity';

const order = { id: 8, status: OrderStatus.DRAFT, approval_status: ApprovalStatus.NONE,
  customer_po: 'A, B', qty_total: 300, currency: 'CNY', unit_price: 30, total_amount: null };
const a = { po_no: 'A', unit_price: 30, currency: 'CNY' };
const b = { po_no: 'B', unit_price: 4.0123, currency: 'USD' };
const matrix = () => ({ pos: [{ ...a }, { ...b }], rows: [{ qtys: [100, 200] }] });

describe('按客户 PO 记录单价和币种', () => {
  it('旧单沿用原价，追加外币订单后分币种合计，不以表头重算整单', () => {
    const old = { ...order, customer_po: 'A', qty_total: 100 };
    const input = { pos: [{ po_no: 'A' }, { ...b }], rows: [{ qtys: [100, 200] }] };
    const pricing = orderPricing({ ...order, currency:'USD', unit_price:b.unit_price }, input,
      { order: old, matrix: { pos: [{ po_no: 'A' }], rows: [{ qtys: [100] }] } });
    expect(pricing.total_amount).toBeNull();
    expect(input.pos).toEqual([a,b]);
    const lines = orderLines(order, JSON.stringify(input));
    expect(lines[0]).toMatchObject({ ...a, order_qty: 100, amount: 3000 });
    expect(lines[1]).toMatchObject({ ...b, order_qty: 200, amount: 802.46 });
    expect(poTotals(lines)).toEqual([{ currency: 'CNY', amount: 3000 }, { currency: 'USD', amount: 802.46 }]);
  });

  it('同币不同价按列计算，同一 PO 多目的地只计一次，四位小数不丢失', () => {
    const input = { pos: [a, { ...b, currency: 'CNY' }, a], rows: [{ qtys: [1, 3, 296] }] };
    expect(orderPricing(order, input).total_amount).toBe(8922.0369);
    const lines = orderLines(order, input);
    expect(lines.map(p => p.order_qty)).toEqual([297, 3]);
    expect(poTotals(lines)).toEqual([{ currency: 'CNY', amount: 8922.0369 }]);
  });

  it('原号更正、旧客户端省略报价时按原号保留各自的币种和价格，不按位置套价', () => {
    const raw = { pos: [{ po_no:'B2',original_po_no:'B' }, { po_no:'A' }], rows:[{qtys:[200,100]}] };
    const next = { ...order };
    const current = alignOrderRefs(order, next, matrix(), raw);
    orderPricing(next, current, { order, matrix: matrix(), input: raw });
    expect(current.pos).toEqual([{ ...b, po_no:'B2' },a]);
    expect(poPricingChanged(order, matrix(), next, current)).toBe(false);
    expect(() => orderPricing(next, {}, { order, matrix: matrix() })).toThrow(/保留 PO 明细/);
  });

  it('旧单没有分列数量，保留原总金额且不推算分批金额；缺价不以表头覆盖', () => {
    const old = orderLines(order, null);
    expect(old.map(l => l.amount)).toEqual([null, null]);
    expect(poTotals(old, order)).toEqual([{currency:'CNY', amount:9000}]);
    const missing = { pos: [a,{ ...b, currency:'CNY', unit_price:null }], rows:[{qtys:[100,200]}] };
    expect(orderPricing(order, missing).total_amount).toBeNull();
    expect(approvalAmounts(order, missing)).toEqual([{currency:'CNY', amount:3000}]);
  });

  it('旧页面只改表头时更新唯一 PO，多个 PO 必须明确修改对象', () => {
    const old = { ...order, customer_po:'A' };
    const data = { pos:[a], rows:[{qtys:[300]}] };
    const next = { ...old, unit_price:33 };
    const current = alignOrderRefs(old, next, data, undefined);
    expect(orderPricing(next,current,{ order:old, matrix:data }).total_amount).toBe(9900);
    expect(current.pos[0].unit_price).toBe(33);
    expect(data.pos[0].unit_price).toBe(30);
    expect(() => orderPricing({ ...order, unit_price:33 },matrix(),{ order, matrix:matrix() })).toThrow(/逐列修改/);
  });

  it('两笔 PO 数量相等互换报价仍认作价格变化', () => {
    const rows = [{qtys:[150,150]}];
    const swapped = [{ ...b, po_no:'A' }, { ...a, po_no:'B' }];
    expect(poPricingChanged(order, { pos:[a,b], rows }, order, { pos:swapped, rows })).toBe(true);
  });

  it('同号多价、币种不同、数量不明或金额超限不能据此保存', () => {
    for (const p of [{ ...a, currency:'USD' }, { ...a, unit_price:31 }])
      expect(() => normalizeMatrix({ ...matrix(), pos:[a,p] })).toThrow(/同一 PO/);
    expect(() => orderPricing(order, { ...matrix(), rows:[{qtys:[100,199]}] })).toThrow(/数量/);
    expect(() => orderPricing(order, { ...matrix(), pos:[a,{...b, unit_price: 1e10}] })).toThrow(/金额/);
  });

  it.each([CreateOrderDto, UpdateOrderDto, UpdateMatrixDto, ReviseOrderDto])('%p 校验新增报价字段', async (metatype) => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const validate = (p: any) => {
      const data = { ...matrix(), pos:[a,p] };
      const body = metatype === ReviseOrderDto ? { matrix:data, base:'0'.repeat(64) }
        : { matrix_data:data, ...(metatype === CreateOrderDto ? { customer_id:1,qty_total:300 } : {}) };
      return pipe.transform(body, { type:'body', metatype });
    };
    for (const unit_price of [-1, 1.11111, 1e11, '8', false, NaN]) {
      await expect(validate({ ...b, unit_price })).rejects.toThrow(BadRequestException);
    }
    await expect(validate({ ...b, currency:'$' })).rejects.toThrow(BadRequestException);
    await expect(validate(b)).resolves.toBeDefined();
  });
});

describe('分 PO 报价的审批保护', () => {
  const settings = (limit: number, usd: number) => ({
    getNumber: jest.fn(async key => key===APPROVAL_THRESHOLD_KEYS.ORDER ? limit : key==='approval.order.usd_required' ? usd : 0)
  });
  function service(limit: number, usd: number) {
    const orders = { findOne: jest.fn(async () => ({ ...order })), update: jest.fn(async () => ({affected:1})) };
    const matrices = { findOne: jest.fn(async () => ({matrix_data:matrix()})) };
    const svc = new OrderService(orders as any, matrices as any, null, null, null, null, null, null, settings(limit, usd) as any, null, null, null);
    return { svc, orders };
  }

  it.each([[2000,0,'CNY 3000'], [0,1,'美金订单']] as const)('下单时核对每种币种的阈值和美元审批 %s %s', async (limit, usd, reason) => {
    const {svc, orders} = service(limit, usd);
    await expect(svc.advanceStatus(8)).rejects.toThrow(reason);
    expect(orders.update).toHaveBeenCalledWith(expect.anything(), {approval_status:ApprovalStatus.PENDING});
  });
  it('不同币种不能相加判断是否超额', async () => {
    await expect(service(3500,0).svc.advanceStatus(8)).resolves.toMatchObject({status:OrderStatus.CONFIRMED});
  });
  it('已生成合同后只改其中一个 PO 的单价也需核对审批，不改材料与另一个 PO', async () => {
    const o = { ...order, status:OrderStatus.CONTRACTED };
    const db = { transaction: async cb => cb({
      findOne: async ent => ent === OrderMain ? o : { matrix_data:matrix() },
      query: async () => [{shipped:0, settlements:0}],
    }) };
    const svc = new OrderRevisionService(db as any, settings(0,1) as any);
    const change = matrix();
    change.pos[1].unit_price = 5;
    const preview = await svc.revise(o.id,{ base:revisionKey(o as OrderMain,matrix()), matrix:change },{id:1}) as any;
    expect(preview.approval).toBe(true);
    expect(preview.usage).toEqual([]);
    expect(preview.after.total_amount).toBeNull();
    expect(preview.after.matrix.pos).toMatchObject([a,{...b,unit_price:5}]);
  });
  it('旧的分配入口不能绕过金额审批在异币种间挪数量', async () => {
    const { svc } = service(0,0);
    const db = { transaction: async cb => cb({
      findOne: async ent => ent === OrderSizeMatrix ? { matrix_data:matrix() } : { ...order, status:OrderStatus.CONTRACTED },
    }) };
    Object.assign(svc, { dataSource:db });
    const change = matrix();
    change.rows[0].qtys = [200,100];
    await expect(svc.updatePoAllocation(order.id, change)).rejects.toThrow(/保存变更/);
  });
});

describe('草稿保存的其它入口', () => {
  function draft() {
    const current = { ...order, style_no:'S', approval_status:ApprovalStatus.APPROVED };
    const quotes = { findOne: async () => ({ id:1, status:'QUOTED', rmb_total:77, customer_id:8 }) };
    const saved = { order_id:order.id, matrix_data:matrix() };
    const manager = {
      findOne: async ent => ent === OrderMain ? current : ent === OrderSizeMatrix ? saved : quotes.findOne(),
      save: jest.fn(async (_ent, values) => values),
      create: (_ent, values) => values,
      delete: jest.fn(),
      find: async () => [],
    };
    const db = { transaction: async cb => cb(manager), query:async () => [] };
    const svc = new OrderService({ findOne:async () => ({ ...current }) } as any,
      null, null, null, quotes as any, {find:async () => []} as any, null,
      {next:async () => 'O-NEW'} as any, null, db as any, null, null);
    return {svc, manager, saved};
  }

  it('只改备注不会用表头价重算，刷新人民币报价也不会覆盖客户 PO', async () => {
    const {svc, saved} = draft();
    await expect(svc.update(order.id, { remark:'客户修改要求' })).resolves.toMatchObject({total_amount:null});
    await expect(svc.importFromQuote(order.id, 1)).resolves.toMatchObject({total_amount:null, unit_price:30});
    expect(saved.matrix_data).toEqual(matrix());
  });

  it('单独保存尺码表时改币种，重算同币金额并清除旧审批', async () => {
    const {svc, manager} = draft();
    const data = matrix();
    data.pos[1].currency = 'CNY';
    await svc.updateMatrix(order.id, data);
    expect(manager.save).toHaveBeenCalledWith(OrderMain,expect.objectContaining({
      total_amount:3802.46,approval_status:ApprovalStatus.NONE
    }));
  });

  it('复制时新草稿清空原 PO 号和不同报价，原单独立报价保留', async () => {
    const {svc,manager,saved} = draft();
    await expect(svc.copy(order.id,1)).resolves.toMatchObject({customer_po:null,total_amount:null,unit_price:null});
    const copy = manager.save.mock.calls.find(([entity]) => entity === OrderSizeMatrix)![1];
    expect(copy.matrix_data.pos.every(p => !p.po_no && !p.currency && p.unit_price == null)).toBe(true);
    expect(saved.matrix_data).toEqual(matrix());
  });
});
