import { ValidPoPricing, poPriceFields } from './order-po-pricing';
import { BadRequestException } from '@nestjs/common';
import { PickType } from '@nestjs/swagger';
import { IsArray, IsInt, IsObject, Validate, IsOptional, IsString, Length, ArrayUnique } from 'class-validator';
import { createHash } from 'node:crypto';
import { OrderMain } from './order-main.entity';
import { OrderMaterial } from './order-material.entity';
import { expandMaterialLines } from '../contract/material-lines';
import { calcPurchase, recalcFinalPurchase } from './purchase';
import { colorPiecesOf, matrixColorsOf, perColorRowErrors } from '@i9/types';
import { UpdateOrderDto } from './dto/update-order.dto';

export const fields = [
  'customer_po',
  'bds_order_no',
  'unit_price',
  'currency',
  'delivery_date',
  'factory_id',
  'remark',
  'att_artwork',
  'att_sizechart',
  'att_board',
  'att_packing',
  'att_filling',
  'att_po',
] as const;
export class ReviseOrderDto extends PickType(UpdateOrderDto, [...fields] as const) {
  @IsString() @Length(64, 64) base: string;
  @IsOptional() @IsObject() @Validate(ValidPoPricing) matrix?: Record<string, unknown>;
  @IsOptional() @IsString() @Length(64, 64) token?: string;
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) sync?: number[];
}

export const digest = (x: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(x, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      ),
    )
    .digest('hex');
export function snapshot(o: OrderMain, matrix: any) {
  return {
    ...(Object.fromEntries(fields.map((k) => [k, o[k] ?? null])) as Pick<OrderMain, (typeof fields)[number]>),
    qty_total: o.qty_total,
    total_amount: o.total_amount,
    matrix: matrix ?? null,
  };
}
export const revisionKey = (o: OrderMain, matrix: any) =>
  digest([o.id, o.company_id, o.status, o.settled_at, snapshot(o, matrix)]);

// 旧待审单未记录采购量来源。新增的 NULL 不算材料变化，明确改成自动/人工或重新算出的金额变化仍需复核。
export function revisionToken(view: unknown, contracts: unknown[], lines: unknown[], rows: OrderMaterial[]) {
  return digest([view, contracts, lines, rows.map(({ final_purchase_manual, ...rest }) =>
    final_purchase_manual == null ? rest : { ...rest, final_purchase_manual })]);
}

function text(value: any) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > 255) throw new BadRequestException('请检查尺码表中的文字和长度');
  return value.trim();
}
// 每个 PO 单独记录付款路径。订单表头币种是客人报价币种，不能据此推断我司收款币种。
export function poMeta(p:any) {
  const route=text(p?.payment_route);
  if (route && !['DIRECT','FEIWU','HAIQI','JINJIANG','DOMESTIC'].includes(route))
    throw new BadRequestException('请选择有效的 PO 收款方式');
  const bds=text(p?.bds_order_no);
  if (bds.length>100) throw new BadRequestException('BDS 订单号不能超过 100 字');
  return {...poPriceFields(p),...(route?{payment_route:route}:{}),...(bds?{bds_order_no:bds}:{})};
}
export function checkPoMeta(mx:any) {
  if(!Array.isArray(mx?.pos)) return;
  const seen = new Map<string,string>();
  for (const p of mx.pos) {
    const k=text(p?.po_no).toUpperCase();
    const meta=JSON.stringify(poMeta(p));
    if(k && seen.has(k) && seen.get(k)!==meta) throw new BadRequestException('同一 PO 的收款方式及 BDS 订单号须一致，单价、币种也须一致');
    if(k) seen.set(k,meta);
  }
}

