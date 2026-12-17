import { BadRequestException } from '@nestjs/common';
import type { CreateOrderMaterialDto } from './dto/create-order.dto';
import type { OrderMaterial } from './order-material.entity';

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

// 系统采购量仍按单位和取整开关计算。只有自动的「最终采购量」才默认进一。
function automatic(total: number, roundUp?: number) {
  return { final_purchase: roundUp === 0 ? total : Math.ceil(total), final_purchase_manual: 0 };
}

function manual(value: number) {
  if (!(value > 0)) throw new BadRequestException('手填最终采购量须大于 0，清空时请改为自动计算');
  return { final_purchase: value, final_purchase_manual: 1 };
}

// 两个数均为 DECIMAL(15,4)，比较实际存值。不能把「刚好等于进一后的整数」当作历史自动量。
function wasManual(row: OrderMaterial) {
  if (!(Number(row.final_purchase) > 0)) return false;
  return row.final_purchase_manual == null
    ? Number(row.final_purchase) !== Number(row.total_purchase)
    : Number(row.final_purchase_manual) === 1;
}

export function resolveFinalPurchase(input: CreateOrderMaterialDto, prev: OrderMaterial | undefined, total: number) {
  const value = Number(input.final_purchase);
  if (input.final_purchase_manual === 1) return manual(value);
  if (input.final_purchase_manual === 0 || !(value > 0)) return automatic(total, input.round_up);

  // 老客户端整行回传。改过数字就按人工量保存；拆分或颜色变化时不沿用原来的整单量。
  if (!prev || value !== Number(prev.final_purchase)) return manual(value);
  if ((input.split_mode ?? 'NONE') !== (prev.split_mode ?? 'NONE') || (input.color ?? '') !== (prev.color ?? ''))
    return automatic(total, input.round_up);
  if (wasManual(prev)) return manual(value);
  if (prev.final_purchase_manual == null && total === Number(prev.total_purchase) &&
      (input.round_up ?? null) === (prev.round_up ?? null))
    return { final_purchase: value, final_purchase_manual: null };
  return automatic(total, input.round_up);
}

// 数量变更只重算自动量。明确手填的量即使刚好与系统值相等，也不能丢失来源。
export function recalcFinalPurchase(row: OrderMaterial, total: number) {
  return wasManual(row) ? manual(Number(row.final_purchase)) : automatic(total, row.round_up);
}
