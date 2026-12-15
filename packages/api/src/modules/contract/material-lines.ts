import { OrderMaterial } from '../order/order-material.entity';
const INT_UNITS = ['个', '条', '只', '件', '粒', '套', '对', 'pcs', 'PCS', 'PC'];
// 分色/分码出行（设计稿 合同 A4 / 订单 v1.0）：材料按订单【尺码数量搭配】矩阵拆行——
// 分色→各颜色一行、分码→各尺码一行；某色(码)该料量 = 该色(码)件数 × 单件耗用 × (1+损耗率)，
// 无耗用数据时按件数占比分摊最终采购量；整数类单位向上取整。不拆分则单行(采购量含损耗)。
export function expandMaterialLines(
  om: OrderMaterial,
  matrixRows: any[],
  styleNo: string | null,
  deliveryDate: string | null,
): Array<Record<string, any>> {
  const base = {
    item_name: om.item_name,
    spec: [om.width, om.composition].filter(Boolean).join(' / ') || undefined,
    // 拉链三件套是合同快照的一部分：供应商合同按真实版式要各自成列印出来，
    // 拼进 spec 就没法单独排版了（2026-08-08 用户给的真实合同格式）
    puller: om.puller || undefined,
    zipper_teeth: om.zipper_teeth || undefined,
    code_band: om.code_band || undefined,
    unit: om.unit,
    unit_price: +om.unit_price || 0,
    style_no: styleNo || undefined,
    delivery_date: deliveryDate || undefined,
    // 行级溯源：一条订单材料可能分色/分码展开成多条合同行，它们都指回同一条订单材料，
    // 订单编辑页据此精确标出「这一行已生成合同」（用户反馈 2026-08-03）
    order_material_id: om.id,
  };
  const mode = om.split_mode;
  // 按色单行（#122）：这一行本来就只代表一个颜色，量已按该色件数算好——原样成一行，
  // 颜色就是行上选的矩阵颜色；不同供应商由外层按供应商分单，自然落到不同合同
  // 颜色不在矩阵里的按色单行在进入这里之前就被 assertPerColorRowsValid 拦下（B055 同类），不会带出 qty 0 的行
  if (mode === 'PER_COLOR') {
    return [{
      ...base,
      color: om.color || undefined,
      qty: (+om.final_purchase! > 0 ? +om.final_purchase! : +om.total_purchase!) || 0,
      qty_source: '采购量·按色单行',
    }];
  }
  // BY_BOTH = 颜色×尺码同时拆（用户反馈 2026-08-07 King：「材料拆分有的要按颜色按尺码都分」）。
  // 【为什么叫 BY_BOTH 不叫 BY_COLOR_SIZE】split_mode 是 VARCHAR(10)，BY_COLOR_SIZE 有 13 个字符，
  // 插进去就是 Data too long → 保存订单必 500。这正是 CLAUDE.md 里记着的「组合值超列宽」那一类，
  // 用 7 个字符的 BY_BOTH 规避，不动表结构。**要改名先看列宽。**
  if ((mode === 'BY_COLOR' || mode === 'BY_SIZE' || mode === 'BY_BOTH') && matrixRows?.length) {
    const keyOf = (r: any): { key: string; color: string; size: string } => {
      const color = String(r?.color ?? '').trim();
      const size = String(r?.size ?? '').trim();
      if (mode === 'BY_COLOR') return { key: color, color, size: '' };
      if (mode === 'BY_SIZE') return { key: size, color: '', size };
      // 颜色与尺码都要有才成组，缺一个就说明这行矩阵数据不完整，跳过比拼出"黑色|"这种空维度好
      // 【别用 `${color} ${size}` 这类拼串】颜色里本来就带空格（导入的色号形如
      // 「10 White 增白色」），拼出来会有歧义；更别用不可见分隔符——曾误写成裸 NUL 字节，
      // 结果整个文件被 git/grep 判成二进制、diff 和搜索全废。JSON 化最稳且仍是纯文本。
      return { key: color && size ? JSON.stringify([color, size]) : '', color, size };
    };
    const groups = new Map<string, number>();
    const dims = new Map<string, { color: string; size: string }>();
    for (const r of matrixRows) {
      const { key, color, size } = keyOf(r);
      // 新矩阵结构 qtys=各PO数量数组；旧平铺行 qty 单值
      const qty = Array.isArray(r?.qtys)
        ? r.qtys.reduce((s: number, n: any) => s + (+n || 0), 0)
        : +r?.qty || 0;
      if (!key || !qty) continue;
      groups.set(key, (groups.get(key) ?? 0) + qty);
      if (!dims.has(key)) dims.set(key, { color, size });
    }
    if (groups.size) {
      const per = +om.net_usage || 0;
      const loss = 1 + (+om.loss_rate || 0) / 100;
      const totalGroupQty = [...groups.values()].reduce((a, b) => a + b, 0);
      // 【0 不是有效值】生产 543/800 行 final_purchase 存的是 0 而非 NULL，?? 跳不过 0——
      // 视 0 为「未微调」退到 total_purchase（与 updateMatrix 里 wasAuto 的语义一致）
      const fallbackBase = (+om.final_purchase! > 0 ? +om.final_purchase! : +om.total_purchase!) || 0;
      const round = om.round_up === 1
        || (om.round_up == null && INT_UNITS.includes(om.unit ?? ''));
      // B032【DECISION 不改算量，只把口径写清楚】per>0 时按「矩阵组数×单件耗用×损耗」算，
      // 业务人工调过的最终采购量（final_purchase）在这条路上是**不参与**的——同一张单于是出现两种口径
      // （NONE/PER_COLOR 行用 final_purchase）。改算量要老板拍板，这里先让合同上看得出来这行没用微调量。
      const ignoredManualQty = per > 0 && +om.final_purchase! > 0;
      const tag = (s: string) => (ignoredManualQty ? `${s}(未用微调量)` : s); // qty_source 是 varchar(20)，最长 15 字
      return [...groups].map(([key, groupQty]) => {
        let qty = per > 0
          ? groupQty * per * loss
          : (totalGroupQty ? (fallbackBase * groupQty) / totalGroupQty : 0);
        // B050 同类：整数单位先抹掉浮点尾差再进一（300×0.07 = 21.000000000000004，直接 ceil 会多买 1 个）；
        // 与订单侧 calcPurchase 同样取 8 位，否则两边算出的数对不上
        qty = round ? Math.ceil(+qty.toFixed(8)) : +qty.toFixed(2);
        const d = dims.get(key) ?? { color: '', size: '' };
        // 各码尺寸（拉链/织带按码不同尺寸）：size 列写 S(50) 直观带出，工厂按码裁料。
        // BY_BOTH 时按尺码维度取（size_specs 本就是按尺码建的表）
        const sizeKey = mode === 'BY_COLOR' ? '' : (mode === 'BY_SIZE' ? key : d.size);
        const spec = sizeKey ? (om.size_specs?.[sizeKey] || '').trim() : '';
        return {
          ...base,
          color: mode === 'BY_SIZE' ? (om.color || undefined) : (d.color || key),
          size: sizeKey ? (spec ? `${sizeKey}(${spec})` : sizeKey) : undefined,
          qty,
          qty_source: tag(mode === 'BY_COLOR' ? '采购量·分色'
            : (mode === 'BY_SIZE' ? '采购量·分码' : '采购量·分色分码')),
        };
      });
    }
  }
  // 标了拆分却走到这里 = 矩阵没分出组（缺矩阵/维度不全），整单一行兜底。
  // qty_source 必须留痕区分——否则「按整单计的兜底」和「本来就不拆」在合同上长得一模一样，
  // 业务看不出这行其实没拆成（#120 审计：无声降级是比报错更糟的失败方式）
  const degraded = mode === 'BY_COLOR' || mode === 'BY_SIZE' || mode === 'BY_BOTH';
  return [{
    ...base,
    color: om.color || undefined,
    qty: (+om.final_purchase! > 0 ? +om.final_purchase! : +om.total_purchase!) || 0,
    qty_source: degraded ? '采购量含损耗·矩阵未分组' : '采购量含损耗',
  }];
}
