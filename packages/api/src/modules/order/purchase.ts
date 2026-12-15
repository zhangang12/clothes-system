// 整数类材料（离散单位 个/条/件/套/对 等）：损耗后向上取整、保留整数（订单设计稿 E5/Q43）
const INT_UNITS = ['个', '条', '只', '件', '粒', '套', '对', 'pcs', 'PCS', 'PC'];

// 采购量 = 大货总数 × 单件耗用 × (1 + 损耗%)；roundUp 显式覆盖单位判断（行内手动取整，Q43）
export function calcPurchase(qtyTotal = 0, netUsage = 0, lossRate = 0, unit?: string, roundUp?: boolean) {
  const perUnit = netUsage * (1 + lossRate / 100);
  let total = qtyTotal * perUnit;
  const shouldRound = roundUp !== undefined ? roundUp : !!(unit && INT_UNITS.includes(unit));
  // B050：先抹掉浮点噪声再取整。300×0.07 在 IEEE754 里是 21.000000000000004，直接 ceil 得 22——
  // 个/条/套类材料每命中一次多买 1 个。输入最多 4 位小数（耗用）×4 位小数（1+损耗%），真值至多 8 位小数，
  // 按 8 位四舍五入后再 ceil 对合法输入是精确的，只吃掉 1e-12 量级的噪声。
  total = shouldRound ? Math.ceil(+total.toFixed(8)) : +total.toFixed(4);
  return { perUnit: +perUnit.toFixed(4), total };
}
