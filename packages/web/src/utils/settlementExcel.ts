// 结算导出 Excel —— 结算是毛利核算单据，导出分四块：基本信息 / 成本核算 / 财务收汇·毛利对比 /
// 成本明细行 + 收汇记录两张子表。BOM、转义、排版、落盘全部收在 docExcel 公共层，这里只声明区块结构。
// 枚举一律导中文标签（口径对齐 SettlementListView.vue 的详情弹框），不导裸枚举值——
// 财务拿到的是核算表不是数据库导出，`DRAFT`/`PAID` 这种值到了表里没人认。

import { exportDocExcel, d10, n2, n4, sum, sensitiveMark, type Block } from './docExcel';

const STATUS: Record<string, string> = { DRAFT: '结算草稿', CONFIRMED: '结算已确认' };
const REFUND: Record<string, string> = { ESTIMATED: '预估', PARTIAL: '部分到账', RECEIVED: '已到账', NOT_APPLICABLE: '无需退税' };
const PAY_STATUS: Record<string, string> = { PAID: '已付·计入', CONFIRMED: '未付·不计入' };
const COST_SRC: Record<string, string> = { AUTO: '对账汇总快照', MANUAL: '手工行' };
const RECEIPT_SRC: Record<string, string> = { MANUAL: '手录', INVOICE: '发票同步' };

/** 枚举 → 中文；未收录的值原样带出，导出不吞数据 */
const lab = (map: Record<string, string>, v: unknown): string => {
  const k = String(v ?? '');
  return map[k] ?? k;
};

/** tinyint 标志位 → 中文 */
const yn = (v: unknown, y = '是', n = '否'): string => (Number(v) ? y : n);

