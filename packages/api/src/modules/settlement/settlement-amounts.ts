import type { Settlement } from './settlement.entity';
import type { SettlementReceipt } from './settlement-receipt.entity';

const r4 = (n: number) => +Number(n).toFixed(4);
const r2 = (n: number) => +Number(n).toFixed(2);

interface DerivedInput {
  goodsAmountTax: number; // 总货款含税
  goodsAmountExtax: number; // 总货款不含税
  shippedQty: number; // 出货件数（来自船务）
  invoiceAmountUsd: number; // 发票金额 USD
  settleAmount: number; // 结算金额 RMB（逐笔收汇×各自汇率求和，或收汇×结算汇率）
  periodFeeTotal: number; // 期间费用合计（运杂+快邮+打样+其它）
  taxRefund: number; // 出口退税
  financeFeeRate: number; // 财务及管理费率%（系统参数，缺省7）
}

// 结算派生量：结算金额→毛利→财务费→净利→成本单价→保本汇率（设计稿逐式）
function calcDerived(i: DerivedInput) {
  const costPerUnitTax = i.shippedQty > 0 ? r4(i.goodsAmountTax / i.shippedQty) : undefined; // 成本单价含税
  const costPerUnitExtax = i.shippedQty > 0 ? r4(i.goodsAmountExtax / i.shippedQty) : undefined; // 成本单价不含税
  const usdUnitPrice = i.shippedQty > 0 ? r4(i.invoiceAmountUsd / i.shippedQty) : undefined; // 美金单价 = 发票金额÷出货件数
  const grossProfit = r4(i.settleAmount - i.goodsAmountExtax); // 毛利 = 结算金额 − 总货款不含税
  const grossMargin = i.settleAmount > 0 ? r2((grossProfit / i.settleAmount) * 100) : undefined;
  const financeFee = r4(i.settleAmount * i.financeFeeRate / 100); // 财务及管理费 = 结算金额×费率
  const netProfitExRefund = r4(grossProfit - i.periodFeeTotal - financeFee); // 净利(不含退税) = 毛利 − 期间费用 − 财务费
  const netProfit = r4(netProfitExRefund + i.taxRefund); // 净利(含退税) = 净利 + 出口退税
  const breakevenRateTax =
    usdUnitPrice && usdUnitPrice > 0 && costPerUnitTax != null ? r4(costPerUnitTax / usdUnitPrice) : undefined; // 保本汇率(含税)
  const breakevenRateExtax =
    usdUnitPrice && usdUnitPrice > 0 && costPerUnitExtax != null ? r4(costPerUnitExtax / usdUnitPrice) : undefined; // 保本汇率(不含税)
  return {
    costPerUnitTax,
    costPerUnitExtax,
    usdUnitPrice,
    grossProfit,
    grossMargin,
    financeFee,
    netProfitExRefund,
    netProfit,
    breakevenRateTax,
    breakevenRateExtax,
  };
}

// 用 settlement 现存财务录入 + 货款重算所有派生量并写回实体（不落库）。
// receipts 给定且非空时：收汇总额=逐笔累计；各笔均带汇率则结算金额=Σ(金额×汇率)、
// 头上汇率写回加权平均（结算Q2/Q13 多汇率链）；否则结算金额=收汇×结算汇率。
// 必填闸门（结算稿C/E）：收汇与汇率齐备(结算金额>0)才出毛利/净利，防缺值按0出误导性负毛利。
export function applyDerived(
  settlement: Settlement,
  goodsAmountTax: number,
  goodsAmountExtax: number,
  receipts: SettlementReceipt[] | undefined,
  financeFeeRate: number,
) {
  let settleAmount: number | null = null;
  if (receipts && receipts.length) {
    settlement.receipt_usd = r4(receipts.reduce((s, rc) => s + +rc.amount, 0));
    if (receipts.every((rc) => rc.exchange_rate != null && +rc.exchange_rate > 0)) {
      settleAmount = r4(receipts.reduce((s, rc) => s + +rc.amount * +(rc.exchange_rate as any), 0));
      if (+settlement.receipt_usd > 0) settlement.exchange_rate = r4(settleAmount / +settlement.receipt_usd);
    }
  }
  const receiptUsd = +(settlement.receipt_usd ?? 0);
  const conversion = settlement.cross_options?.conversion;
  // 保存逐笔折算结果。展示汇率只有四位小数，反乘会造成差额。
  if (conversion && !receipts?.length && conversion.usd === receiptUsd && conversion.rate === Number(settlement.exchange_rate)) {
    settleAmount = conversion.cny;
  }
  if (settleAmount == null) settleAmount = r4(receiptUsd * +(settlement.exchange_rate ?? 0));

  // 内销收款已是人民币，不换算汇率，也不增加银行收汇。混合订单必须保留自营款的收汇校验。
  const local = settlement.cross_options?.domestic;
  const exportReady = receiptUsd > 0 && settleAmount > 0;
  if (local) {
    const overseas = local.mixed && !local.issue ? settleAmount : 0;
    settleAmount = r4(overseas + local.amount_cny);
  }

  const periodFeeTotal =
    +(settlement.freight_fee ?? 0) + +(settlement.express_fee ?? 0) + +(settlement.sample_fee ?? 0) + +(settlement.other_fee ?? 0);
  const d = calcDerived({
    goodsAmountTax,
    goodsAmountExtax,
    shippedQty: settlement.shipped_qty ?? 0,
    invoiceAmountUsd: +(settlement.invoice_amount_usd ?? 0),
    settleAmount,
    periodFeeTotal,
    taxRefund: +(settlement.tax_refund ?? 0),
    financeFeeRate,
  });
  const ready = local
    ? !local.issue && local.complete && (local.mixed ? exportReady : !receiptUsd) && local.amount_cny > 0
    : exportReady;
  settlement.profit_ready = ready ? 1 : 0;
  settlement.goods_amount_tax = goodsAmountTax;
  settlement.goods_amount_extax = goodsAmountExtax;
  settlement.cost_per_unit_tax = d.costPerUnitTax;
  settlement.cost_per_unit_extax = d.costPerUnitExtax;
  settlement.usd_unit_price = d.usdUnitPrice;
  settlement.settle_amount = settleAmount;
  settlement.finance_fee = ready ? d.financeFee : 0;
  settlement.gross_profit = ready ? d.grossProfit : 0;
  settlement.gross_margin = ready ? d.grossMargin : undefined;
  settlement.breakeven_rate_tax = d.breakevenRateTax;
  settlement.breakeven_rate_extax = d.breakevenRateExtax;
  settlement.net_profit = ready ? d.netProfit : 0;
  settlement.net_profit_ex_refund = ready ? d.netProfitExRefund : 0;
  // 兼容旧列语义：revenue=结算金额, total_cost=总货款含税, cost_per_unit=不含税成本单价
  settlement.revenue = settleAmount;
  settlement.total_cost = goodsAmountTax;
  settlement.cost_per_unit = d.costPerUnitExtax;
}
