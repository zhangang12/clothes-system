<template>
  <div class="page-container">
    <RuleHint>成本只计已付款的对账单。自营出口按收汇及汇率折算。内销按人民币实收计入，按款整单结算，货款含退税。</RuleHint>
    <el-card class="search-card">
      <el-form :model="query" inline>
        <el-form-item label="关键词">
          <el-input v-model="query.keyword" placeholder="结算单号 / 款号" clearable style="width:180px" @clear="search" @keyup.enter="search" />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="query.status" clearable placeholder="全部" style="width:110px" @change="search">
            <el-option label="结算草稿" value="DRAFT" />
            <el-option label="结算已确认" value="CONFIRMED" />
          </el-select>
        </el-form-item>
        <el-form-item label="订单ID">
          <el-input-number v-model="query.order_id" :min="1" :controls="false" placeholder="订单ID" style="width:100px" @change="search" />
        </el-form-item>
        <el-form-item label="高级">
          <el-checkbox v-model="onlyLoss" @change="search">仅看亏损</el-checkbox>
          <el-checkbox v-model="onlyRecalc" @change="search" style="margin-left:8px">仅看待重算</el-checkbox>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :icon="Search" @click="search">搜索</el-button>
          <el-button :icon="Refresh" @click="reset">重置</el-button>
        </el-form-item>
      </el-form>
      <div class="badge-bar">
        <el-badge :value="stats.pending" :max="99" type="info" :hidden="!stats.pending"><el-tag size="small" type="info">结算草稿</el-tag></el-badge>
        <el-badge :value="stats.loss" :max="99" type="danger" :hidden="!stats.loss"><el-tag size="small" type="danger">亏损预警</el-tag></el-badge>
        <el-badge :value="stats.recalc" :max="99" type="warning" :hidden="!stats.recalc"><el-tag size="small" type="warning">待重算</el-tag></el-badge>
      </div>
    </el-card>

    <el-card>
      <template #header>
        <div class="card-header">
          <span>结算单列表</span>
          <div>
            <el-button :loading="exportingList" :disabled="loading||!list.length" @click="downloadList">导出 Excel</el-button>
            <el-button @click="openAggregate">款号累计视图</el-button>
            <el-button v-if="canCreate" type="primary" :icon="Plus" @click="openCreate">新建结算单</el-button>
          </div>
        </div>
      </template>

      <div class="table-bar">
        <TableColumnScroll :table="colTableRef" />
        <TableColumnConfig :state="listCols" />
      </div>
      <el-table class="business-list-table" ref="colTableRef" :data="list" v-loading="loading" border stripe @header-dragend="onHeaderDragend">
        <el-table-column prop="settlement_no" label="结算单编号" min-width="180" show-overflow-tooltip>
          <template #default="{ row }"><span class="num-nowrap">{{ row.settlement_no }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('order_id')" prop="order_id" label="订单ID" width="80" align="center" />
        <el-table-column prop="style_no" label="款号" min-width="126" show-overflow-tooltip>
          <template #default="{ row }">{{ row.style_no || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('style_name')" prop="style_name" label="品名" width="116" show-overflow-tooltip>
          <template #default="{ row }">{{ row.style_name || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('qty')" label="订单/出货数" width="116" align="right">
          <template #default="{ row }">
            <div class="num-nowrap">{{ row.order_qty || '—' }} / {{ row.shipped_qty ?? 0 }}</div>
            <el-tag v-if="!+(row.shipped_qty ?? 0)" type="info" size="small">待船务出货</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="settle_amount" label="结算金额" width="120" align="right">
          <template #default="{ row }">
            <div class="num-nowrap">{{ (+(row.settle_amount ?? row.revenue ?? 0)).toFixed(2) }}</div>
            <div class="muted" v-if="row.cross_options?.domestic">{{ row.cross_options.domestic.mixed ? '含内销' : '内销' }} ¥{{ money(row.cross_options.domestic.amount_cny) }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="goods_amount_tax" label="总货款(含税)" width="122" align="right">
          <template #default="{ row }">
            <div class="num-nowrap">{{ (+(row.goods_amount_tax ?? row.total_cost ?? 0)).toFixed(2) }}</div>
            <div v-if="+(row.unpaid_count ?? 0)" class="muted" style="font-size:12px">尚有{{ row.unpaid_count }}笔未付</div>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('goods_amount_extax')" prop="goods_amount_extax" label="不含税货款" width="114" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ (+(row.goods_amount_extax ?? 0)).toFixed(2) }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('receipt_usd')" prop="receipt_usd" label="收汇金额" width="104" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ (+(row.receipt_usd ?? 0)).toFixed(2) }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('gross_profit')" label="毛利/毛利率" width="124" align="right">
          <template #default="{ row }">
            <template v-if="+(row.profit_ready ?? 0)">
              <div class="num-nowrap" :class="{ 'text-danger': +row.gross_profit < 0, 'text-success': +row.gross_profit > 0 }">{{ (+(row.gross_profit ?? 0)).toFixed(2) }}</div>
              <div v-if="row.gross_margin != null" class="muted num-nowrap" style="font-size:12px">{{ (+row.gross_margin).toFixed(1) }}%</div>
            </template>
            <span v-else class="muted">待补核算资料</span>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('estimated_profit')" label="测算净利" width="118" align="right"><template #default="{row}"><span class="num-nowrap" :class="{'text-danger': Number(row.estimated_profit)<0, 'text-success':Number(row.estimated_profit)>0}">{{ money(row.estimated_profit) }}</span></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('final_profit')" label="最终净利" width="118" align="right"><template #default="{row}"><span class="num-nowrap">{{ row.final_profit == null ? '待财务核定' : money(row.final_profit) }}</span></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('collection_status')" prop="collection_status" label="订单货款" width="124" show-overflow-tooltip />
        <el-table-column v-if="listCols.isVisible('conversion_status')" prop="conversion_status" label="银行结汇" width="120" show-overflow-tooltip />
        <el-table-column prop="status" label="结算进度" width="136" fixed="right">
          <template #default="{ row }">
            <el-tag :type="row.status === 'CONFIRMED' ? 'success' : 'info'" size="small">
              {{ row.status === 'CONFIRMED' ? '结算已确认' : '结算草稿' }}
            </el-tag>
            <el-tag v-if="row.settlement_scope === 'CROSS_COMPANY'" type="warning" size="small" style="margin-left:4px">跨公司合并</el-tag>
            <el-tag v-if="+(row.needs_recalc ?? 0)" type="warning" size="small" style="margin-left:4px">待重算</el-tag>
            <el-tag v-if="+(row.profit_ready ?? 0) && +(row.net_profit ?? 0) < 0" type="danger" size="small" style="margin-left:4px">亏损</el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('confirmed_at')" prop="confirmed_at" label="确认时间" width="160">
          <template #default="{ row }"><span class="num-nowrap">{{ row.confirmed_at ? fmtDateTime(row.confirmed_at) : '--' }}</span></template>
        </el-table-column>
        <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="142">
          <template #default="{ row }">
            <RowActions :items="settlementActions(row)" :context="row.settlement_no" transfer-kind="settlement" :source="row" @transferred="load" />
          </template>
        </el-table-column>
      </el-table>

      <div class="pagination">
        <el-pagination
          v-model:current-page="query.page"
          v-model:page-size="query.size"
          :total="total"
          :page-sizes="[10, 20, 50]"
          layout="total, sizes, prev, pager, next"
          @change="load"
        />
      </div>
    </el-card>

    <!-- 详情弹窗 -->
    <el-dialog v-model="detailVisible" title="结算单详情" width="min(1320px, 96vw)" destroy-on-close>
      <template #header="{ titleId, titleClass }">
        <DialogHeading :title-id="titleId" :title-class="titleClass" title="结算单详情">
          <RowActions v-if="detailData" toolbar :direct-count="2" :items="settlementDetailActions(detailData)"
            :context="detailData.settlement_no" transfer-kind="settlement" :source="detailData" @transferred="detailVisible = false; load()" />
        </DialogHeading>
      </template>
      <template v-if="detailData">
        <CompanyAssignmentHistory kind="settlement" :doc-id="detailData.id" />
        <el-alert
          v-if="+(detailData.needs_recalc ?? 0)"
          type="warning" :closable="false" show-icon style="margin-bottom:10px"
          :title="isCrossDetail ? '来源单据已变更，请在草稿中同步双主体数据。已确认的结算单需先红冲重开。' : '对账或付款已变更，请在草稿中刷新付款汇总。已确认的结算单需先红冲重开。'"
        />
        <el-alert
          v-if="detailData.status === 'DRAFT' && !+(detailData.profit_ready ?? 0)"
          type="warning" :closable="false" show-icon style="margin-bottom:10px"
          :title="detailData.linked_order ? '请在达泰出口发票核对逐笔收汇及汇率，再同步双主体数据。' : domesticHint || (['已收齐','已结清','部分收汇'].includes(detailData.collection_status) && !Number(detailData.receipt_usd)
            ? '出口发票已有收汇，本单尚未分摊。请在下方「收汇记录」核对收汇分摊，无需重复登记水单。'
            : '本单还缺收汇金额或结算汇率，补齐后可核算毛利和净利。')"
        />
        <el-descriptions :column="3" border size="small">
          <el-descriptions-item label="结算单编号">{{ detailData.settlement_no }}</el-descriptions-item>
          <el-descriptions-item v-if="detailData.linked_order" label="滔远原订单">{{ detailData.order_no }}</el-descriptions-item>
          <el-descriptions-item label="款号">{{ detailData.style_no || (detailData.order_id ? '订单#' + detailData.order_id : '--') }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="detailData.status === 'CONFIRMED' ? 'success' : 'info'" size="small">
              {{ detailData.status === 'CONFIRMED' ? '结算已确认' : '结算草稿' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="结算模式">
            <el-tag v-if="isCrossDetail" type="warning" size="small">跨公司合并</el-tag>
            <el-tag v-else type="info" size="small">单主体</el-tag>
            <template v-if="isCrossDetail">
              <span class="company-badge export">[{{ detailData.export_company_short_name || detailData.export_company_name || '出口主体' }}]</span>
              <span class="company-badge cost">[{{ detailData.cost_company_short_name || detailData.cost_company_name || '成本主体' }}]</span>
            </template>
          </el-descriptions-item>
          <el-descriptions-item label="订单货款">{{ detailData.collection_status }}</el-descriptions-item>
          <el-descriptions-item label="银行结汇">{{ detailData.conversion_status }}</el-descriptions-item>
          <el-descriptions-item label="品名">{{ detailData.style_name || '—' }}</el-descriptions-item>
          <el-descriptions-item label="出货件数">{{ detailData.shipped_qty ?? 0 }}</el-descriptions-item>
          <el-descriptions-item label="结算汇率">
            {{ detailData.exchange_rate != null ? (+detailData.exchange_rate).toFixed(4) : '—' }}
            <span v-if="hasRatedReceipts" class="muted">（逐笔加权平均）</span>
          </el-descriptions-item>
        </el-descriptions>

        <el-descriptions v-if="domestic" :column="3" border size="small" style="margin-top:8px">
          <el-descriptions-item label="收款方式">{{ domestic.mixed ? '自营出口及内销' : '人民币内销' }}</el-descriptions-item>
          <el-descriptions-item label="本款内销实收">¥{{ money(domestic.amount_cny) }}</el-descriptions-item>
          <el-descriptions-item label="内销发票">{{ domestic.invoice_count }} 张 · {{ domestic.complete ? '已收齐' : '待核清' }}</el-descriptions-item>
        </el-descriptions>
        <p class="hint-inline" v-if="domestic">内销实收按本款分配金额计入结算，已含退税。抵减美元仅减少应收。{{ domestic.mixed ? '另计自营 PO 的收汇及退税。' : '无需登记收汇和结汇。' }}</p>
        <el-alert v-if="detailData.domestic_warning" type="warning" :title="detailData.domestic_warning" :closable="false" />
        <el-table v-if="detailData.domestic_receipts?.length" :data="detailData.domestic_receipts" size="small" border>
          <el-table-column prop="invoice_no" label="内销发票号" min-width="176" />
          <el-table-column prop="received_on" label="收款日期" width="115" />
          <el-table-column label="本款实收（元）" align="right"><template #default="{row}">{{ money(row.amount_cny) }}</template></el-table-column>
          <el-table-column prop="export_contract_no" label="抵减出口合同号" />
          <el-table-column label="抵减美元" align="right"><template #default="{row}">{{ row.offset_usd ? money(row.offset_usd) : '—' }}</template></el-table-column>
        </el-table>
        <RefundLedger v-if="!pureDomestic || detailData.refunds?.length" :key="detailData.id" :record="detailData" :editable="canEdit" @changed="afterFinanceChange" />
        <OrderCostPreview v-if="!detailData.linked_order" :order-id="detailData.order_id" :settlement="detailData.id" :sheet-editable="canCreate && detailData.status === 'DRAFT'" :finance="canEdit" :editable="canEdit && detailData.status === 'DRAFT'" :form="detailData" />
        <MaterialCosts v-if="detailData.material_costs" :report="detailData.material_costs" />
        <el-divider content-position="left">成本明细（对账付款汇总）</el-divider>
        <el-descriptions :column="3" border size="small">
          <el-descriptions-item label="总货款(含税)">{{ money(detailData.goods_amount_tax ?? detailData.total_cost) }}</el-descriptions-item>
          <el-descriptions-item label="总货款(不含税)">{{ money(detailData.goods_amount_extax) }}</el-descriptions-item>
          <el-descriptions-item label="未付·不计入">
            <span v-if="+(detailData.unpaid_count ?? 0) > 0" class="unpaid-grey">
              {{ money(detailData.unpaid_goods_tax) }}（{{ detailData.unpaid_count }} 笔已确认未付）
            </span>
            <span v-else class="muted">无</span>
          </el-descriptions-item>
          <el-descriptions-item label="成本单价(含税)">{{ num4(detailData.cost_per_unit_tax) }}</el-descriptions-item>
          <el-descriptions-item label="成本单价(不含税)">{{ num4(detailData.cost_per_unit_extax ?? detailData.cost_per_unit) }}</el-descriptions-item>
          <el-descriptions-item label="美金单价">{{ num4(detailData.usd_unit_price) }}</el-descriptions-item>
        </el-descriptions>
        <div class="hint-inline" style="margin-top:4px">总货款仅汇总【已付款】对账；有票行按各行税率换算不含税，无票行按含税全额计入。</div>

        <el-divider content-position="left">财务收汇 · 毛利对比</el-divider>
        <el-descriptions :column="3" border size="small">
          <el-descriptions-item :label="`发票金额${detailSym}`">{{ money(detailData.invoice_amount_usd) }}</el-descriptions-item>
          <el-descriptions-item :label="`实际收汇${detailSym}`">{{ money(detailData.receipt_usd) }}</el-descriptions-item>
          <el-descriptions-item label="结算金额¥">{{ money(detailData.settle_amount ?? detailData.revenue) }}</el-descriptions-item>
          <el-descriptions-item label="毛利">
            <span v-if="!+(detailData.profit_ready ?? 0)" class="muted">{{ domestic ? '待核对收款' : '待补收汇/汇率' }}</span>
            <span v-else>{{ money(detailData.gross_profit) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="毛利率">
            <span v-if="!+(detailData.profit_ready ?? 0)" class="muted">—</span>
            <span v-else>{{ detailData.gross_margin != null ? `${(+detailData.gross_margin).toFixed(2)}%` : '—' }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="财务及管理费">{{ money(detailData.finance_fee) }}</el-descriptions-item>
          <el-descriptions-item label="期间费用合计">{{ money(periodFeeTotal(detailData)) }}</el-descriptions-item>
          <el-descriptions-item label="保本汇率(含税/不含税)">
            {{ num4(detailData.breakeven_rate_tax) }} / {{ num4(detailData.breakeven_rate_extax) }}
          </el-descriptions-item>
          <el-descriptions-item label="测算净利（含预估退税）">{{ money(detailData.estimated_profit) }}</el-descriptions-item>
          <el-descriptions-item label="最终净利（含实到退税）">
            {{ detailData.final_profit == null ? '待财务核定' : money(detailData.final_profit) }}
            <el-button v-if="canEdit && detailData.status === 'CONFIRMED' && detailData.final_profit == null" link type="primary" @click="reviewProfit">核定最终利润</el-button>
          </el-descriptions-item>
          <el-descriptions-item label="不含退税净利">
            <span v-if="!+(detailData.profit_ready ?? 0)" class="muted">{{ domestic ? '待核对收款' : '待补收汇/汇率' }}</span>
            <span v-else :class="{ 'text-danger': +detailData.net_profit_ex_refund < 0, 'text-success': +detailData.net_profit_ex_refund > 0 }">
              {{ (+detailData.net_profit_ex_refund).toFixed(2) }}
            </span>
          </el-descriptions-item>
          <el-descriptions-item v-if="isCrossDetail" :label="detailData.final_profit == null ? '合并含退税净利（测算）' : '合并含退税净利（已核定）'">
            <span v-if="!+(detailData.profit_ready ?? 0)" class="muted">{{ domestic ? '待核对收款' : '待补收汇/汇率' }}</span>
            <span v-else>{{ money(detailData.consolidated_net_profit ?? detailData.net_profit) }}</span>
          </el-descriptions-item>
        </el-descriptions>

        <div class="dialog-section-bar">
          <h3>成本明细行（对账付款汇总·含税）</h3>
          <div v-if="detailData.status === 'DRAFT' && (canEdit || canCrossCompany)" class="section-action-group">
            <el-button v-if="isCrossDetail && canCrossCompany" size="small" :loading="syncingCross" title="一键拉取出口主体收入退税 + 成本主体面辅料/加工成本" @click="doSyncCross">同步双主体数据</el-button>
            <el-button v-else-if="!isCrossDetail && canCrossCompany" size="small" :loading="refreshing" title="重取出货件数，并按本订单对账付款重建成本快照" @click="doRefreshCost">刷新付款汇总</el-button>
            <el-button v-if="canEdit" size="small" type="primary" @click="openAddCost">+ 添加成本行</el-button>
          </div>
        </div>
        <el-table :data="detailData.costs ?? []" border size="small" :row-class-name="costRowClass">
          <el-table-column v-if="isCrossDetail" label="主体" width="84" align="center">
            <template #default="{ row }">
              <span class="company-badge" :class="badgeClassFor(row.source_company_id)">[{{ sourceLabelFor(row) }}]</span>
            </template>
          </el-table-column>
          <el-table-column prop="cost_name" label="费用名称" min-width="150" show-overflow-tooltip />
          <el-table-column prop="supplier_name" label="供应商" width="110" show-overflow-tooltip>
            <template #default="{ row }">{{ row.supplier_name || '—' }}</template>
          </el-table-column>
          <el-table-column prop="qty" label="实发数" width="80" align="right">
            <template #default="{ row }">{{ row.qty != null ? +row.qty : '—' }}</template>
          </el-table-column>
          <el-table-column prop="unit_price" label="单价" width="86" align="right">
            <template #default="{ row }">{{ row.unit_price != null ? (+row.unit_price).toFixed(4) : '—' }}</template>
          </el-table-column>
          <el-table-column prop="amount" label="金额" width="110" align="right">
            <template #default="{ row }">{{ (+row.amount).toFixed(2) }}</template>
          </el-table-column>
          <el-table-column prop="has_invoice" label="发票" width="70" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="row.has_invoice ? 'success' : 'info'">{{ row.has_invoice ? '有票' : '无票' }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="tax_rate" label="税率%" width="70" align="right">
            <template #default="{ row }">{{ row.tax_rate != null ? +row.tax_rate : '—' }}</template>
          </el-table-column>
          <el-table-column label="付款状态" width="110" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.pay_status === 'PAID'" size="small" type="success">已付·计入</el-tag>
              <el-tag v-else-if="row.pay_status === 'CONFIRMED'" size="small" type="info">未付·不计入</el-tag>
              <el-tag v-else size="small">手工行</el-tag>
            </template>
          </el-table-column>
          <el-table-column v-if="detailData.status === 'DRAFT' && canEdit" label="操作" class-name="doc-action-cell" width="70" align="center">
            <template #default="{ row }">
              <el-popconfirm title="删除该成本行？" @confirm="doRemoveCost(row.id)">
                <template #reference><el-button link type="danger" size="small">删除</el-button></template>
              </el-popconfirm>
            </template>
          </el-table-column>
        </el-table>

        <template v-if="isCrossDetail && detailData.cross_company">
          <el-divider content-position="left">跨公司合并资料（双主体来源 / 内部往来抵消）</el-divider>
          <div v-if="detailData.status === 'DRAFT' && canCrossCompany" class="cross-sync-bar">
            <el-input v-model="detailStyle" placeholder="按款号补选合同" style="width:210px" size="small" />
            <el-button size="small" :loading="syncingCross" @click="doSyncCross">保存选择并同步</el-button>
            <span class="hint-inline">修改勾选后同步生效。清空勾选可取消原先补选的合同。</span>
          </div>
          <CrossCompanyPanel :data="detailData.cross_company" :show-cost-rows="false"
            :selectable="detailData.status === 'DRAFT' && canCrossCompany && !syncingCross"
            v-model:selected-contract-ids="detailContracts" v-model:internal-ids="detailInternal" />
        </template>

        <div v-if="!pureDomestic || detailData.receipts?.length" class="dialog-section-bar">
          <h3>收汇记录（逐笔×各自汇率）</h3>
          <span v-if="detailData.linked_order" class="hint-inline">按开票货值分摊。收汇变更后，请同步双主体数据。</span>
          <div v-else class="section-action-group">
            <ReceiptAllocation v-if="detailData.status === 'DRAFT' && canEdit" :key="detailData.id" :record="detailData" @changed="afterFinanceChange" />
            <el-button v-if="canAddReceipt && !domestic && detailData.status==='DRAFT'" size="small" type="primary" @click="openAddReceipt">+ 登记收汇</el-button>
          </div>
        </div>
        <el-table v-if="!pureDomestic || detailData.receipts?.length" :data="detailData.receipts ?? []" border size="small">
          <el-table-column prop="receipt_date" label="收汇日期" width="110" />
          <el-table-column prop="amount" :label="`收汇金额${detailSym}`" width="110" align="right">
            <template #default="{ row }">{{ (+row.amount).toFixed(2) }}</template>
          </el-table-column>
          <el-table-column label="来源" width="110">
            <template #default="{ row }">
              <el-tag v-if="row.source === 'INVOICE'" size="small" type="warning">出口发票</el-tag>
              <span v-else class="muted">手录</span>
            </template>
          </el-table-column>
          <el-table-column prop="invoice_no" label="出口合同号" min-width="145" />
          <el-table-column prop="exchange_rate" label="该笔汇率" width="100" align="right">
            <template #default="{ row }">{{ row.exchange_rate != null ? (+row.exchange_rate).toFixed(4) : '—' }}</template>
          </el-table-column>
          <el-table-column label="折RMB" width="110" align="right">
            <template #default="{ row }">{{ row.exchange_rate != null ? (+row.amount * +row.exchange_rate).toFixed(2) : '—' }}</template>
          </el-table-column>
          <el-table-column label="水单" width="70" align="center">
            <template #default="{ row }">
              <el-link v-if="row.slip_url" type="primary" @click="preview?.open(row.slip_url, '付款水单')">查看</el-link>
              <span v-else class="muted">—</span>
            </template>
          </el-table-column>
          <el-table-column prop="remark" label="备注" show-overflow-tooltip />
          <el-table-column v-if="!detailData.linked_order && detailData.status === 'DRAFT' && canEdit" label="操作" class-name="doc-action-cell" width="70" align="center">
            <template #default="{ row }">
              <el-popconfirm title="删除该收汇记录？" @confirm="doRemoveReceipt(row.id)">
                <template #reference><el-button link type="danger" size="small">删除</el-button></template>
              </el-popconfirm>
            </template>
          </el-table-column>
        </el-table>

        <el-divider content-position="left">变更记录（改值留痕 · 原值→新值）</el-divider>
        <el-table :data="changeLogs" border size="small" max-height="220">
          <el-table-column prop="created_at" label="时间" width="160">
            <template #default="{ row }">{{ String(row.created_at ?? '').slice(0, 19).replace('T', ' ') }}</template>
          </el-table-column>
          <el-table-column prop="field" label="字段/事件" width="140">
            <template #default="{ row }">{{ fieldLabel(row.field) }}</template>
          </el-table-column>
          <el-table-column label="原值" min-width="120" show-overflow-tooltip>
            <template #default="{ row }">{{ row.old_value ?? '—' }}</template>
          </el-table-column>
          <el-table-column label="新值" min-width="120" show-overflow-tooltip>
            <template #default="{ row }">{{ row.new_value ?? '—' }}</template>
          </el-table-column>
        </el-table>
      </template>
      <template #footer>
        <el-button type="primary" @click="detailVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <!-- 编辑结算单弹窗（草稿限定：财务两步走——收汇后补汇率/发票/费用） -->
    <el-dialog v-model="editVisible" title="编辑结算单" width="700px">
      <el-form :model="editForm" label-width="100px">
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="结算模式">
              <el-select v-model="editForm.settlement_scope" :disabled="!!detailData?.linked_order" style="width:100%">
                <el-option label="单主体" value="SINGLE" />
                <el-option v-if="costCompanyOptions.length" label="跨公司合并" value="CROSS_COMPANY" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col v-if="editForm.settlement_scope === 'CROSS_COMPANY'" :span="12">
            <el-form-item label="成本主体">
              <el-select v-model="editForm.cost_company_id" :disabled="!!detailData?.linked_order" placeholder="选择成本主体" style="width:100%">
                <el-option v-for="c in costCompanyOptions" :key="Number(c.id)" :label="c.short_name || c.name" :value="Number(c.id)" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <div v-if="canCrossCompany && !costCompanyOptions.length" class="hint-inline" style="margin:-4px 0 10px 100px">
          当前没有可用的跨公司成本主体：请确认至少维护了两家有效本司主体，且当前账号未被单独限制结算主体授权。
        </div>
        <div v-if="editModeChanged" class="hint-inline" style="margin:-4px 0 10px 100px">
          切换结算模式/成本主体后，保存将清空原跨公司成本快照并按新模式重算（跨公司需再点「同步双主体数据」重新拉取）。
        </div>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="结算汇率">
              <el-input-number v-model="editForm.exchange_rate" :min="0" :precision="4" :disabled="detailData?.linked_order || hasRatedReceipts || pureDomestic" placeholder="收汇后填" style="width:100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item :label="`发票金额${detailSym}`">
              <el-input-number v-model="editForm.invoice_amount_usd" :disabled="!!detailData?.linked_order" :min="0" :precision="2" style="width:100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item :label="`实际收汇${detailSym}`">
              <el-input-number v-model="editForm.receipt_usd" :min="0" :precision="2" :disabled="detailData?.linked_order || hasReceiptRows || (!!domestic && !detailData?.receipt_usd)" style="width:100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="出口退税">
              <el-input-number v-model="editForm.tax_refund" :disabled="!!domestic || detailData?.refund_status !== 'ESTIMATED'" :min="0" :precision="2" style="width:100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <div v-if="hasReceiptRows" class="hint-inline" style="margin:-6px 0 8px 100px">已有逐笔收汇记录，收汇总额由记录自动累计</div>
        <div v-if="hasRatedReceipts" class="hint-inline" style="margin:-6px 0 8px 100px">各笔收汇均带汇率，结算汇率取加权平均自动覆盖</div>
        <el-divider>期间费用（进净利扣减）</el-divider>
        <el-row :gutter="12">
          <el-col :span="6"><el-form-item label="运杂费" label-width="56px"><el-input-number v-model="editForm.freight_fee" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="6"><el-form-item label="快邮费" label-width="56px"><el-input-number v-model="editForm.express_fee" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="6"><el-form-item label="打样费" label-width="56px"><el-input-number v-model="editForm.sample_fee" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="6"><el-form-item label="其它" label-width="56px"><el-input-number v-model="editForm.other_fee" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
        </el-row>
        <el-form-item label="备注">
          <el-input v-model="editForm.description" type="textarea" :rows="2" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doUpdate">保存并重算</el-button>
      </template>
    </el-dialog>

    <!-- 新建结算单弹窗 -->
    <el-dialog v-model="createVisible" title="新建结算单" width="min(1320px, 96vw)" @closed="resetCreateForm">
      <div class="agg-hint" v-if="linkedCostId">可按出口合同号查找已关联的滔远原订单。达泰提供收汇及退税，滔远提供订单、出货和成本。同款其他订单的合同需核对后勾选。</div>
      <div v-else class="agg-hint">选择订单后，系统汇总已付货款和期间费用。已确认但未付款的对账单单独列示。</div>
      <el-form scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" ref="createFormRef" :model="createForm" :rules="createRules" label-width="90px">
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="结算模式" prop="settlement_scope">
              <el-select v-model="createForm.settlement_scope" style="width:100%">
                <el-option label="单主体" value="SINGLE" />
                <el-option v-if="costCompanyOptions.length" label="跨公司合并" value="CROSS_COMPANY" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col v-if="createForm.settlement_scope === 'CROSS_COMPANY'" :span="12">
            <el-form-item label="成本主体" prop="cost_company_id">
              <el-select v-model="createForm.cost_company_id" placeholder="选择成本主体" style="width:100%">
                <el-option v-for="c in costCompanyOptions" :key="Number(c.id)" :label="c.short_name || c.name" :value="Number(c.id)" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <div v-if="canCrossCompany && !costCompanyOptions.length" class="hint-inline" style="margin:-4px 0 10px 90px">
          当前没有可用的跨公司成本主体：请确认至少维护了两家有效本司主体，且当前账号未被单独限制结算主体授权。
        </div>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="订单/款号" prop="order_id">
              <!-- 远程搜索（B102）：原来只拉前 100 张当「全部」，订单超过 100 张后最老的从下拉里消失 -->
              <el-select
                v-model="createForm.order_id" filterable remote reserve-keyword :remote-method="searchOrders" :loading="ordersLoading"
                :placeholder="linkedCostId ? '搜索出口合同号、款号、PO 或订单号' : '搜索款号、PO 号、BDS 或订单号'" style="width:100%"
              >
                <el-option v-for="o in orders" :key="o.id" :label="orderLabel(o)" :value="Number(o.id)" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="结算汇率" prop="exchange_rate">
              <span v-if="linkedSelection">按达泰逐笔收汇自动计算</span>
              <el-input-number v-else v-model="createForm.exchange_rate" :min="0" :precision="4" placeholder="收汇后填" style="width:100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item v-if="canSyncInvoice" label="出口收汇">
          <el-checkbox v-model="syncInvoice">首次整单结算，自动带入同币种发票金额、收汇份额和汇率</el-checkbox>
        </el-form-item>
        <el-form-item v-if="orderShipments.length" label="出货批圈定">
          <div class="batch-scope">
            <el-checkbox
              v-for="b in orderShipments" :key="b.id"
              :model-value="createForm.shipment_ids.includes(b.id)"
              @change="(v: any) => toggleBatch(b.id, !!v)"
            >{{ b.shipment_date?.slice(0, 10) }} · {{ +b.qty }} 件</el-checkbox>
          </div>
          <div class="hint-inline">分批结算（Q18）：勾选=只按所选批次出一次毛利（每批一张结算单）；不勾=全量累计</div>
        </el-form-item>
        <template v-if="createForm.settlement_scope === 'CROSS_COMPANY'">
          <div class="cross-sync-bar">
            <el-input v-model="createForm.cross_style_no" clearable size="small" placeholder="可选：按款号检索候选合同" style="width:210px" @keyup.enter="loadCrossPreview" />
            <el-button type="primary" plain size="small" :loading="crossLoading"
              :disabled="!createForm.order_id || !createForm.cost_company_id" @click="loadCrossPreview">同步双主体数据</el-button>
            <span v-if="linkedSelection" class="hint-inline">达泰出口合同号 {{ linkedSelection.invoice_nos }}　滔远订单 {{ linkedSelection.order_no }}　按原订单整单结算</span>
            <span v-else class="hint-inline">汇总出口收入、收汇、退税及两家公司成本，剔除内部往来。</span>
          </div>
          <CrossCompanyPanel
            :data="crossPreview"
            :show-cost-rows="true"
            :selectable="true"
            :selected-contract-ids="createForm.manual_contract_ids"
            :internal-ids="createForm.internal_factory_ids"
            @update:internal-ids="ids => { createForm.internal_factory_ids = ids; loadCrossPreview() }"
            @update:selected-contract-ids="onManualContractsChange"
          />
        </template>
        <OrderCostPreview v-if="createForm.settlement_scope !== 'CROSS_COMPANY' && createVisible && createForm.order_id" :key="createForm.order_id" v-model="createForm.material_estimates" v-model:sheet-edits="createForm.cost_sheet" :sheet-editable="canCreate" :order-id="createForm.order_id" :finance="canEdit" :editable="canEdit" :form="createForm" :auto-period="costPreview?.period" />
        <el-alert v-if="costPreview?.currency_issue && autoRevenue" :title="costPreview.currency_issue" type="warning" :closable="false" />
        <el-form-item v-if="!linkedSelection" label="币种">
          <el-select v-model="createForm.currency" :disabled="autoRevenue && !!invoiceCurrency" style="width:160px">
            <el-option v-for="c in CURRENCIES" :key="c.code" :label="`${c.code}（${c.symbol}）`" :value="c.code" />
          </el-select>
          <span class="hint-inline" style="margin-left:10px">{{ invoiceCurrency ? '出口发票币种为 ' + invoiceCurrency : '默认取订单币种' }}，发票金额和收汇金额按所选币种登记。</span>
        </el-form-item>
        <el-row v-if="!linkedSelection" :gutter="16">
          <el-col :span="12">
            <el-form-item :label="`发票金额${createSym}`">
              <el-input-number v-model="createForm.invoice_amount_usd" :min="0" :precision="2" style="width:100%" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item :label="`实际收汇${createSym}`">
              <el-input-number v-model="createForm.receipt_usd" :min="0" :precision="2" style="width:100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider>期间费用（进净利扣减）</el-divider>
        <el-row :gutter="12">
          <el-col :span="6"><el-form-item label="运杂费" label-width="56px"><el-input-number v-model="createForm.freight_fee" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="6"><el-form-item label="快邮费" label-width="56px"><el-input-number v-model="createForm.express_fee" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="6"><el-form-item label="打样费" label-width="56px"><el-input-number v-model="createForm.sample_fee" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="6"><el-form-item label="其它" label-width="56px"><el-input-number v-model="createForm.other_fee" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item :label="linkedSelection ? '预计退税' : '出口退税'">
              <el-input-number v-model="createForm.tax_refund" :min="0" :precision="2" style="width:100%" />
            </el-form-item>
          </el-col>
          <el-col v-if="linkedSelection" :span="12">
            <span class="hint-inline">实到退税由出口退税核销写入。请先为每款保存草稿，再按开票货值分摊。</span>
          </el-col>
        </el-row>
        <el-form-item label="备注">
          <el-input v-model="createForm.description" type="textarea" :rows="2" />
        </el-form-item>
        <el-divider v-if="!linkedSelection">成本明细（对账付款汇总·含税）</el-divider>
        <!-- #91：选完订单先把自动聚合的结果摆出来，不要让人对着空白猜 -->
        <div v-if="createForm.settlement_scope !== 'CROSS_COMPANY'" v-loading="previewLoading">
          <template v-if="costPreview && costPreview.rows?.length">
            <el-table :data="costPreview.rows" border size="small" max-height="220">
              <el-table-column prop="cost_name" label="来源对账单" min-width="170" />
              <el-table-column prop="qty" label="实发数" width="86" align="right">
                <template #default="{ row }">{{ row.qty != null ? row.qty : '—' }}</template>
              </el-table-column>
              <el-table-column prop="amount" label="金额(含税)" width="116" align="right">
                <template #default="{ row }">{{ row.amount != null ? (+row.amount).toFixed(2) : '—' }}</template>
              </el-table-column>
              <el-table-column label="状态" width="132">
                <template #default="{ row }">
                  <el-tag v-if="row.pay_status === 'PAID'" size="small" type="success">已付款·计入</el-tag>
                  <el-tag v-else size="small" type="info">已确认未付·不计入</el-tag>
                </template>
              </el-table-column>
            </el-table>
            <!-- 金额对非财务脱敏（B080，后端置 null）：原来 null 被显示成 ¥0.00，业务会以为这单没有成本 -->
            <div v-if="previewMasked" class="labor-sum">自动聚合 {{ costPreview.rows.length }} 条（金额仅财务可见）</div>
            <div v-else class="labor-sum">
              自动聚合 {{ costPreview.rows.length }} 条，合计 ¥{{ previewTotal.toFixed(2) }}；
              其中<b>已付款计入成本 ¥{{ (+costPreview.paid_tax).toFixed(2) }}</b>
              <span v-if="costPreview.unpaid_count">，另有 {{ costPreview.unpaid_count }} 条已确认未付 ¥{{ (+costPreview.unpaid_tax).toFixed(2) }} 暂不计入</span>
            </div>
            <div class="hint-inline">保存时按上表自动写入；若在下方手工添加费用行，则<b>以手工填的为准</b>，上表不再自动带入。</div>
          </template>
          <el-empty v-else-if="createForm.order_id && !previewLoading" :image-size="46"
            description="该订单名下还没有「已确认/已付款」的合同对账单，所以聚合不出成本。可在下方手工添加费用行。" />
        </div>
        <div v-for="(c, idx) in createForm.costs" :key="idx" class="item-row">
          <el-row :gutter="8" align="middle">
            <el-col :span="6"><el-input v-model="c.cost_name" placeholder="费用名称" /></el-col>
            <el-col :span="5">
              <el-input-number v-model="c.amount" :min="0" :precision="2" :controls="false" placeholder="金额" style="width:100%" />
            </el-col>
            <el-col :span="5">
              <el-select v-model="c.has_invoice" style="width:100%">
                <el-option :value="1" label="有发票" />
                <el-option :value="0" label="无发票" />
              </el-select>
            </el-col>
            <el-col :span="5">
              <el-input-number v-model="c.tax_rate" :min="0" :max="100" :precision="2" :controls="false" :disabled="!c.has_invoice" placeholder="税率%" style="width:100%" />
            </el-col>
            <el-col :span="3">
              <el-button link type="danger" @click="removeCostLine(idx)">删除</el-button>
            </el-col>
          </el-row>
        </div>
        <el-button v-if="!linkedSelection" style="width:100%;margin-top:8px" @click="addCostLine">+ 添加费用行</el-button>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!!linkedSelection && (!crossPreview || crossLoading)" @click="doCreate">保存</el-button>
      </template>
    </el-dialog>

    <!-- 添加费用弹窗 -->
    <el-dialog v-model="addCostVisible" title="添加费用" width="420px">
      <el-form scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" ref="addCostFormRef" :model="costForm" :rules="costRules" label-width="90px">
        <el-form-item label="费用名称" prop="cost_name">
          <el-input v-model="costForm.cost_name" />
        </el-form-item>
        <el-form-item label="金额" prop="amount">
          <el-input-number v-model="costForm.amount" :precision="2" style="width:100%" placeholder="负数=退运/索赔冲减" />
          <div class="hint-inline">填负数登记退运/索赔冲减行（结算Q19）</div>
        </el-form-item>
        <el-form-item label="发票">
          <el-select v-model="costForm.has_invoice" style="width:100%">
            <el-option :value="1" label="有发票" />
            <el-option :value="0" label="无发票" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addCostVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doAddCost">确认</el-button>
      </template>
    </el-dialog>

    <!-- 款号累计视图(Q18 分批结算汇总) -->
    <el-dialog v-model="aggVisible" title="款号累计视图（分批结算汇总）" width="820px">
      <el-form inline>
        <el-form-item label="款号">
          <el-input v-model="aggStyleNo" placeholder="输入款号" style="width:200px" @keyup.enter="loadAggregate" />
        </el-form-item>
        <el-form-item><el-button type="primary" @click="loadAggregate">查询</el-button></el-form-item>
      </el-form>
      <template v-if="aggData">
        <el-descriptions :column="4" border size="small" style="margin-bottom:10px">
          <el-descriptions-item label="结算单数">{{ aggData.count }}</el-descriptions-item>
          <el-descriptions-item label="累计出货">{{ aggData.shipped_qty }}</el-descriptions-item>
          <el-descriptions-item label="累计货款(含税)">{{ (+aggData.goods_amount_tax).toFixed(2) }}</el-descriptions-item>
          <el-descriptions-item label="累计收汇$">{{ (+aggData.receipt_usd).toFixed(2) }}</el-descriptions-item>
          <el-descriptions-item label="累计结算额¥">{{ (+aggData.settle_amount).toFixed(2) }}</el-descriptions-item>
          <el-descriptions-item label="累计毛利">{{ (+aggData.gross_profit).toFixed(2) }}</el-descriptions-item>
          <el-descriptions-item label="累计账面净利">
            <span :class="{ 'text-danger': +aggData.net_profit < 0, 'text-success': +aggData.net_profit > 0 }">{{ (+aggData.net_profit).toFixed(2) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="已核定净利合计">{{ money(aggData.final_profit) }}（{{ aggData.reviewed_count }} 张已核定）</el-descriptions-item>
          <el-descriptions-item label="待齐备单数">{{ aggData.pending_profit_count }}</el-descriptions-item>
        </el-descriptions>
        <el-table :data="aggData.items" border size="small" max-height="320">
          <el-table-column prop="settlement_no" label="结算单" width="170" />
          <el-table-column prop="shipped_qty" label="出货" width="80" align="right" />
          <el-table-column prop="receipt_usd" label="收汇金额" width="100" align="right">
            <template #default="{ row }">{{ (+row.receipt_usd).toFixed(2) }}</template>
          </el-table-column>
          <el-table-column prop="net_profit" label="账面净利" width="110" align="right">
            <template #default="{ row }">
              <span v-if="+(row.profit_ready ?? 0)">{{ (+row.net_profit).toFixed(2) }}</span>
              <span v-else class="muted">待补核算资料</span>
            </template>
          </el-table-column>
          <el-table-column prop="final_profit" label="最终净利" width="115"><template #default="{row}">{{ row.final_profit == null ? '待核定' : money(row.final_profit) }}</template></el-table-column>
          <el-table-column prop="status" label="结算进度" width="110">
            <template #default="{ row }">{{ row.status === 'CONFIRMED' ? '结算已确认' : '结算草稿' }}</template>
          </el-table-column>
          <el-table-column prop="shipment_ids" label="圈定批次" show-overflow-tooltip>
            <template #default="{ row }">{{ row.shipment_ids || '全量' }}</template>
          </el-table-column>
        </el-table>
      </template>
    </el-dialog>

    <!-- 登记收汇弹窗（逐笔汇率+银行水单） -->
    <el-dialog v-model="addReceiptVisible" title="登记收汇" width="460px">
      <el-form scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" ref="addReceiptFormRef" :model="receiptForm" :rules="receiptRules" label-width="90px">
        <el-form-item :label="`收汇金额${detailSym}`" prop="amount">
          <el-input-number v-model="receiptForm.amount" :min="0.01" :precision="2" style="width:100%" />
        </el-form-item>
        <el-form-item label="收汇日期" prop="receipt_date">
          <el-date-picker v-model="receiptForm.receipt_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
        </el-form-item>
        <el-form-item label="该笔汇率">
          <el-input-number v-model="receiptForm.exchange_rate" :min="0" :precision="4" placeholder="按银行水单填" style="width:100%" />
          <div class="hint-inline">各笔均带汇率时：结算金额=Σ(金额×汇率)，结算汇率=加权平均</div>
        </el-form-item>
        <el-form-item label="银行水单">
          <FileUpload v-model="receiptForm.slip_url" :limit="1" accept="image/*,.pdf" list-type="text" sensitive />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="receiptForm.remark" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addReceiptVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doAddReceipt">确认</el-button>
      </template>
    </el-dialog>
  </div>

    <FilePreviewDialog ref="preview" />
</template>

<script setup lang="ts">
import DialogHeading from '@/components/DialogHeading.vue';
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import ReceiptAllocation from './ReceiptAllocation.vue';
import RefundLedger from './RefundLedger.vue';
import MaterialCosts from './MaterialCosts.vue';
import OrderCostPreview from './OrderCostPreview.vue';
import CrossCompanyPanel from './CrossCompanyPanel.vue';
import { companyOptions, currentCompany } from '@/utils/companyScope';
import { errToast } from '@/api';
import { useRoute } from 'vue-router';
import { ref, reactive, computed, nextTick, onMounted, watch } from 'vue';
import { useListState, useColumnWidths } from '@/utils/listState';
import { ElMessage, ElMessageBox } from 'element-plus';
import { fmtDateTime } from '@/utils/format';
import { Search, Refresh, Plus } from '@element-plus/icons-vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import type { FormInstance, FormRules } from 'element-plus';
import { settlementApi } from '@/api/settlement';
import { orderApi } from '@/api/order';
import { useRemoteOptions, listParams } from '@/utils/remoteOptions';
import { useAuthStore } from '@/stores/auth';
import { UserRole, PAYMENT_SLIP_ROLES } from '@i9/types';
import FileUpload from '@/components/FileUpload.vue';
import { openFile } from '@/utils/secureFile';
import { exportSettlementExcel } from '@/utils/settlementExcel';

const authStore = useAuthStore();
const listCols = useTableColumns(
  'settlements.list',
  [
    { key: 'order_id', label: '订单ID' },
    { key: 'style_name', label: '品名' },
    { key: 'qty', label: '订单/出货数' },
    { key: 'goods_amount_extax', label: '不含税货款' },
    { key: 'receipt_usd', label: '收汇金额' },
    { key: 'gross_profit', label: '毛利/毛利率' },
    { key: 'estimated_profit', label: '测算净利' },
    { key: 'final_profit', label: '最终净利' },
    { key: 'collection_status', label: '订单货款' },
    { key: 'conversion_status', label: '银行结汇' },
    { key: 'confirmed_at', label: '确认时间' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => colTableRef.value?.doLayout?.()); },
);
const preview = ref<any>(null);
const isAdmin = computed(() => authStore.hasRole(UserRole.ADMIN));
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.FINANCE));
const canCrossCompany = computed(() => canEdit.value || authStore.hasRole(UserRole.SUPERVISOR));
const canAddReceipt = computed(() => PAYMENT_SLIP_ROLES.some((r) => authStore.hasRole(r))); // #130，与后端 @Roles 同一份
// 出货后业务/主管可建结算单（与后端 @Roles 对齐）；确认/费用增删/核定仍限财务/管理
const canCreate = computed(() => canCrossCompany.value || authStore.hasRole(UserRole.BUSINESS));
const allowedCostIds = ref<number[]>([]);
const costCompanyOptions = computed(() => canCrossCompany.value ? companyOptions.value.filter(c =>
  Number(c.id) !== Number(currentCompany.value?.id) && allowedCostIds.value.includes(Number(c.id))) : []);

const loading = ref(false);
const saving = ref(false);
const route = useRoute();
const list = ref<any[]>([]);
const total = ref(0);
const stats = reactive({ pending: 0, loss: 0, recalc: 0 });
const onlyLoss = ref(false);
const onlyRecalc = ref(false);
// 徽标统计接口是 @Roles(ADMIN, FINANCE)。**先判角色再调**，别让别的角色每次打开结算页
// 都白挨一个 403（生产日志实证：19 次 403 全来自同一个业务账号反复进这一页）。
// catch 保留：角色矩阵将来若再收紧，这里也不该把整页拖挂。
const canSeeStats = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.FINANCE));
async function loadStats() {
  if (!canSeeStats.value) return;
  try {
    const res: any = await settlementApi.stats();
    Object.assign(stats, res?.data ?? {});
  } catch { /* 非财务角色无徽标 */ }
}
import {downloadLedger} from '@/utils/financeLedger';
const exportingList=ref(false);
async function downloadList(){
 if(exportingList.value)return;
 exportingList.value=true;
 try{await downloadLedger('settlement',settlementApi.list,{...query,...(onlyLoss.value?{loss:'1'}:{}),...(onlyRecalc.value?{needs_recalc:'1'}:{})});}
 catch(e:any){errToast(e.message||'导出失败，请重试');}
 finally{exportingList.value=false;}
}
const query = reactive({
  page: 1, size: 20, keyword: '',
  status: undefined as string | undefined,
  order_id: undefined as number | undefined,
});
// 返回列表时筛选条件、页码、调过的列宽保持原样（#139/#140，见 utils/listState.ts）
useListState('settlements', { query, onlyLoss, onlyRecalc });
const { tableRef: colTableRef, onHeaderDragend } = useColumnWidths('settlements');

async function load() {
  loading.value = true;
  try {
    const res = await settlementApi.list({
      ...query,
      ...(onlyLoss.value ? { loss: '1' } : {}),
      ...(onlyRecalc.value ? { needs_recalc: '1' } : {}),
    });
    loadStats();
    allowedCostIds.value = res?.allowed_cost_company_ids ?? [];
    list.value = res?.data ?? [];
    total.value = res?.data?.total ?? res?.total ?? 0;
  } finally { loading.value = false; }
}

// 点「搜索」/改筛选条件时页码归 1（B107）：翻到第 3 页再搜，结果不足 3 页会得到一张空表
function search() { query.page = 1; load(); }
function reset() {
  Object.assign(query, { keyword: '', status: undefined, order_id: undefined, page: 1 });
  onlyLoss.value = false;
  onlyRecalc.value = false;
  load();
}

// 关联订单下拉走后端搜索（B102）：进页面先摆最近一批，输入时按款号/订单号去后端搜
const linkedCostId = computed(() => {
  if (createForm.settlement_scope !== 'CROSS_COMPANY' || currentCompany.value?.name !== '南京达泰服装有限公司') return;
  return costCompanyOptions.value.find(c =>
    c.name === '江苏滔远体育户外用品有限公司' && Number(c.id) === createForm.cost_company_id)?.id;
});
const linkedSelection = ref<any>(null);
function orderLabel(o: any) {
  return [linkedCostId.value && (o.invoice_nos ? '[滔远原单]' : '[达泰]'),
    o.style_no?.trim() || '无款号', o.customer_po && 'PO ' + o.customer_po,
    o.bds_order_no && 'BDS ' + o.bds_order_no, o.order_no, o.invoice_nos].filter(Boolean).join(' · ');
}
const { options: orders, loading: ordersLoading, search: searchOrders } = useRemoteOptions<any>({
  fetch: async (kw) => {
    const cost = linkedCostId.value;
    const local = orderApi.list(listParams(kw)).then((r:any) => r.data ?? []);
    if (!cost) return local;
    const [remote, own] = await Promise.all([
      settlementApi.linkedOrders({cost_company_id: Number(cost),keyword:kw}),
      local.catch(() => []),
    ]);
    const rows = [...(remote?.data ?? []), ...own];
    const chosen = linkedSelection.value;
    if (!kw && chosen && Number(chosen.company_id) === Number(cost) && !rows.some(r=>Number(r.id)===Number(chosen.id)))
      rows.unshift(chosen);
    return rows;
  },
});
const loadOrders = () => searchOrders('');
onMounted(async () => {
  const oid = Number(window.history.state?.invoiceSettlementOrder);
  const cost = Number(window.history.state?.invoiceSettlementCost);
  if (oid || cost) window.history.replaceState({ ...window.history.state, invoiceSettlementOrder: null, invoiceSettlementCost:null }, '');
  await Promise.all([load(), loadOrders()]);
  if (Number.isSafeInteger(oid) && oid > 0 && canCreate.value) {
    try {
      if (cost) {
        createForm.settlement_scope = 'CROSS_COMPANY';
        createForm.cost_company_id = cost;
        if (Number(linkedCostId.value) !== cost) throw new Error('无对应双主体结算权限');
        const res = await settlementApi.linkedOrders({cost_company_id:cost,order_id:oid});
        const source = res.data?.find((o:{ id:number;company_id:number })=>Number(o.id)===oid && Number(o.company_id)===cost);
        if (!source) throw new Error('未找到已开票的滔远原订单');
        if (!orders.value.some(o=>Number(o.id)===oid)) orders.value.unshift(source);
      } else if (!orders.value.some(o => Number(o.id) === oid)) {
        const {data} = await orderApi.get(oid);
        if (!data || Number(data.id) !== oid) throw new Error('未找到本公司的订单');
        orders.value.unshift(data);
      }
      openCreate();
      createForm.order_id = oid;
    } catch (e: any) {
      resetCreateForm();
      errToast(e?.response?.data?.msg || '无法读取该订单，请核对订单归属和权限。');
    }
  }
  // 别的单据跳过来(/settlements/:id/view):自动打开该单详情
  const rid = Number(route.params.id);
  if (rid) {
    try { await viewDetail(rid); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '结算单不存在或已删除'); }
  }
});

// Detail
const detailVisible = ref(false);
const detailData = ref<any>(null);
const domestic = computed(()=>detailData.value?.cross_options?.domestic);
const pureDomestic = computed(()=>!!domestic.value && !domestic.value.mixed);
const domesticHint = computed(()=>{
  const d=domestic.value;
  if(!d)return '';
  if(d.issue)return d.issue;
  if(!d.complete)return '请在「出口发票 → 内销」核对分款金额并登记剩余人民币货款。';
  return d.mixed ? '请同步自营出口合同的收汇并核实汇率。' : '请核对内销实收，清除重复登记的收汇。';
});
const isCrossDetail = computed(() => detailData.value?.settlement_scope === 'CROSS_COMPANY');
const syncingCross = ref(false);
const detailContracts = ref<number[]>([]);
const detailInternal = ref<number[]>([]);
const detailStyle = ref('');
watch(detailData, detail => {
  detailContracts.value = [...(detail?.cross_options?.contractIds ?? [])];
  detailInternal.value = [...(detail?.cross_options?.internalFactoryIds ?? [])];
  detailStyle.value = detail?.cross_options?.styleNo ?? detail?.style_no ?? '';
});
function badgeClassFor(companyId: any): string {
  if (Number(companyId) === Number(detailData.value?.export_company_id)) return 'export';
  if (Number(detailData.value?.cost_company_id) === Number(companyId) && detailData.value?.cost_company_id != null) return 'cost';
  return 'other';
}
function sourceLabelFor(row: any): string {
  return row?.source_company_short_name || row?.source_company_name || '—';
}
async function viewDetail(id: number) {
  const res = await settlementApi.get(id);
  detailData.value = res?.data ?? res;
  detailVisible.value = true;
  loadChangeLogs();
}
const changeLogs = ref<any[]>([]);
const fieldLabel = (f: string) => ({
  exchange_rate: '结算汇率', invoice_amount_usd: '发票金额$', receipt_usd: '实际收汇$',
  freight_fee: '运杂费', express_fee: '快邮费', sample_fee: '打样费', other_fee: '其它费用',
  tax_refund: '出口退税', RECALC: '🔄 刷新付款汇总', REOPEN: '🔴 红冲重开(版本快照)',
  CROSS_COMPANY_SYNC: '🔄 同步双主体数据', PULL_INVOICE: '同步发票收汇',
} as Record<string, string>)[f] ?? f;
async function loadChangeLogs() {
  try {
    const res = await settlementApi.changeLogs(detailData.value.id);
    changeLogs.value = res?.data ?? [];
  } catch { changeLogs.value = []; }
}
async function reloadDetail() {
  const full = await settlementApi.get(detailData.value.id);
  detailData.value = full?.data ?? full;
  loadChangeLogs();
}
async function afterFinanceChange() { await reloadDetail(); await load(); }
async function reviewProfit() {
  const s = detailData.value;
  const noRefund = s.refund_status === 'ESTIMATED' && Number(s.estimated_refund) === 0;
  try { await ElMessageBox.confirm('请核实本批收入及成本均已完整归集。最终净利按实际可用人民币、内销实收、核实成本和自营出口退税计算。'+(noRefund?'本次同时确认本单无需退税。':''),'核定最终利润',{confirmButtonText:'财务确认'}); } catch { return; }
  try { await settlementApi.reviewProfit(s.id,noRefund); await afterFinanceChange(); ElMessage.success('财务已核定最终利润'); }
  catch(e:any) { errToast(e?.response?.data?.msg || '核定失败'); }
}

async function doReopen() {
  await settlementApi.reopen(detailData.value.id);
  await reloadDetail();
  ElMessage.success('已红冲重开，本单回到草稿可重算');
  load();
}
const hasReceiptRows = computed(() => (detailData.value?.receipts ?? []).length > 0);
const hasRatedReceipts = computed(() => {
  const rs = detailData.value?.receipts ?? [];
  return rs.length > 0 && rs.every((r: any) => r.exchange_rate != null && +r.exchange_rate > 0);
});
const costRowClass = ({ row }: { row: any }) => (row.included === 0 || row.pay_status === 'CONFIRMED' ? 'row-unpaid' : '');

// 刷新付款汇总（结算稿D：重取出货件数 + 按订单对账重建成本快照）
const refreshing = ref(false);
async function doRefreshCost() {
  refreshing.value = true;
  try {
    await settlementApi.refreshCost(detailData.value.id);
    await reloadDetail();
    ElMessage.success('付款汇总已刷新');
    load();
  } finally { refreshing.value = false; }
}

// 一键同步双主体数据（出口主体收入退税 + 成本主体面辅料/加工成本）
async function doSyncCross() {
  syncingCross.value = true;
  try {
    const stored = detailData.value.cross_options;
    const changes: Record<string, unknown> = {};
    if (detailStyle.value !== (stored?.styleNo ?? detailData.value.style_no ?? '')) changes.style_no = detailStyle.value.trim();
    if (detailContracts.value.join() !== (stored?.contractIds ?? []).join()) changes.manual_contract_ids = detailContracts.value;
    if (detailInternal.value.join() !== (stored?.internalFactoryIds ?? []).join()) changes.internal_factory_ids = detailInternal.value;
    await settlementApi.syncCrossCompany(detailData.value.id, changes);
    await reloadDetail();
    ElMessage.success('已同步双主体数据：出口主体收入退税 + 成本主体面辅料/加工成本');
    load();
  } catch (e: any) {
    errToast(e?.response?.data?.msg || '同步双主体数据失败');
  } finally { syncingCross.value = false; }
}

async function doRemoveCost(costId: number) {
  await settlementApi.removeCost(detailData.value.id, costId);
  await reloadDetail();
  ElMessage.success('成本行已删除');
  load();
}
async function doRemoveReceipt(receiptId: number) {
  await settlementApi.removeReceipt(detailData.value.id, receiptId);
  await reloadDetail();
  ElMessage.success('收汇记录已删除');
  load();
}

// 编辑结算单（草稿限定）
const editVisible = ref(false);
const editForm = reactive({
  settlement_scope: 'SINGLE' as 'SINGLE' | 'CROSS_COMPANY',
  cost_company_id: undefined as number | undefined,
  exchange_rate: undefined as number | undefined,
  invoice_amount_usd: undefined as number | undefined,
  receipt_usd: undefined as number | undefined,
  freight_fee: undefined as number | undefined,
  express_fee: undefined as number | undefined,
  sample_fee: undefined as number | undefined,
  other_fee: undefined as number | undefined,
  tax_refund: undefined as number | undefined,
  description: '',
});
const editModeChanged = computed(() => {
  const d = detailData.value;
  if (!d) return false;
  const oldScope = d.settlement_scope === 'CROSS_COMPANY' ? 'CROSS_COMPANY' : 'SINGLE';
  if (oldScope !== editForm.settlement_scope) return true;
  return editForm.settlement_scope === 'CROSS_COMPANY'
    && Number(d.cost_company_id ?? 0) !== Number(editForm.cost_company_id ?? 0);
});
function openEdit() {
  const d = detailData.value;
  Object.assign(editForm, {
    settlement_scope: d.settlement_scope === 'CROSS_COMPANY' ? 'CROSS_COMPANY' : 'SINGLE',
    cost_company_id: d.cost_company_id != null ? Number(d.cost_company_id) : undefined,
    exchange_rate: d.exchange_rate != null ? +d.exchange_rate : undefined,
    invoice_amount_usd: d.invoice_amount_usd != null ? +d.invoice_amount_usd : undefined,
    receipt_usd: d.receipt_usd != null ? +d.receipt_usd : undefined,
    freight_fee: d.freight_fee != null ? +d.freight_fee : undefined,
    express_fee: d.express_fee != null ? +d.express_fee : undefined,
    sample_fee: d.sample_fee != null ? +d.sample_fee : undefined,
    other_fee: d.other_fee != null ? +d.other_fee : undefined,
    tax_refund: d.tax_refund != null ? +d.tax_refund : undefined,
    description: d.description ?? '',
  });
  editVisible.value = true;
}
// 期间费用/出口退税是 NOT NULL default 0 的列：清空 = 0。el-input-number 清空给的是 null，
// 后端 `!= null` 才写 → 清空保存无效、只能手改成 0（B115）；这里把清空翻译成 0 发过去
const FEE_FIELDS = ['freight_fee', 'express_fee', 'sample_fee', 'other_fee', 'tax_refund'] as const;
async function doUpdate() {
  saving.value = true;
  try {
    const dto: Record<string, unknown> = { ...editForm };
    if (dto.settlement_scope === 'CROSS_COMPANY' && !dto.cost_company_id) {
      ElMessage.warning('请选择成本主体');
      return;
    }
    if (dto.settlement_scope !== 'CROSS_COMPANY') delete dto.cost_company_id;
    if (detailData.value.linked_order) {
      delete dto.exchange_rate;
      delete dto.invoice_amount_usd;
      delete dto.receipt_usd;
    }
    if (hasReceiptRows.value) delete dto.receipt_usd; // 已有逐笔收汇由后端累计
    for (const k of FEE_FIELDS) if (dto[k] == null) dto[k] = 0;
    await settlementApi.update(detailData.value.id, dto);
    await reloadDetail();
    ElMessage.success('已保存并重算');
    editVisible.value = false;
    load();
  } finally { saving.value = false; }
}

// 确认结算单要二次确认 + 防重（B161）
const confirmingId = ref<number | null>(null);
async function doConfirm(row: any) {
  if (confirmingId.value != null) return;
  try {
    await ElMessageBox.confirm(
      `确认结算单 ${row.settlement_no ?? ''}？确认后如需修改，${row.settlement_scope === 'CROSS_COMPANY' ? '核定最终利润前财务可在详情中' : '请管理员'}「红冲重开」。`,
      '确认结算', { confirmButtonText: '确认结算', cancelButtonText: '再看看', type: 'warning' },
    );
  } catch { return; }
  confirmingId.value = row.id;
  try {
    await settlementApi.confirm(row.id);
    ElMessage.success('已确认结算单');
    load();
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '确认失败');
  } finally { confirmingId.value = null; }
}

async function doRemove(id: number) {
  await settlementApi.remove(id);
  ElMessage.success('删除成功');
  load();
}

// 导出 Excel(导出/打印数据接口含成本/收汇/双主体来源标签;.xls)
async function exportRow(row: any) {
  try {
    const res: any = canCrossCompany.value ? await settlementApi.exportData(row.id) : await settlementApi.get(row.id);
    exportSettlementExcel(res.data ?? res);
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}

// Create
const createVisible = ref(false);
const createFormRef = ref<FormInstance>();
const createForm = reactive({
  settlement_scope: 'SINGLE' as 'SINGLE' | 'CROSS_COMPANY',
  cost_company_id: undefined as number | undefined,
  cross_style_no: '',
  manual_contract_ids: [] as number[],
  internal_factory_ids: [] as number[],
  order_id: undefined as number | undefined,
  shipment_ids: [] as number[],
  material_estimates: [] as any[],
  cost_sheet: undefined as import('@i9/types').CostSheetEdits | undefined,
  exchange_rate: undefined as number | undefined,
  invoice_amount_usd: undefined as number | undefined,
  receipt_usd: undefined as number | undefined,
  freight_fee: undefined as number | undefined,
  express_fee: undefined as number | undefined,
  sample_fee: undefined as number | undefined,
  other_fee: undefined as number | undefined,
  tax_refund: undefined as number | undefined,
  description: '',
  costs: [] as any[],
  currency: 'USD',   // #90：结算币种，选订单后按订单币种带入
});
const createRules: FormRules = {
  order_id: [{ required: true, message: '请输入订单ID', trigger: 'blur' }],
  cost_company_id: [{
    validator: (_rule, value, callback) => {
      if (createForm.settlement_scope === 'CROSS_COMPANY' && !value) callback(new Error('请选择成本主体'));
      else callback();
    },
    trigger: 'change',
  }],
};
const orderShipments = ref<any[]>([]);
function toggleBatch(id: number, on: boolean) {
  const i = createForm.shipment_ids.indexOf(id);
  if (on && i < 0) createForm.shipment_ids.push(id);
  if (!on && i >= 0) createForm.shipment_ids.splice(i, 1);
}
// #91：把「保存时会自动聚合成什么」提前显示出来。弹窗顶上写着会自动聚合、却什么都不显示，
// 业务只能理解成坏了（生产实证：该款号有 6 张已确认/已付款对账单、合计 3.7 万，界面一片空白）。
// 这里不改任何计算口径，只是把同一份聚合结果提前展示。
const costPreview = ref<any>(null);
const previewMasked = computed(() => costPreview.value?.paid_tax === null);
const previewLoading = ref(false);
const previewTotal = computed(() => (costPreview.value?.rows ?? [])
  .reduce((s: number, r: any) => s + (+r.amount || 0), 0));

// 跨公司合并结算：双主体资料预览（出口主体收入退税 + 成本主体成本/内部往来剔除）
const crossPreview = ref<any>(null);
const crossLoading = ref(false);
let crossPreviewSeq = 0;
let previewSeq = 0;
async function loadCrossPreview() {
  const orderId = createForm.order_id;
  const costCompanyId = createForm.cost_company_id;
  if (!orderId || !costCompanyId) { crossPreview.value = null; return; }
  const mine = ++crossPreviewSeq;
  crossLoading.value = true;
  try {
    const styleNo = createForm.cross_style_no.trim();
    const res: any = await settlementApi.crossCompanyPreview({
      order_id: Number(orderId),
      cost_company_id: Number(costCompanyId),
      ...(styleNo ? { style_no: styleNo } : {}),
      ...(createForm.internal_factory_ids.length ? { internal_factory_ids: createForm.internal_factory_ids.join(',') } : {}),
      ...(createForm.manual_contract_ids.length ? { contract_ids: createForm.manual_contract_ids.join(',') } : {}),
    });
    if (mine === crossPreviewSeq) crossPreview.value = res?.data ?? res;
  } catch {
    if (mine === crossPreviewSeq) crossPreview.value = null;
  } finally {
    if (mine === crossPreviewSeq) crossLoading.value = false;
  }
}
function onManualContractsChange(ids: number[]) {
  createForm.manual_contract_ids = ids;
  if (createForm.settlement_scope === 'CROSS_COMPANY' && createForm.order_id && createForm.cost_company_id) {
    void loadCrossPreview();
  }
}
// 仅有一个可用成本主体时直接带出，单主体仍为默认模式。
for (const form of [createForm, editForm]) {
  watch(() => form.settlement_scope, scope => {
    if (scope === 'SINGLE') form.cost_company_id = undefined;
    else if (!form.cost_company_id && costCompanyOptions.value.length === 1) {
      form.cost_company_id = Number(costCompanyOptions.value[0].id);
    }
  });
}
watch(linkedCostId, id => {
  if (linkedSelection.value && Number(linkedSelection.value.company_id) !== Number(id)) {
    linkedSelection.value = null;
    createForm.order_id = undefined;
  }
  orders.value = orders.value.filter(o => !o.invoice_nos);
  void loadOrders();
});
watch(() => [createForm.settlement_scope, createForm.cost_company_id], (next, previous) => {
  const scope = next[0];
  const costCompanyId = next[1];
  const prevScope = previous?.[0];
  if (previous?.[1] !== costCompanyId || scope !== 'CROSS_COMPANY') {
    createForm.manual_contract_ids = [];
    createForm.internal_factory_ids = [];
  }
  if (scope === 'CROSS_COMPANY') {
    // 切到跨公司模式时清掉单主体成本预览，避免旧快照留在界面上
    costPreview.value = null;
    previewLoading.value = false;
    previewSeq++;
    if (createForm.order_id && costCompanyId) void loadCrossPreview();
  } else {
    // 切回单主体：彻底清空跨公司预览与在途请求，并重新拉取单主体成本预览
    crossPreview.value = null;
    crossLoading.value = false;
    crossPreviewSeq++;
    if (prevScope === 'CROSS_COMPANY' && createForm.order_id) {
      void reloadSingleCostPreview(Number(createForm.order_id));
    }
  }
});

// 【请求序号】连续切两个订单，第一个响应更慢会把第二个订单的出货批/成本预览盖掉（B108）
async function reloadSingleCostPreview(oid: number) {
  if (!oid) { costPreview.value = null; return; }
  const mine = ++previewSeq;
  previewLoading.value = true;
  try {
    const r: any = await settlementApi.costPreview(oid);
    if (mine === previewSeq) costPreview.value = r?.data ?? r;
  } catch {
    if (mine === previewSeq) costPreview.value = null;
  } finally {
    if (mine === previewSeq) previewLoading.value = false;
  }
}
watch(() => createForm.order_id, async (oid) => {
  const mine = ++previewSeq;
  crossPreviewSeq++;
  crossPreview.value = null;
  crossLoading.value = false;
  linkedSelection.value = null;
  orderShipments.value = [];
  createForm.shipment_ids = [];
  createForm.material_estimates = [];
  createForm.cost_sheet = undefined;
  createForm.cross_style_no = '';
  createForm.manual_contract_ids = [];
  createForm.internal_factory_ids = [];
  costPreview.value = null;
  if (!oid) return;
  const linked = orders.value.find(o => o.invoice_nos && Number(o.id) === Number(oid)
    && Number(o.company_id) === Number(linkedCostId.value));
  if (linked) {
    linkedSelection.value = linked;
    Object.assign(createForm, { cross_style_no: linked.style_no || '', currency: linked.currency,
      receipt_usd: undefined, invoice_amount_usd: undefined, exchange_rate: undefined, costs: [] });
    await loadCrossPreview();
    return;
  }
  try {
    const res: any = await orderApi.get(oid);
    if (mine !== previewSeq) return;
    const od = res?.data ?? res;
    if (/(^|[^A-Z])RIACHUELO([^A-Z]|$)/i.test([od?.middleman_name,od?.buyer_name,od?.customer_name].join(' '))) {
      const cost=costCompanyOptions.value.find(c=>c.name==='江苏滔远体育户外用品有限公司');
      if (currentCompany.value?.name==='南京达泰服装有限公司' && cost) {
        createForm.settlement_scope='CROSS_COMPANY';
        createForm.cost_company_id=Number(cost.id);
        createForm.cross_style_no=od.style_no||'';
      } else ElMessage.warning('RIACHUELO 请在达泰办理跨公司结算，需具有滔远成本查看权限。');
    }
    orderShipments.value = od?.shipments ?? [];
    if (od?.currency) createForm.currency = od.currency;   // #90：币种默认跟订单走
  } catch { if (mine === previewSeq) orderShipments.value = []; }
  if (mine !== previewSeq) return;
  if (createForm.settlement_scope === 'CROSS_COMPANY') {
    crossPreview.value = null;
    if (createForm.cost_company_id) await loadCrossPreview();
    return;
  }
  previewLoading.value = true;
  try {
    const r: any = await settlementApi.costPreview(oid);
    if (mine === previewSeq) costPreview.value = r?.data ?? r;
  } catch { if (mine === previewSeq) costPreview.value = null; }
  finally { if (mine === previewSeq) previewLoading.value = false; }
});

// 款号累计视图(Q18)
const aggVisible = ref(false);
const aggStyleNo = ref('');
const aggData = ref<any>(null);
function openAggregate() { aggVisible.value = true; }
async function loadAggregate() {
  if (!aggStyleNo.value.trim()) { ElMessage.warning('请输入款号'); return; }
  const res: any = await settlementApi.aggregate({ style_no: aggStyleNo.value.trim() });
  aggData.value = res?.data ?? res;
}

function openCreate() { createVisible.value = true; }
function resetCreateForm() {
  Object.assign(createForm, {
    settlement_scope: 'SINGLE', cost_company_id: undefined, cross_style_no: '', manual_contract_ids: [], internal_factory_ids: [],
    order_id: undefined, shipment_ids: [], exchange_rate: undefined, invoice_amount_usd: undefined, receipt_usd: undefined,
    freight_fee: undefined, express_fee: undefined, sample_fee: undefined, other_fee: undefined,
    tax_refund: undefined, description: '', costs: [], currency: 'USD',
  });
  crossPreview.value = null;
  crossLoading.value = false;
  crossPreviewSeq++;
  costPreview.value = null;
  previewLoading.value = false;
}
// 展示辅助
const money = (v: any) => (v == null ? '—' : (+v).toFixed(2));
// 币种符号（#90 King：「结算里面的货币符号能选一下吗」）。
// 列名 invoice_amount_usd / receipt_usd 带 usd 是历史命名，存的是本单币种的金额，只改显示不动表结构。
const CURRENCIES = [
  { code: 'USD', symbol: '$' }, { code: 'CNY', symbol: '¥' }, { code: 'EUR', symbol: '€' },
  { code: 'GBP', symbol: '£' }, { code: 'JPY', symbol: 'JP¥' }, { code: 'HKD', symbol: 'HK$' },
];
const symbolOf = (code?: string) => CURRENCIES.find((c) => c.code === (code || 'USD'))?.symbol ?? (code || '');
const detailSym = computed(() => symbolOf(detailData.value?.currency));
const createSym = computed(() => symbolOf(createForm.currency));
const num4 = (v: any) => (v == null ? '—' : (+v).toFixed(4));
const periodFeeTotal = (d: any) =>
  (+(d?.freight_fee ?? 0)) + (+(d?.express_fee ?? 0)) + (+(d?.sample_fee ?? 0)) + (+(d?.other_fee ?? 0));
function addCostLine() { createForm.costs.push({ cost_name: '', amount: undefined, has_invoice: 1, tax_rate: 13 }); }
function removeCostLine(idx: number) { createForm.costs.splice(idx, 1); }
const syncInvoice = ref(true);
const canSyncInvoice = computed(() => canCrossCompany.value && createForm.settlement_scope === 'SINGLE'
  && !createForm.shipment_ids?.length && createForm.invoice_amount_usd == null
  && createForm.receipt_usd == null && createForm.exchange_rate == null);
const autoRevenue = computed(() => createForm.settlement_scope === 'CROSS_COMPANY' || (syncInvoice.value && canSyncInvoice.value));
const invoiceSource = computed(() => createForm.settlement_scope === 'CROSS_COMPANY' ? crossPreview.value : costPreview.value);
const invoiceCurrency = computed(() => invoiceSource.value?.invoice_currency);
watch([invoiceCurrency, autoRevenue], ([currency]) => {
  if (currency && createForm.invoice_amount_usd == null && createForm.receipt_usd == null && createForm.exchange_rate == null)
    createForm.currency = currency;
});
async function doCreate() {
  await createFormRef.value?.validate();
  if (autoRevenue.value && invoiceSource.value?.currency_issue) {
    ElMessage.warning(invoiceSource.value.currency_issue);
    return;
  }
  if (linkedSelection.value && (crossLoading.value || !crossPreview.value ||
      Number(crossPreview.value.order?.id) !== createForm.order_id ||
      Number(crossPreview.value.order?.company_id) !== Number(linkedCostId.value))) {
    ElMessage.warning('请先同步双主体数据，核对原订单后再保存');
    return;
  }
  if (createForm.settlement_scope === 'CROSS_COMPANY' && !createForm.cost_company_id) {
    ElMessage.warning('请选择成本主体');
    return;
  }
  saving.value = true;
  try {
    const payload: Record<string, unknown> = { ...createForm, settlement_scope: createForm.settlement_scope };
    if (createForm.settlement_scope === 'CROSS_COMPANY') {
      payload.cost_company_id = createForm.cost_company_id;
      if (createForm.cross_style_no.trim()) payload.cross_style_no = createForm.cross_style_no.trim();
      else delete payload.cross_style_no;
      if (createForm.manual_contract_ids.length) payload.manual_contract_ids = createForm.manual_contract_ids;
      else delete payload.manual_contract_ids;
    } else {
      delete payload.cost_company_id;
      delete payload.cross_style_no;
      delete payload.manual_contract_ids;
    }
    if (createForm.settlement_scope !== 'CROSS_COMPANY' || !createForm.internal_factory_ids.length) delete payload.internal_factory_ids;
    if (syncInvoice.value && canSyncInvoice.value) payload.sync_invoice = true;
    await settlementApi.create(payload);
    ElMessage.success('创建成功');
    createVisible.value = false;
    load();
  } finally { saving.value = false; }
}

// Add Cost (in detail)
const addCostVisible = ref(false);
const addCostFormRef = ref<FormInstance>();
const costForm = reactive({ cost_name: '', amount: undefined as number | undefined, has_invoice: 1 });
const costRules: FormRules = {
  cost_name: [{ required: true, message: '请填写费用名称', trigger: 'blur' }],
  amount: [{ required: true, message: '请填写金额', trigger: 'blur' }],
};
function openAddCost() {
  Object.assign(costForm, { cost_name: '', amount: undefined, has_invoice: 1 });
  addCostVisible.value = true;
}
async function doAddCost() {
  await addCostFormRef.value?.validate();
  saving.value = true;
  try {
    await settlementApi.addCost(detailData.value.id, costForm as any);
    const full = await settlementApi.get(detailData.value.id);
    detailData.value = full?.data ?? full;
    ElMessage.success('费用已添加');
    addCostVisible.value = false;
    load();
  } finally { saving.value = false; }
}

// Add Receipt (in detail)
const addReceiptVisible = ref(false);
const addReceiptFormRef = ref<FormInstance>();
const receiptForm = reactive({
  amount: undefined as number | undefined,
  receipt_date: '',
  exchange_rate: undefined as number | undefined,
  slip_url: '',
  remark: '',
});
const receiptRules: FormRules = {
  amount: [{ required: true, message: '请填写收汇金额', trigger: 'blur' }],
  receipt_date: [{ required: true, message: '请选择收汇日期', trigger: 'change' }],
};
function openAddReceipt() {
  Object.assign(receiptForm, { amount: undefined, receipt_date: '', exchange_rate: undefined, slip_url: '', remark: '' });
  addReceiptVisible.value = true;
}
async function doAddReceipt() {
  await addReceiptFormRef.value?.validate();
  saving.value = true;
  try {
    const dto: Record<string, unknown> = { ...receiptForm };
    if (!dto.exchange_rate) delete dto.exchange_rate;
    if (!dto.slip_url) delete dto.slip_url;
    await settlementApi.addReceipt(detailData.value.id, dto);
    await reloadDetail();
    ElMessage.success('收汇已登记');
    addReceiptVisible.value = false;
    load();
  } finally { saving.value = false; }
}

function settlementDetailActions(row: any): RowAction[] {
  return [
    { label: '编辑（补收汇/汇率/费用）', hidden: row.status !== 'DRAFT' || !canCrossCompany.value, run: openEdit },
    { label: '导出Excel', run: () => exportRow(row) },
    { label: '红冲重开', hidden: row.status !== 'CONFIRMED' || !(isAdmin.value ||
      (row.settlement_scope === 'CROSS_COMPANY' && authStore.hasRole(UserRole.FINANCE) && !row.profit_reviewed_at)), danger: true,
      confirm: '红冲重开：本单退回草稿重算，当前数字将以版本快照留痕。确认？', run: doReopen },
  ];
}
function settlementActions(row: any): RowAction[] {
  const hasRefund = ['PARTIAL', 'RECEIVED'].includes(row.refund_status);
  return [
    { label: '详情', run: () => viewDetail(row.id) },
    { label: '确认', hidden: row.status !== 'DRAFT' || !canEdit.value, loading: confirmingId.value === row.id, disabled: confirmingId.value != null, run: () => doConfirm(row) },
    { label: '导出Excel', run: () => exportRow(row) },
    { label: '删除', danger: true, hidden: row.status !== 'DRAFT' || !canEdit.value || !authStore.canMenu('settlements'),
      disabled: hasRefund, hint: hasRefund ? '已登记退税到账，不能删除' : undefined,
      confirm: '确认删除这张结算草稿？', run: () => doRemove(row.id) },
  ];
}
</script>

<style scoped>
.page-container { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.search-card :deep(.el-card__body) { padding: 16px 16px 0; }
.card-header { display: flex; justify-content: space-between; align-items: center; }
.pagination { margin-top: 16px; display: flex; justify-content: flex-end; }
.item-row { margin-bottom: 8px; }
.text-danger { color: #f56c6c; }
.text-success { color: #67c23a; }
.muted { color: var(--el-text-color-secondary); }
.badge-bar { display:flex; gap:18px; padding: 0 4px 12px; }
.unpaid-grey { color: var(--el-text-color-secondary); }
.batch-scope { display:flex; flex-wrap:wrap; gap:4px 14px; }
.hint-inline { font-size: 13px; color: var(--el-text-color-secondary); margin-left: 8px; }
:deep(.row-unpaid) { color: var(--el-text-color-disabled); background: var(--el-fill-color-lighter); }
.agg-hint { font-size: 13px; color: #3E8E7E; background: var(--el-fill-color-light); border-radius: 4px; padding: 8px 10px; margin-bottom: 12px; }
.company-badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 12px; font-weight: 600; line-height: 1.5; border: 1px solid transparent; white-space: nowrap; margin-left: 4px; }
.company-badge.export { background: #e8f1fb; color: #1d5fbf; border-color: #a9c9f5; }
.company-badge.cost { background: #fff2e3; color: #b65c14; border-color: #f3c58f; }
.company-badge.other { background: var(--el-fill-color); color: var(--el-text-color-secondary); border-color: var(--el-border-color-lighter); }
.cross-sync-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
.cross-sync-bar .hint-inline { margin-left: 0; }
</style>