export function exportSettlementExcel(detail: any): void {
  const costs: any[] = detail.costs ?? [];
  const receipts: any[] = detail.receipts ?? [];
  const domestic=detail.cross_options?.domestic;
  const domesticReceipts:any[]=detail.domestic_receipts??[];
  const pending=domestic?'待核对收款':'待补收汇/汇率';
  const no = String(detail.settlement_no ?? '');
  const isCross = detail.settlement_scope === 'CROSS_COMPANY';
  const exportCompanyLabel = detail.export_company_short_name || detail.export_company_name || '';
  const costCompanyLabel = detail.cost_company_short_name || detail.cost_company_name || '';

  // profit_ready=0 表示收汇/汇率未齐，后端明确「缺值不出误导性负毛利」；详情弹框同样不展示裸数。
  // 导出跟随同一口径：这不是脱敏（全量导出不脱敏），是不让不可信的负毛利落进核算表被当真。
  const ready = !!Number(detail.profit_ready ?? 0);
  const p = (v: unknown): string => (ready ? n2(v) : pending);
  const isLoss = ready && Number(detail.net_profit) < 0;

  const periodFee = ['freight_fee', 'express_fee', 'sample_fee', 'other_fee']
    .reduce((s, k) => s + (Number(detail[k]) || 0), 0);

  const blocks: Block[] = [
    {
      kind: 'kv',
      title: '基本信息',
      pairs: [
        ['结算单编号', no],
        ['结算模式', isCross ? '跨公司合并' : '单主体'],
        ['出口主体', isCross ? exportCompanyLabel : '—'],
        ['成本主体', isCross ? costCompanyLabel : '—'],
        ['双主体来源标签', isCross ? `[${exportCompanyLabel}] 出口收入退税 / [${costCompanyLabel}] 面辅料·加工成本（内部往来已剔除）` : '—'],
        ['结算进度', lab(STATUS, detail.status)],
        ['订单货款', detail.collection_status], ['银行结汇', detail.conversion_status],
        ['订单ID', detail.order_id],
        ['原订单号', detail.order_no || '—'],
        ['订单主体', isCross ? (detail.linked_order ? costCompanyLabel : exportCompanyLabel) : '—'],
        ['出货批次', detail.shipment_ids || '全量累计'],
        ['款号', detail.style_no],
        ['品名', detail.style_name],
        ['中间商客户', detail.customer_name],
        ['币种', detail.currency],
        ['订单数量', detail.order_qty],
        ['出货件数', detail.shipped_qty],
        ['结算汇率', n4(detail.exchange_rate)],
        ['利润测算条件', ready ? '可测算' : pending],
        ['是否亏损', ready ? (isLoss ? '是（亏损）' : '否') : '—（'+pending+'）'],
        ['待重算', yn(detail.needs_recalc)],
        ['建单日期', d10(detail.created_at)],
        ['确认时间', d10(detail.confirmed_at)],
        ['备注', detail.description],
      ],
    },
    {
      kind: 'kv',
      title: '成本核算（对账付款汇总）',
      pairs: [
        ['总货款(含税)', n2(detail.goods_amount_tax ?? detail.total_cost)],
        ['总货款(不含税)', n2(detail.goods_amount_extax)],
        ['成本单价(含税)', n4(detail.cost_per_unit_tax)],
        ['成本单价(不含税)', n4(detail.cost_per_unit_extax ?? detail.cost_per_unit)],
        ['未付·不计入(含税)', n2(detail.unpaid_goods_tax)],
        ['已确认未付笔数', detail.unpaid_count],
      ],
    },
    {
      kind: 'kv',
      title: '财务收汇 · 毛利对比',
      pairs: [
        ['发票金额$', n2(detail.invoice_amount_usd)],
        ['实际收汇$', n2(detail.receipt_usd)],
        ['美金单价', n4(detail.usd_unit_price)],
        ['结算金额¥', n2(detail.settle_amount ?? detail.revenue)],
        ['其中内销实收（元）', domestic ? n2(domestic.amount_cny) : '—'],
        ['毛利', p(detail.gross_profit)],
        ['毛利率', ready && detail.gross_margin != null ? `${n2(detail.gross_margin)}%` : '—'],
        ['财务及管理费', n2(detail.finance_fee)],
        ['期间费用合计', n2(periodFee)],
        // 期间费用四项分列：合计对不上时财务要能一眼看出是哪一项填错
        ['运杂费', n2(detail.freight_fee)],
        ['快邮费', n2(detail.express_fee)],
        ['打样费', n2(detail.sample_fee)],
        ['其它费用', n2(detail.other_fee)],
        ['预估退税', n2(detail.estimated_refund)], ['实到退税', n2(detail.actual_refund)],
        ['退税状态', domestic && !domestic.mixed ? '已含在内销货款中' : lab(REFUND, detail.refund_status)],
        ['保本汇率(含税)', n4(detail.breakeven_rate_tax)],
        ['保本汇率(不含税)', n4(detail.breakeven_rate_extax)],
        ['测算净利（含预估退税）', n2(detail.estimated_profit)],
        ['最终净利（含实到退税）', detail.final_profit == null ? '待财务核定' : n2(detail.final_profit)],
        ['净利(不含退税)', p(detail.net_profit_ex_refund)],
        ['合并含退税净利', p(detail.consolidated_net_profit ?? detail.net_profit)],
      ],
    },
  ];

  const materials = detail.material_costs;
  if (materials) {
    const pending = !materials.shipped ? '待出货' : materials.incomplete ? '待核对' : '';
    blocks.push({
      kind: 'kv', title: '按款材料成本（当前来源单据，同客户同款全部出货）', pairs: [
        ['订单数', materials.order_count], ['实际出货件数', materials.shipped],
        ['已归属对账材料额（元）', n2(materials.confirmed)], ['预计材料额（元）', n2(materials.estimated) || pending],
        ['已确认单件（元/件）', n4(materials.confirmed_per_piece) || pending],
        ['预计单件（元/件）', n4(materials.estimated_per_piece) || pending],
        ['资料状态', materials.incomplete ? '含待分配明细，已确认金额仅列可归属部分' : '已归集'],
      ],
    }, {
      kind: 'table', title: '订单用料与来源单据（人民币）',
      head: ['订单号','材料','部位','颜色','供应商','进度','已签合同额','确认对账额','预计额','可归属实付','合同号','对账单号'],
      rows: materials.rows.map((r: any) => [r.order_no,r.name,r.part,r.color,r.supplier,r.status,n2(r.contract_amount),
        n2(r.confirmed_amount),n2(r.estimated_amount),n2(r.paid_amount),r.contracts.join('、'),r.statements.join('、')]),
    });
    if (materials.references.length) blocks.push({
      kind:'table',title:'费用、扣款及待分配来源（不计入上述材料单价）',
      head:['类别','来源单号','说明','币种','来源金额'],
      rows:materials.references.map((r:any) => [r.kind,r.doc,r.description,r.currency,n2(r.amount)]),
    });
  }

  if (costs.length) {
    blocks.push({
      kind: 'table',
      title: isCross ? '成本明细行（双主体来源·含税）' : '成本明细行（对账付款汇总·含税）',
      head: ['#', '主体', '费用名称', '供应商', '来源', '对账单号', '实发数', '单价', '金额', '发票', '税率%', '付款状态', '是否计入'],
      rows: costs.map((c, i) => [
        i + 1,
        c.source_company_short_name || c.source_company_name || (isCross ? exportCompanyLabel : ''),
        c.cost_name,
        c.supplier_name,
        lab(COST_SRC, c.source),
        c.reconcile_no,
        c.qty != null ? +c.qty : '',
        n4(c.unit_price),
        n2(c.amount), // 允许负数：退运/索赔冲减行
        yn(c.has_invoice, '有票', '无票'),
        c.tax_rate != null ? +c.tax_rate : '',
        c.pay_status ? lab(PAY_STATUS, c.pay_status) : '手工行',
        yn(c.included, '计入', '不计入'),
      ]),
      // 「金额」列合计是全部行（含负数冲减、含未付不计入行）的如实合计；
      // 与上方总货款对齐的口径另给一格「计入总货款」，只累计 included=1 的行。
      foot: [
        '合计', '', '', '', '', '', '', '',
        n2(sum(costs, (c) => c.amount)),
        '', '',
        '计入总货款',
        n2(sum(costs.filter((c) => Number(c.included) === 1), (c) => c.amount)),
      ],
    });
  }

  if (isCross) {
    const internalRows: any[] = detail.cross_company?.internal_transactions ?? [];
    if (internalRows.length) {
      const kindLabel: Record<string, string> = {
        CONTRACT: '合同', RECONCILIATION: '对账', PAYMENT: '付款', EXTERNAL_FEE: '外部费用', TAX_INVOICE: '退税专票',
      };
      blocks.push({
        kind: 'table',
        title: '内部往来抵消（集团内部购销/付款/专票，不计入合并成本）',
        head: ['类型', '单号', '主体', '事项', '金额', '说明'],
        rows: internalRows.map((row: any) => [
          kindLabel[row.kind] ?? row.kind,
          row.doc_no,
          row.source_company_short_name || row.source_company_name || '',
          row.title,
          n2(row.amount),
          row.reason || '内部往来·不计成本',
        ]),
      });
    }
    const taxInvoices: any[] = detail.cross_company?.tax_invoices ?? [];
    if (taxInvoices.length) {
      blocks.push({
        kind: 'table',
        title: '退税专票核验（含内部往来专票，仅供退税核验不计成本）',
        head: ['发票号', '合同号', '主体', '销方 → 购方', '价税合计', '应退税额', '状态', '内部往来'],
        rows: taxInvoices.map((row: any) => [
          row.invoice_no,
          row.contract_no,
          row.source_company_short_name || row.source_company_name || '',
          [row.seller_name, row.buyer_name].filter(Boolean).join(' → '),
          n2(row.total_amount),
          n2(row.refundable_amount),
          row.invoice_status,
          row.internal_transaction ? '内部往来·不计成本（保留退税核验）' : '',
        ]),
      });
    }
  }

  if(domesticReceipts.length){
    blocks.push({
      kind:'table',
      title:'内销实收明细（已计入结算金额，抵减美元仅减少应收）',
      head:['内销发票号','到账日期','本款实收（元）','抵减出口合同号','抵减美元'],
      rows:domesticReceipts.map(r=>[r.invoice_no,d10(r.received_on),n2(r.amount_cny),r.export_contract_no || '—',
        r.offset_usd?n2(r.offset_usd):'—']),
      foot:['合计','',n2(sum(domesticReceipts,r=>r.amount_cny)),'',n2(sum(domesticReceipts,r=>r.offset_usd))],
    });
  }
  if (receipts.length) {
    blocks.push({
      kind: 'table',
      title: '收汇记录（逐笔 × 各自汇率）',
      head: ['#', '收汇日期', '收汇金额$', '该笔汇率', '折RMB', '来源', '出口合同号', '银行水单', '备注'],
      rows: receipts.map((r, i) => [
        i + 1,
        d10(r.receipt_date),
        n2(r.amount),
        n4(r.exchange_rate),
        r.exchange_rate != null ? n2(+r.amount * +r.exchange_rate) : '',
        lab(RECEIPT_SRC, r.source),
        r.invoice_no,
        sensitiveMark(r.slip_url),
        r.remark,
      ]),
      // 折RMB 合计只累计带汇率的笔（无汇率的笔折算不出，计 0 而不是把美金数混进 RMB 列）
      foot: [
        '合计', '',
        n2(sum(receipts, (r) => r.amount)),
        '',
        n2(sum(receipts, (r) => (r.exchange_rate != null ? +r.amount * +r.exchange_rate : 0))),
        '', '', '', '',
      ],
    });
  }

  exportDocExcel({
    sheetName: `结算${no}`,
    title: `结算单（毛利核算） · ${no}`,
    filename: `结算单-${no || 'export'}.xls`,
    blocks,
  });
}