export function normalizeMatrix(data: any) {
  if (!Array.isArray(data?.pos) || !data.pos.length || !Array.isArray(data.rows))
    throw new BadRequestException('请填写客户 PO 和尺码数量');
  checkPoMeta(data);
  const pos = data.pos.map((p: any) => ({
    ...poMeta(p),
    po_no: text(p?.po_no),
    destination: text(p?.destination),
    consignee: text(p?.consignee),
  }));
  let total = 0;
  const rows = data.rows.map((r: any, i: number) => {
    const qtys = r?.qtys;
    if (!Array.isArray(qtys) || qtys.length !== pos.length || qtys.some((n) => !Number.isSafeInteger(n) || n < 0))
      throw new BadRequestException('第' + (i + 1) + '行的数量须为非负整数，每列对应一个 PO');
    total += qtys.reduce((a, b) => a + b, 0);
    return { style_no: text(r.style_no), color: text(r.color), size: text(r.size), article: text(r.article), qtys };
  });
  if (total < 1 || total > 2147483647) throw new BadRequestException('修改数量时，请至少保留一件有效的尺码数量');
  return { matrix: { pos, rows }, total };
}

export function mix(rows: any[] = []) {
  const sums = new Map<string, number>();
  for (const r of rows) {
    const k = JSON.stringify([r.style_no || r.style || '', r.color || '', r.size || '']);
    const qty = (r.qtys ?? [r.qty]).reduce((s: number, n: any) => s + (Number(n) || 0), 0);
    if (qty) sums.set(k, (sums.get(k) ?? 0) + qty);
  }
  return Object.fromEntries(sums);
}

export function recalcMaterials(rows: OrderMaterial[], qty: number, matrix: any[]) {
  const errors = perColorRowErrors(
    rows.map((m) => ({ color: m.color ?? '', mode: m.split_mode ?? 'NONE' })),
    matrixColorsOf(matrix),
  );
  if (errors.length) throw new BadRequestException('材料第' + errors[0].rowNo + '行，' + errors[0].reason);
  return rows.map((m) => {
    const pieces = m.split_mode === 'PER_COLOR' ? colorPiecesOf(matrix, m.color ?? '') : qty;
    const calc = calcPurchase(
      pieces,
      +m.net_usage,
      +m.loss_rate,
      m.unit,
      m.round_up == null ? undefined : +m.round_up === 1,
    );
    // 只变尺码配比或别的颜色时，不能把本行已保存的历史小数重算为整数。
    // 旧材料缺少件数时，比较当前与原系统采购量。
    const unchanged = m.qty == null ? +m.total_purchase === calc.total : +m.qty === pieces;
    if (unchanged && m.total_purchase != null && +m.final_purchase > 0) {
      return {
        id: m.id, qty: pieces, total_purchase: +m.total_purchase, final_purchase: +m.final_purchase,
        final_purchase_manual: m.final_purchase_manual, budget: m.budget,
      };
    }
    const final = recalcFinalPurchase(m, calc.total);
    return {
      id: m.id,
      qty: pieces,
      total_purchase: calc.total,
      ...final,
      budget: +m.unit_price ? +(final.final_purchase * Number(m.unit_price)).toFixed(4) : null,
    };
  });
}

// 只按可追溯的材料行匹配，拆分方式变化、手工拆单和补料保留原合同。
export interface ImpactOptions {
  syncPrice?: boolean;
  onlyMaterialIds?: Set<string>;
  priceChangedIds?: Set<string>;
  supplierChangedIds?: Set<string>;
}

