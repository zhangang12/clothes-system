import { BadRequestException } from '@nestjs/common';
import { ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';
import { key, OrderHeader, orderLines, PoPrice, PoTotal, poTotals, priceUnits, readMatrix } from './order-po-lines';

const limit = 1e11; // DECIMAL(15,4)
const hasPrice = (p: PoPrice) => p?.currency !== undefined || p?.unit_price !== undefined;
export const hasPoPrices = (data: unknown) => {
  const pos = readMatrix(data).pos;
  return Array.isArray(pos) && pos.some(hasPrice);
};

const invalidPrice = '请为每个 PO 填写三位字母币种，单价须为非负数且最多四位小数';
function validPrice(p: PoPrice) {
  if (!hasPrice(p)) return true;
  const value = p.unit_price;
  return typeof p.currency === 'string' && /^[a-z]{3}$/i.test(p.currency.trim())
    && (value === null || (Number.isFinite(value) && value >= 0 && value < limit && priceUnits(value) / 10000 === value));
}

// 矩阵历史格式不止一种，只额外验证新增的分列报价，旧单仍可按原结构保存。
@ValidatorConstraint({ name: 'poPricing', async: false })
export class ValidPoPricing implements ValidatorConstraintInterface {
  validate(value: unknown) {
    const pos = readMatrix(value).pos;
    return pos === undefined || (Array.isArray(pos) && pos.every(validPrice));
  }
  defaultMessage() { return invalidPrice; }
}

export function poPriceFields(p: PoPrice): PoPrice {
  if (!validPrice(p)) throw new BadRequestException(invalidPrice);
  return hasPrice(p) ? { currency: key(p.currency), unit_price: p.unit_price } : {};
}

interface Original {
  order: OrderHeader;
  matrix: unknown;
  input?: { pos?: { original_po_no?: string }[] };
}

// 先按原 PO 保留价格，再按此次明确提交的列更新。兼容旧客户端只改数量/更正 PO、未传入单价的请求。
export function orderPricing(order: OrderHeader, data: unknown, original?: Original) {
  const matrix = readMatrix(data);
  let currency = order.currency || 'USD';
  let unit_price = order.unit_price;
  let total_amount: number | null = unit_price && order.qty_total ? priceUnits(unit_price) * order.qty_total / 10000 : null;
  if (hasPoPrices(matrix) || hasPoPrices(original?.matrix)) {
    const pos = matrix.pos;
    if (!Array.isArray(pos) || !pos.length)
      throw new BadRequestException('订单已有分 PO 报价，请保留 PO 明细后再保存');
    const prior = original ? orderLines(original.order, original.matrix) : [];
    const pricedBefore = hasPoPrices(original?.matrix);
    const previous = new Map(prior.map(p => [key(p.po_no), p]));
    // 旧页面只提交表头价格时，单个 PO 可以确定修改对象。多个 PO 必须指明所改列。
    const headerOnly = pricedBefore && !original.input && (
      key(order.currency) !== key(original.order.currency) ||
      (order.unit_price == null) !== (original.order.unit_price == null) ||
      Number(order.unit_price ?? 0) !== Number(original.order.unit_price ?? 0)
    );
    if (headerOnly && prior.length !== 1) throw new BadRequestException('请在尺码数量表中逐列修改 PO 单价和币种');
    const checked = new Map<string, PoPrice>();
    for (const [index, p] of pos.entries()) {
      const po = key(p.po_no);
      const from = key(original?.input?.pos?.[index]?.original_po_no) || po;
      const old = previous.get(from) ?? (prior.length === 1 && pos.length === 1 ? prior[0] : null);
      if (headerOnly) {
        Object.assign(p, { currency, unit_price: unit_price == null ? null : Number(unit_price) });
      } else if (!hasPrice(p)) {
        if (!old && pricedBefore && prior.length > 1)
          throw new BadRequestException('请为新增或更名的 PO 指定币种和单价');
        Object.assign(p, old ? { currency: old.currency, unit_price: old.unit_price }
          : { currency, unit_price: unit_price == null ? null : Number(unit_price) });
      }
      const price = poPriceFields(p);
      const same = checked.get(po);
      if (same && (same.currency !== price.currency || same.unit_price !== price.unit_price))
        throw new BadRequestException('同一 PO 拆成多列时，单价、币种须一致');
      Object.assign(p, price);
      checked.set(po, price);
    }

    const unique = new Set([...checked.values()].map(p => p.currency + '/' + p.unit_price));
    if (unique.size > 1 && checked.has('')) throw new BadRequestException('不同报价请分别填写 PO 号');
    const lines = orderLines(order, matrix);
    if (unique.size > 1 && lines.some(l => l.order_qty == null))
      throw new BadRequestException('请核对各 PO 数量，合计须与订单总件数一致');
    const totals = poTotals(lines, order);
    const known = totals.some(t => t.amount == null) ? poTotals(lines.filter(l => l.unit_price != null)) : totals;
    if (known.some(t => t.amount >= limit)) throw new BadRequestException('订单金额超出范围');
    // 同价旧字段可直接使用。异价时表头只留默认值，异币不提供无意义的整单合计。
    if (unique.size === 1) unit_price = lines[0].unit_price;
    if (totals.length === 1) currency = totals[0].currency;
    else if (unique.size === 1) currency = lines[0].currency;
    total_amount = totals.length === 1 && order.qty_total ? totals[0].amount : null;
  }
  if (total_amount >= limit || unit_price >= limit) throw new BadRequestException('订单金额超出范围');
  return { currency, unit_price, total_amount };
}

// 每一档单价分别计件。仅改 PO 编号、目的地或同价 PO 之间调拨数量时不改变金额审批口径。
function priceDistribution(lines: ReturnType<typeof orderLines>): string {
  const groups = new Map<string, number>();
  for (const line of lines) {
    const k = [line.currency, line.unit_price].join('/');
    groups.set(k, (groups.get(k) ?? 0) + (line.order_qty ?? 0));
  }
  return JSON.stringify([...groups].sort());
}

// 同时比较同一个 PO 修改前后的报价，避免两列等量 PO 互换价格时遗漏审批。
export function poPricingChanged(before: OrderHeader, old: unknown, after: OrderHeader, matrix: unknown) {
  const previous = orderLines(before, old);
  const lines = orderLines(after, matrix);
  if (priceDistribution(previous) !== priceDistribution(lines)) return true;
  const prices = new Map(previous.map(p => [key(p.po_no), p]));
  return lines.some(p => {
    const was = prices.get(key(p.po_no));
    return was && (was.currency !== p.currency || was.unit_price !== p.unit_price);
  });
}

// 不同币种不相加。分别检查各币种的已知金额，未定价的列不能掩盖其他列的审批要求。
export function approvalAmounts(order: OrderHeader & { total_amount?: number }, matrix: unknown): PoTotal[] {
  if (!hasPoPrices(matrix)) return [{ currency: key(order.currency), amount: Number(order.total_amount) }];
  const lines = orderLines(order, matrix);
  const known = poTotals(lines.filter(l => l.unit_price != null));
  return poTotals(lines, order).map(t => ({
    currency: t.currency,
    amount: t.amount ?? known.find(x => x.currency === t.currency)?.amount ?? null,
  }));
}