export function impact(
  c: any,
  lines: any[],
  materials: OrderMaterial[],
  rows: any[],
  oldQty: number,
  newQty: number,
  options?: ImpactOptions,
) {
  const changes: {
    id: number;
    name: string;
    before: number;
    after: number | null;
    unit: string;
    amount: number;
    priceBefore?: number;
    priceAfter?: number;
  }[] = [];
  let safe =
    !!lines.length && Number(c.protected) === 0 && !c.parent_id && ['DRAFT', 'PUSHED'].includes(c.portal_status);
  const suggestions: string[] = [];
  const record = (line: any, after: number | null, afterPrice?: number) => {
    const curPrice = Number(line.unit_price);
    const nextPrice = afterPrice !== undefined ? afterPrice : curPrice;
    const qtyChanged = after !== +line.qty;
    const priceChanged = !!options?.syncPrice && Math.abs(nextPrice - curPrice) > 1e-6;
    if (!qtyChanged && !priceChanged) return;
    if (after == null || after <= 0) safe = false;
    changes.push({
      id: +line.id,
      name: [line.item_name, line.color, line.size].filter(Boolean).join(' '),
      before: +line.qty,
      after,
      unit: line.unit || '',
      amount: +((after ?? +line.qty) * nextPrice).toFixed(4),
      ...(options?.syncPrice ? { priceBefore: curPrice, priceAfter: nextPrice } : {}),
    });
  };
  if (c.type === 'PROCESS') {
    if (options?.onlyMaterialIds || oldQty === newQty) return;
    if (lines.length === 1 && (!+lines[0].qty || +lines[0].qty === oldQty || +lines[0].qty === newQty))
      record(lines[0], newQty);
    else {
      safe = false;
      suggestions.push('加工数量请按本单 ' + newQty + ' 件核对');
    }
  } else {
    const bySource = new Map(materials.map((m) => [String(m.id), m]));
    for (const key of new Set(lines.map((l) => String(l.order_material_id)))) {
      const m = bySource.get(key);
      const group = lines.filter((l) => String(l.order_material_id) === key);
      if (!m) {
        safe = false;
        suggestions.push('含其他订单或缺少用料来源，请逐行核对');
        continue;
      }
      if (options?.onlyMaterialIds && !options.onlyMaterialIds.has(key)) continue;
      if (options?.supplierChangedIds?.has(key)) {
        safe = false;
        suggestions.push(
          m.item_name + ' 供应商已改为「' + (m.supplier || '未填') + '」，原合同签约工厂不变；如需换厂采购请复制行另建合同',
        );
      }
      const next = expandMaterialLines(m, rows, null, null);
      const dim = (l: any) => JSON.stringify([l.color || '', l.size || '']);
      const match = group.map((l) => next.filter((n) => dim(n) === dim(l)));
      if (
        group.length !== next.length ||
        new Set(group.map(dim)).size !== group.length ||
        match.some((a) => a.length !== 1) ||
        group.some((l) => l.item_name !== m.item_name || (l.unit || '') !== (m.unit || ''))
      ) {
        safe = false;
        suggestions.push(
          m.item_name +
            ' 新需求 ' +
            next.map((n) => [n.color, n.size, n.qty, n.unit].filter((x) => x != null).join(' ')).join('、'),
        );
        group.forEach((l) => record(l, null));
      } else {
        const wantPriceSync = !!options?.syncPrice && !!options?.priceChangedIds?.has(key);
        const nonCny = wantPriceSync && c.currency && String(c.currency).toUpperCase() !== 'CNY';
        if (nonCny) {
          safe = false;
          suggestions.push(m.item_name + ' 单价已变更，但合同币种为 ' + c.currency + '，请手工核对合同单价');
        }
        const canApplyPrice = wantPriceSync && !nonCny && m.unit_price != null && Number.isFinite(+m.unit_price) && +m.unit_price >= 0;
        group.forEach((l, i) => record(l, +match[i][0].qty, canApplyPrice ? +m.unit_price : undefined));
      }
    }
  }
  if (!changes.length && !suggestions.length) return;
  const total = +lines
    .reduce((s, l) => s + (changes.find((x) => x.id === +l.id)?.amount ?? Number(l.amount)), 0)
    .toFixed(4);
  return {
    id: +c.id,
    no: c.contract_no,
    currency: c.currency,
    status: c.portal_status,
    changes,
    suggestions: [...new Set(suggestions)],
    safe,
    total,
  };
}
