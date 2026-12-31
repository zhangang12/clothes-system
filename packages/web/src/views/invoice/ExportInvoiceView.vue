<template>
  <div class="page-container">
    <RuleHint v-if="view !== 'domestic'">拼柜<b>一票多款</b>:每款一行、金额为该款发票金额;逐笔收汇<b>按各款发票金额占比分摊</b>;在结算单点「同步发票收汇」即按订单份额拉取收汇。</RuleHint>
    <el-card class="search-card">
      <el-form inline @submit.prevent="search">
        <!-- #76 E：财务/管理员多一个「按客户应收」 -->
        <el-form-item v-if="canSeeReceivables">
          <el-radio-group v-model="view" @change="onViewChange">
            <el-radio-button value="list">发票</el-radio-button>
            <el-radio-button value="receivables">按客户应收</el-radio-button>
            <el-radio-button value="domestic">内销</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <template v-if="view === 'list'">
          <el-form-item label="关键词">
            <!-- #216 daisy：款号存在子表（一票多款），后端 findAll 已按发票号/客户/款号/PO/BDS 号片段检索；
                 提示里写明支持片段缩写，避免用户以为必须输完整款号 -->
            <el-input v-model="keyword" placeholder="发票号 / 客户 / 款号（支持后几位缩写）" clearable style="width:260px" @clear="search" />
          </el-form-item>
          <el-form-item v-if="customerFilter">
            <el-tag closable @close="clearCustomerFilter">客户：{{ customerFilter.name }}</el-tag>
          </el-form-item>
          <el-form-item>
            <el-button type="primary" :icon="Search" native-type="submit">搜索</el-button>
            <el-button :loading="exportingList" :disabled="loading || !list.length" @click="downloadList">导出 Excel</el-button>
          </el-form-item>
        </template>
      </el-form>
    </el-card>

    <!-- #76 E qiao「收款后上传水单，可统计出已收汇金额和未收汇金额」：每家客户已开票、已收汇、未收汇 -->
    <DomesticInvoices v-if="view === 'domestic' && canSeeReceivables" />
    <el-card v-if="view === 'receivables'" v-loading="recLoading">
      <template #header>
        <div class="card-header"><span>按客户应收（同币种相加，不同币种分开）</span>
          <el-button type="primary" plain :disabled="recLoading || !receivables.length" :loading="exportingRec" @click="downloadRec">导出 Excel</el-button>
        </div>
      </template>
      <div class="table-bar">
        <TableColumnScroll :table="receivableTable" />
        <TableColumnConfig :state="recCols" />
      </div>
      <el-table class="business-list-table" ref="receivableTable" :data="receivables" border stripe empty-text="还没有出口发票">
        <el-table-column prop="customer" label="客户" min-width="146" show-overflow-tooltip />
        <el-table-column v-if="recCols.isVisible('currency')" prop="currency" label="币种" width="60" align="center" />
        <el-table-column v-if="recCols.isVisible('invoice_count')" prop="invoice_count" label="发票张数" width="80" align="right" />
        <el-table-column v-if="recCols.isVisible('invoiced')" label="已开票" width="110" align="right"><template #default="{ row }"><span class="num-nowrap">{{ money(row.invoiced) }}</span></template></el-table-column>
        <el-table-column v-if="recCols.isVisible('received')" label="已收汇" width="110" align="right"><template #default="{ row }"><span class="num-nowrap">{{ money(row.received) }}</span></template></el-table-column>
        <el-table-column v-if="recCols.isVisible('domestic_offset')" label="内销抵减" width="98" align="right"><template #default="{ row }"><span class="num-nowrap">{{ money(row.domestic_offset||0) }}</span></template></el-table-column>
        <el-table-column v-if="recCols.isVisible('confirmed_fee')" label="本公司扣费" width="106" align="right"><template #default="{ row }"><span class="num-nowrap">{{ money(row.confirmed_fee) }}</span></template></el-table-column>
        <el-table-column v-if="recCols.isVisible('outstanding')" label="客户待收余额" width="116" align="right">
          <template #default="{ row }"><span class="num-nowrap" :class="{ 'rec-open': row.outstanding > 0.01 }">{{ money(row.outstanding) }}</span></template>
        </el-table-column>
        <el-table-column v-if="recCols.isVisible('open_count')" label="未收齐的发票" width="144" show-overflow-tooltip>
          <template #default="{ row }">
            <template v-if="row.open_count">{{ row.open_count }} 张<span v-if="row.oldest_open_date" class="rec-sub">，最早 {{ row.oldest_open_date }}</span></template>
            <span v-else class="rec-sub">{{ row.confirmed_fee ? '均已结清' : '都已收齐' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" class-name="doc-action-cell" width="76" fixed="right">
          <template #default="{ row }"><el-button link type="primary" size="small" @click="showCustomerInvoices(row)">看发票</el-button></template>
        </el-table-column>
      </el-table>
      <div v-if="recTotals.length" class="rec-total">
        合计：<span v-for="t in recTotals" :key="t.currency" class="rec-total-item">{{ t.currency }} 已开票 {{ money(t.invoiced) }} · 已收汇 {{ money(t.received) }} · 内销抵减 {{ money(t.domestic_offset) }} · 本公司扣费 {{ money(t.confirmed_fee) }} · 待收余额 {{ money(t.outstanding) }}</span>
      </div>
    </el-card>

    <el-card v-show="view === 'list'">
      <template #header>
        <div class="card-header">
          <span>出口发票 <small class="register-note">每款一行，结汇按整张发票逐笔列示</small></span>
          <el-button v-if="canEdit" type="primary" :icon="Plus" @click="openCreate">登记发票</el-button>
        </div>
      </template>

      <div class="table-bar">
        <TableColumnScroll :table="invoiceTable" />
        <TableColumnConfig :state="invCols" />
      </div>
      <el-table class="business-list-table invoice-register" ref="invoiceTable" :data="registerRows" row-key="key"
        :span-method="registerSpan" v-loading="loading" border>
        <el-table-column prop="invoice.invoice_no" label="出口合同号" width="142" :fixed="smallScreen ? false : 'left'">
          <template #default="{ row }"><span class="num-nowrap">{{ row.invoice.invoice_no }}</span></template>
        </el-table-column>
        <el-table-column prop="item.style_no" label="款号" min-width="126" show-overflow-tooltip>
          <template #default="{ row }">{{ row.item?.style_no || '—' }} <small class="issued-ref" v-if="row.item?.issued_refs && row.item.issued_refs.style_no !== row.item.style_no">开票时 {{ row.item.issued_refs.style_no || '未填' }}</small>
            <el-tag v-if="row.item?.order_company_name" type="warning" size="small">{{ row.item.order_company_name }}订单</el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('po_no')" prop="item.po_no" label="PO号" min-width="112" show-overflow-tooltip>
          <template #default="{ row }">{{ row.item?.po_no || '—' }} <small class="issued-ref" v-if="row.item?.issued_refs && row.item.issued_refs.po_no !== row.item.po_no">开票时 {{ row.item.issued_refs.po_no || '未填' }}</small></template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('bds_order_no')" prop="item.bds_order_no" label="BDS订单号" min-width="126" show-overflow-tooltip>
          <template #default="{ row }">{{ row.item?.bds_order_no || '—' }} <small class="issued-ref" v-if="row.item?.issued_refs && row.item.issued_refs.bds_order_no !== row.item.bds_order_no">开票时 {{ row.item.issued_refs.bds_order_no || '未填' }}</small></template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('etd')" prop="invoice.etd" label="船期（ETD）" width="116">
          <template #default="{ row }"><span class="num-nowrap">{{ row.invoice.etd || '—' }}</span></template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('freight')" prop="item.freight" label="运费" width="90" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ optionalAmount(row.item?.freight) }}</span></template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('po_order_qty')" prop="item.po_order_qty" label="下单数量" width="94" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ invoiceOrderQty(row.item) ?? '—' }}</span></template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('quantity')" prop="item.quantity" label="开票数量" width="94" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ row.item?.quantity ?? '—' }}</span></template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('unit_price')" prop="item.unit_price" label="客人单价" width="98" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ optionalAmount(row.item?.unit_price) }}</span></template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('amount')" prop="item.amount" label="总价" min-width="132" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ row.item?.amount != null ? (row.invoice.currency || 'USD') + ' ' + optionalAmount(row.item.amount) : '—' }}</span></template>
        </el-table-column>
        <template v-if="invCols.isVisible('conversions')">
          <el-table-column v-for="stage in conversionColumns" :key="stage.type" :label="stage.label" align="center">
            <el-table-column label="结汇金额" width="154" align="right" class-name="fx-cell">
              <template #default="{ row }">
                <div v-for="entry in row.conversions[stage.type]" :key="entry.id" class="fx-entry">
                  <span>{{ row.invoice.currency || 'USD' }} {{ optionalAmount(entry.conversion_amount) }}</span>
                  <small v-if="entry.conversion_cny != null">CNY {{ money(entry.conversion_cny) }}</small>
                </div>
                <span v-if="!row.conversions[stage.type].length">—</span>
              </template>
            </el-table-column>
            <el-table-column label="汇率" width="84" align="right" class-name="fx-cell">
              <template #default="{ row }">
                <div v-for="entry in row.conversions[stage.type]" :key="entry.id" class="fx-entry">{{ entry.conversion_rate != null ? Number(entry.conversion_rate).toFixed(4) : '—' }}</div>
                <span v-if="!row.conversions[stage.type].length">—</span>
              </template>
            </el-table-column>
            <el-table-column label="结汇时间" width="112" align="center" class-name="fx-cell">
              <template #default="{ row }">
                <div v-for="entry in row.conversions[stage.type]" :key="entry.id" class="fx-entry">{{ entry.conversion_date || '—' }}</div>
                <span v-if="!row.conversions[stage.type].length">—</span>
              </template>
            </el-table-column>
          </el-table-column>
        </template>
        <el-table-column v-if="invCols.isVisible('invoice_date')" prop="invoice.invoice_date" label="开票日期" width="114">
          <template #default="{ row }"><span class="num-nowrap">{{ row.invoice.invoice_date || '—' }}</span></template>
        </el-table-column>
        <!-- 抬头客户（与「按客户应收」统计口径完全一致） -->
        <el-table-column v-if="invCols.isVisible('customer_name')" prop="invoice.customer_name" label="抬头客户" min-width="210" show-overflow-tooltip>
          <template #default="{ row }">
            <div class="customer-title">
              <span>{{ row.invoice.customer_name || row.invoice.customer_label || '—' }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('items_summary')" label="款项行" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            {{ (row.invoice.items ?? []).map((it: any) => `${it.style_no ?? '款'}:${amountText(Number(it.amount))}`).join(' / ') || '—' }}
          </template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('total_amount')" prop="invoice.total_amount" label="发票总额" min-width="134" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ row.invoice.currency || 'USD' }} {{ amountText(Number(row.invoice.total_amount)) }}</span></template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('receipt_total')" label="已收汇" min-width="178" align="right">
          <template #default="{ row }">
            <span class="receipt-cell">
              <span class="num-nowrap">{{ row.invoice.currency || 'USD' }} {{ amountText(Number(row.invoice.receipt_total ?? 0)) }}</span>
              <el-tag :type="row.invoice.receipt_balance > 0.01 ? 'warning' : 'success'" size="small">{{ row.invoice.collection_status }}</el-tag>
            </span>
          </template>
        </el-table-column>
        <el-table-column v-if="invCols.isVisible('confirmed_fee')" label="本公司扣费" min-width="118" align="right"><template #default="{ row }"><span class="num-nowrap">{{ money(row.invoice.confirmed_fee) }}</span></template></el-table-column>
        <el-table-column v-if="invCols.isVisible('domestic_offset')" label="内销抵减" min-width="112" align="right"><template #default="{ row }"><span class="num-nowrap">{{ money(row.invoice.domestic_offset||0) }}</span></template></el-table-column>
        <el-table-column v-if="invCols.isVisible('receipt_balance')" label="客户待收余额" min-width="136" align="right"><template #default="{ row }"><span class="num-nowrap">{{ money(row.invoice.receipt_balance) }}</span></template></el-table-column>
        <el-table-column v-if="invCols.isVisible('deposit_rate')" label="收款约定" width="136"><template #default="{ row }"><span class="num-nowrap">{{ row.invoice.deposit_rate == null ? '普通收款' : '预付 ' + Number(row.invoice.deposit_rate) + '% ＋ 尾款' }}</span></template></el-table-column>
        <!-- 操作列：桌面 3 个直显按钮+更多；窄屏只直显主操作，其余收进「更多」并收窄列，
             避免「详情/收汇 / 单票核对 / 修改归属客户 / 更多」在窄屏互相挤压成「详情/...」 -->
        <!-- 窄表遵循全局 .business-list-table 设计：不冻结右列，整行横向滚动；操作列收窄+少于直显按钮，
             滚动到最右时「详情/收汇 + 更多」完整显示，不再被压成「详情/...」 -->
        <el-table-column label="操作" :fixed="smallScreen ? false : 'right'" class-name="doc-action-cell" :width="smallScreen ? 156 : 230">
          <template #default="{ row }">
            <RowActions :direct-count="smallScreen ? 1 : 2" :items="invoiceRowActions(row)" :context="row.invoice.invoice_no" transfer-kind="export_invoice" :source="row.invoice" @transferred="afterTransfer" />
          </template>
        </el-table-column>
      </el-table>

      <div class="pagination">
        <el-pagination v-model:current-page="page" v-model:page-size="size" :total="total"
          :page-sizes="[10, 20, 50]" layout="total, sizes, prev, pager, next" @change="load" />
      </div>
    </el-card>

    <!-- 登记发票 -->
    <el-dialog v-model="createVisible" :title="editing ? '修改出口发票' : '登记出口发票'" width="min(1080px, 96vw)"
      :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" append-to-body @close="invalidateImport">
      <div v-if="costOrderSource" class="invoice-source">
        <b>订单所属公司</b>
        <el-radio-group :model-value="orderSourceId || 0" size="small" :disabled="importing || saving" @change="changeOrderSource">
          <el-radio-button :value="0">达泰</el-radio-button>
          <el-radio-button :value="costOrderSource">滔远</el-radio-button>
        </el-radio-group>
        <span v-if="orderSourceId">发票、收汇和退税登记在达泰。订单、合同及成本保留在滔远。每个 PO 单独一行。</span>
        <span v-else>如需关联滔远订单，请在上传附件或选单前切换。</span>
      </div>
      <div class="invoice-import">
        <div><b>发票附件</b><small>支持 Excel、图片和 PDF，单个文件最大 20 MB。上传后可核对、修改识别结果。</small></div>
        <div><el-button size="small" @click="exportInvoiceTemplate">下载 Excel 模板</el-button>
          <el-button size="small" type="primary" plain :loading="importing" :disabled="saving" @click="fileInput?.click()">上传并识别</el-button>
          <input ref="fileInput" hidden type="file" accept=".xlsx,.xls,.png,.jpg,.jpeg,.webp,.pdf" @change="importSource" /></div>
        <el-link v-if="form.source_url" type="primary" @click="preview?.open(form.source_url,'出口发票原件')">查看已上传原件</el-link>
        <div v-if="importNotes.length" class="import-notes" role="status">
          <div v-for="note in importNotes" :key="note">{{ note }}</div>
          <el-checkbox v-model="checkedImport">已按原件核对以上项目</el-checkbox>
        </div>
      </div>
      <el-alert v-if="currencyIssue || formError" type="error" :title="currencyIssue || formError" :closable="false" show-icon class="form-error" />
      <!-- 需求5：抬头客户与「按客户应收」归属客户错位、或上传识别未匹配到客户时醒目提示（不阻断保存，保存前再确认） -->
      <el-alert v-if="customerAlertText" type="warning" :title="customerAlertText" :closable="false" show-icon class="customer-warning" />
      <el-form :model="form" label-width="132px" :disabled="importing || saving">
        <el-form-item label="出口合同号" required>
          <el-input v-model="form.invoice_no" placeholder="唯一" />
        </el-form-item>
        <el-row :gutter="16">
          <el-col :xs="24" :sm="12">
            <el-form-item label="开票日期">
              <el-date-picker v-model="form.invoice_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item class="etd-field" label="船期（ETD）" label-width="100px" title="预计开船日期（ETD）">
              <el-date-picker v-model="form.etd" aria-label="预计开船日期（ETD）" type="date" value-format="YYYY-MM-DD" placeholder="选填" clearable style="width:100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :xs="24" :sm="12">
            <!-- #76 E：挂上客户才进得了「按客户应收」；不选时按款项行订单的客户带出（订单都属于同一家时） -->
            <el-form-item label="客户（应收归类）" label-width="118px" :class="{ 'customer-owner-mismatch': !!customerAlertText }">
              <el-select v-model="form.customer_id" filterable remote clearable :remote-method="searchCustomers" :loading="customersLoading"
                placeholder="不选按订单的客户带出" style="width:100%" @change="onPickCustomer">
                <el-option v-if="form.customer_id && !customers.some(c => Number(c.id) === form.customer_id)"
                  :value="form.customer_id" :label="selectedCustomerLabel || ('已关联客户 #' + form.customer_id)" />
                <el-option v-for="c in customers" :key="c.id" :label="c.name" :value="Number(c.id)" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="抬头客户">
              <el-input v-model="form.customer_name" placeholder="不填用客户的英文全称" />
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item label="备注">
              <el-input v-model="form.remark" />
            </el-form-item>
          </el-col>
        </el-row>
        <h3 class="section-title">款项明细 <small>{{ form.currency }}</small></h3>
        <div v-fit-table class="item-grid">
          <div class="line-grid line-head" aria-hidden="true">
            <span>关联订单 / 订单数量</span><span>款号 / PO号 / BDS订单号</span><span>开票件数</span><span>客人单价</span><span>货值总价</span><span>运费</span><span></span>
          </div>
          <div v-for="(it, idx) in form.items" :key="it.key" class="line-grid item-row">
            <div class="order-cell">
              <label class="mobile-label">关联订单</label>
              <el-select v-model="it.order_id" filterable remote reserve-keyword clearable :remote-method="searchOrders" :loading="ordersLoading"
                aria-label="关联订单" placeholder="搜索款号、PO、BDS 或订单号" @change="(v: any) => onPickOrder(it, v)">
                <el-option v-if="it.order_id && !orders.some(o => Number(o.id) === Number(it.order_id))"
                  :value="it.order_id" :label="it.order_label || '已关联订单'" />
                <el-option v-for="o in orders" :key="o.id" :label="[o.style_no || '无款号', o.po_no ? 'PO ' + o.po_no : o.po_options?.length > 1 && o.po_options.length + ' 个 PO', o.bds_order_no && 'BDS ' + o.bds_order_no, o.order_no].filter(Boolean).join(' · ')" :value="o.id" />
              </el-select>
              <small class="order-qty">{{ it.po_options?.length > 1 ? '该 PO 下单数量' : '订单数量' }}　{{ it.order_qty ?? '—' }}</small>
              <small v-if="needsPo(it)" class="order-qty po-required">{{ it.po_no ? '请核对 PO ' + it.po_no + ' 和 BDS 订单号' : '请选择本行对应的 PO 号' }}</small>
            </div>
            <div class="item-refs"><label class="mobile-label">款号 / PO号 / BDS订单号</label>
              <el-input v-model="it.style_no" aria-label="款号" placeholder="款号" />
              <el-select v-if="it.po_options?.length > 1" :model-value="needsPo(it) ? '' : it.po_no" filterable clearable
                aria-label="PO号" placeholder="选择 PO 号" @change="onPickPo(it, $event)">
                <el-option v-for="po in it.po_options" :key="po.po_no" :label="po.po_no" :value="po.po_no" :disabled="!po.po_no">
                  {{ po.po_no || '请先在订单中补全 PO 号' }}{{ po.bds_order_no ? ' · BDS ' + po.bds_order_no : '' }}{{ po.order_qty != null ? ' · ' + po.order_qty + ' 件' : '' }}
                  {{ po.currency ? ' · ' + po.currency + ' ' + optionalAmount(po.unit_price) : '' }}
                </el-option>
              </el-select>
              <el-input v-else v-model="it.po_no" aria-label="PO号" placeholder="PO号" />
              <el-input v-model="it.bds_order_no" aria-label="BDS订单号" placeholder="BDS订单号" maxlength="100"
                :readonly="it.po_options?.length > 1 && !needsPo(it)" />
            </div>
            <div><label class="mobile-label">开票件数</label><el-input-number v-model="it.quantity" aria-label="开票件数" placeholder="本票件数" :min="1" :precision="0" :controls="false" @change="suggestAmount(it)" /></div>
            <div><label class="mobile-label">客人单价</label><el-input-number v-model="it.unit_price" aria-label="客人单价" placeholder="单价" :min="0.0001" :precision="4" :controls="false" @change="suggestAmount(it)" />
              <small v-if="it.po_currency && it.po_currency !== form.currency" class="order-qty po-required">PO 币种 {{ it.po_currency }}</small>
            </div>
            <div><label class="mobile-label">货值总价</label><el-input-number v-model="it.amount" aria-label="货值总价" :disabled="Number(it.quantity) > 0 && Number(it.unit_price) > 0" :placeholder="'金额 ' + form.currency" :min="0.0001" :precision="4" :controls="false" /></div>
            <div><label class="mobile-label">运费</label><el-input-number v-model="it.freight" aria-label="运费" placeholder="选填" :min="0" :precision="4" :controls="false" /></div>
            <div class="line-action"><el-button link type="danger" :aria-label="'删除第 ' + (idx + 1) + ' 行'" @click="removeItem(idx)">删除行</el-button></div>
          </div>
        </div>
        <p class="entry-note">货值按本票件数和客人单价计算，运费单列。仅有开票金额时，可直接填写货值总价。</p>
        <div class="invoice-total"><el-button @click="form.items.push(newItem())">+ 加款项行</el-button>
          <span v-if="currencyIssue" class="po-required">不同币种请分开登记</span>
          <span v-else>发票总额（{{ form.currency }}） <b>{{ amountText(itemsTotal) }}</b></span>
        </div>
        <h3 class="section-title">收款约定</h3>
        <el-radio-group :model-value="splitPayment ? 'split' : 'regular'" aria-label="收款约定" @change="setPaymentTerms">
          <el-radio-button value="regular">普通收款</el-radio-button><el-radio-button value="split">预付款和尾款</el-radio-button>
        </el-radio-group>
        <div v-if="splitPayment" class="terms-fields">
          <el-form-item label="预付比例" label-width="80px">
            <el-input-number v-model="form.deposit_rate" aria-label="预付比例" :min="0.01" :max="99.99" :precision="2" :controls="false" /><span class="percent-unit">%</span>
          </el-form-item>
          <template v-if="!currencyIssue"><span>应收预付款 <b>{{ amountText(plannedDeposit) }}</b></span><span>应收尾款 <b>{{ amountText(plannedBalance) }}</b></span></template>
        </div>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="importing || !!currencyIssue" @click="doCreate">保存</el-button>
      </template>
    </el-dialog>

    <!-- 详情/收汇 -->
    <el-dialog v-model="detailVisible" title="发票详情 · 逐笔收汇" width="min(1100px, 96vw)" destroy-on-close>
      <template #header="{ titleId, titleClass }">
        <DialogHeading :title-id="titleId" :title-class="titleClass" title="发票详情 · 逐笔收汇" :reference="detail ? '出口合同号 ' + detail.invoice_no : ''">
          <RowActions v-if="detail" toolbar :direct-count="2" :items="invoiceDetailActions(detail)" :context="detail.invoice_no"
            transfer-kind="export_invoice" :source="detail" @transferred="afterTransfer" />
        </DialogHeading>
      </template>
      <template v-if="detail">
        <InvoiceChecklist :key="detail.id" :invoice-id="Number(detail.id)" :can-archive="canRecordReceipt"
          :default-expanded="checklistExpanded" :refresh-key="checkRefreshKey" @action="handleCheckAction" @archived="afterArchive" />
        <CompanyAssignmentHistory kind="export_invoice" :doc-id="detail.id" />
        <p v-if="canEdit && (!canMaintain(detail) || blockReason(detail))" class="dialog-action-note">
          {{ blockReason(detail) || '此发票由其他人员登记，可联系经办人或财务修改。' }}
        </p>
        <el-descriptions :column="smallScreen ? 1 : 3" border size="small">
          <el-descriptions-item label="出口合同号">{{ detail.invoice_no }}</el-descriptions-item>
          <el-descriptions-item label="开票日期">{{ detail.invoice_date || '—' }}</el-descriptions-item>
          <el-descriptions-item label="预计开船日期（ETD）">{{ detail.etd || '—' }}</el-descriptions-item>
          <el-descriptions-item v-if="detail.source_url" label="发票原件"><el-link type="primary" @click="preview?.open(detail.source_url,'出口发票原件')">查看附件</el-link></el-descriptions-item>
          <el-descriptions-item label="发票总额">{{ detail.currency || 'USD' }} {{ amountText(Number(detail.total_amount)) }}</el-descriptions-item>
          <el-descriptions-item label="银行实收">{{ detail.currency }} {{ money(detail.receipt_total) }}</el-descriptions-item>
          <el-descriptions-item label="本公司已核实扣费">{{ detail.currency }} {{ money(detail.confirmed_fee) }}</el-descriptions-item>
          <el-descriptions-item v-if="detail.domestic_offset" label="内销抵减">USD {{ money(detail.domestic_offset) }}</el-descriptions-item>
          <el-descriptions-item label="客户待收余额">{{ detail.currency }} {{ money(detail.receipt_balance) }} · {{ detail.collection_status }}</el-descriptions-item>
        </el-descriptions>
        <h3 id="invoice-check-items" class="section-title">款项明细 <small>{{ detail.currency || 'USD' }}</small></h3>
        <TableColumnScroll :table="detailItemTable" />
        <el-table ref="detailItemTable" :data="detail.items" border size="small" empty-text="暂无款项">
          <el-table-column prop="style_no" label="款号" min-width="133"><template #default="{ row }">{{ row.style_no || '—' }} <small class="issued-ref" v-if="row?.issued_refs && row.issued_refs.style_no !== row.style_no">开票时 {{ row.issued_refs.style_no || '未填' }}</small></template></el-table-column>
          <el-table-column label="订单号" min-width="135"><template #default="{ row }">
            <el-tag v-if="row.order_company_name" type="warning" size="small">{{ row.order_company_name }}</el-tag>
            {{ row.order_restricted ? '需双主体权限' : row.order_no || (row.order_id ? '原订单失效，请核对' : '—') }}
          </template></el-table-column>
          <el-table-column label="下单数量" width="94" align="right"><template #default="{ row }">{{ invoiceOrderQty(row) ?? '—' }}</template></el-table-column>
          <el-table-column label="PO号" min-width="102"><template #default="{ row }">{{ row.po_no || '—' }} <small class="issued-ref" v-if="row?.issued_refs && row.issued_refs.po_no !== row.po_no">开票时 {{ row.issued_refs.po_no || '未填' }}</small></template></el-table-column>
          <el-table-column label="BDS订单号" min-width="121"><template #default="{ row }">{{ row.bds_order_no || '—' }} <small class="issued-ref" v-if="row?.issued_refs && row.issued_refs.bds_order_no !== row.bds_order_no">开票时 {{ row.issued_refs.bds_order_no || '未填' }}</small></template></el-table-column>
          <el-table-column label="开票数量" width="94" align="right"><template #default="{ row }">{{ row.quantity ?? '—' }}</template></el-table-column>
          <el-table-column label="客人单价" width="90" align="right"><template #default="{ row }">{{ optionalAmount(row.unit_price) }}</template></el-table-column>
          <el-table-column label="货值总价" width="110" align="right"><template #default="{ row }">{{ amountText(Number(row.amount)) }}</template></el-table-column>
          <el-table-column label="运费" width="88" align="right"><template #default="{ row }">{{ optionalAmount(row.freight) }}</template></el-table-column>
          <el-table-column label="占比" min-width="64" align="right">
            <template #default="{ row }">{{ +detail.total_amount ? ((+row.amount / +detail.total_amount) * 100).toFixed(1) + '%' : '—' }}</template>
          </el-table-column>
        </el-table>
        <template v-if="detail.deposit_rate != null">
          <h3 class="section-title">收款约定 <small>{{ detail.currency || 'USD' }}</small></h3>
          <el-table :data="paymentStages" border size="small">
            <el-table-column prop="name" label="款项" min-width="125" />
            <el-table-column label="约定应收" align="right"><template #default="{ row }">{{ optionalAmount(row.due) }}</template></el-table-column>
            <el-table-column label="实际已收" align="right"><template #default="{ row }">{{ optionalAmount(row.received) }}</template></el-table-column>
            <el-table-column label="本公司扣费" align="right"><template #default="{ row }">{{ money(row.fee) }}</template></el-table-column>
            <el-table-column label="尚未收取" align="right"><template #default="{ row }">{{ optionalAmount(row.remaining) }}</template></el-table-column>
          </el-table>
        </template>
        <div class="section-toolbar">
          <h3 id="invoice-check-receipts" class="section-title">逐笔收汇与结汇</h3>
          <el-button v-if="canRecordReceipt && !detail.domestic_offset" size="small" type="primary" @click="openReceipt()">登记收汇</el-button>
        </div>
        <TableColumnScroll :table="receiptTable" />
        <el-table ref="receiptTable" :data="detail.receipts" border size="small" empty-text="尚未登记收汇">
          <el-table-column label="款项" width="90"><template #default="{ row }">{{ receiptName(row.receipt_type) }}</template></el-table-column>
          <el-table-column prop="receipt_date" label="收款日期" width="105" />
          <el-table-column :label="'实收（' + (detail.currency || 'USD') + '）'" min-width="110" align="right">
            <template #default="{ row }">{{ amountText(Number(row.amount)) }}</template>
          </el-table-column>
          <el-table-column label="收汇汇率" min-width="86" align="right"><template #default="{ row }">{{ row.exchange_rate != null ? Number(row.exchange_rate).toFixed(4) : '—' }}</template></el-table-column>
          <el-table-column label="结汇日期" width="105"><template #default="{ row }">{{ row.conversion_date || '—' }}</template></el-table-column>
          <el-table-column :label="'结汇（' + (detail.currency || 'USD') + '）'" min-width="105" align="right"><template #default="{ row }">{{ optionalAmount(row.conversion_amount) }}</template></el-table-column>
          <el-table-column label="结汇汇率" min-width="87" align="right"><template #default="{ row }">{{ row.conversion_rate != null ? Number(row.conversion_rate).toFixed(4) : '—' }}</template></el-table-column>
          <el-table-column label="折合人民币" min-width="110" align="right"><template #default="{ row }">{{ optionalAmount(row.conversion_cny) }}</template></el-table-column>
          <el-table-column label="可用人民币" min-width="110" align="right"><template #default="{ row }">{{ optionalAmount(row.available_cny) }}</template></el-table-column>
          <el-table-column label="水单" width="65" align="center">
            <template #default="{ row }"><el-link v-if="row.slip_url" type="primary" @click="preview?.open(row.slip_url, '收汇水单')">查看</el-link><span v-else>—</span></template>
          </el-table-column>
          <el-table-column prop="remark" label="备注" min-width="100" show-overflow-tooltip />
          <el-table-column label="扣费核实" min-width="190">
            <template #default="{ row }">
              <div v-for="f in visibleFees(row)" :key="f.fee_type" class="fee-line">
                <b>{{ INVOICE_FEE_LABEL[f.fee_type] }} {{ money(f.amount) }}</b>
                <span>{{ f.status === 'PENDING' ? '待财务核实' : '已核实' }} · {{ payerLabel[f.payer] }}<template v-if="f.status === 'CONFIRMED' && f.operator_name"> · {{ f.operator_name }}</template></span>
                <span v-if="f.proof_ref">凭证 {{ f.proof_ref }}</span>
              </div>
              <el-button v-if="canRecordReceipt" link type="primary" size="small" @click="openFee(row)">{{ canSeeReceivables ? '核实扣费' : '登记扣费' }}</el-button>
              <span v-else-if="!visibleFees(row).length">—</span>
            </template>
          </el-table-column>
          <el-table-column v-if="canRecordReceipt" label="操作" :fixed="smallScreen ? false : 'right'" class-name="doc-action-cell" width="152">
            <template #default="{ row }">
              <RowActions :items="receiptRowActions(row)" :context="row.receipt_date" :record-id="row.id" />
            </template>
          </el-table-column>
        </el-table>
      </template>
    </el-dialog>

    <ReceiptFeeDialog v-if="feeReceipt && detail && detailVisible" :key="detail.id + ':' + feeReceipt.id" :invoice="detail" :receipt="feeReceipt" :initial-kind="feeKind"
      @close="feeReceipt = null" @proof="url => preview?.open(url, '收汇水单')" @saved="afterFee" />
    <el-dialog v-model="receiptVisible" :title="conversionReceipt ? '登记或修改结汇' : '登记收汇'" width="min(580px, 96vw)"
      :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" append-to-body>
      <el-alert v-if="receiptError" type="error" :title="receiptError" :closable="false" show-icon class="form-error" />
      <el-form :model="receiptForm" :disabled="saving" label-width="125px">
        <template v-if="!conversionReceipt">
          <el-form-item v-if="detail?.deposit_rate != null" label="款项类型" required>
            <el-radio-group v-model="receiptForm.receipt_type" @change="onReceiptType">
              <el-radio-button value="DEPOSIT">预付款</el-radio-button><el-radio-button value="BALANCE">尾款</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-form-item :label="'实收（' + (detail?.currency || 'USD') + '）'" required>
            <el-input-number v-model="receiptForm.amount" :min="0.0001" :precision="4" :controls="false" style="width:100%" />
            <small v-if="stageRemaining != null" class="input-help">本项尚未收取 {{ detail?.currency || 'USD' }} {{ amountText(stageRemaining) }}</small>
          </el-form-item>
          <el-form-item label="收款日期" required>
            <el-date-picker v-model="receiptForm.receipt_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
          </el-form-item>
          <el-form-item label="收汇汇率">
            <el-input-number v-model="receiptForm.exchange_rate" :min="0" :precision="4" :controls="false" placeholder="按收汇水单填写" style="width:100%" />
          </el-form-item>
          <el-form-item label="银行水单"><FileUpload v-model="receiptForm.slip_url" :limit="1" accept="image/*,.pdf" list-type="text" sensitive /></el-form-item>
          <el-form-item label="备注"><el-input v-model="receiptForm.remark" /></el-form-item>
          <el-form-item><el-checkbox v-model="recordConversion">同时登记银行结汇</el-checkbox></el-form-item>
        </template>
        <p v-else class="conversion-context">{{ receiptName(conversionReceipt.receipt_type) }} · {{ conversionReceipt.receipt_date }} · 实收 {{ detail?.currency }} {{ amountText(Number(conversionReceipt.amount)) }}</p>
        <template v-if="recordConversion">
          <el-form-item :label="'结汇（' + (detail?.currency || 'USD') + '）'" required><el-input-number v-model="receiptForm.conversion_amount" :min="0.0001" :precision="4" :controls="false" /></el-form-item>
          <el-form-item label="结汇汇率" required><el-input-number v-model="receiptForm.conversion_rate" :min="0.0001" :precision="4" :controls="false" /></el-form-item>
          <el-form-item label="折合人民币"><output>{{ optionalAmount(conversionCny) }}</output></el-form-item>
          <el-form-item label="结汇日期" required><el-date-picker v-model="receiptForm.conversion_date" type="date" value-format="YYYY-MM-DD" style="width:100%" /></el-form-item>
          <el-form-item label="可用人民币"><el-input-number v-model="receiptForm.available_cny" :min="0" :precision="2" :controls="false" placeholder="按银行水单填写" /></el-form-item>
        </template>
      </el-form>
      <template #footer>
        <el-popconfirm v-if="conversionReceipt?.conversion_amount != null" title="清除本笔结汇资料？收款记录将保留。" @confirm="clearConversion">
          <template #reference><el-button class="dialog-footer-aside" type="danger" plain :disabled="saving">清除结汇</el-button></template>
        </el-popconfirm>
        <el-button :disabled="saving" @click="receiptVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doAddReceipt">{{ conversionReceipt ? '保存结汇' : '确认收汇' }}</el-button>
      </template>
    </el-dialog>

    <!-- 需求5：已收汇锁定的发票也可单独修正「按客户应收」归属客户（仅 ADMIN/FINANCE） -->
    <el-dialog v-model="assignVisible" title="修改归属客户" width="min(560px, 96vw)"
      :close-on-click-modal="false" :close-on-press-escape="!assignSaving" :show-close="!assignSaving" append-to-body>
      <el-alert v-if="assignError" type="error" :title="assignError" :closable="false" show-icon class="form-error" />
      <p v-if="assignInvoice" class="assign-context">
        出口合同号 <b>{{ assignInvoice.invoice_no }}</b> · 当前抬头客户 <b>{{ assignInvoice.customer_name || '—' }}</b>
        <template v-if="assignInvoice.customer_label"> · 当前应收归属 <b>{{ assignInvoice.customer_label }}</b></template>
      </p>
      <el-form label-width="130px" :disabled="assignSaving">
        <el-form-item label="客户（应收归类）" required>
          <el-select v-model="assignCustomerId" filterable remote clearable :remote-method="searchCustomers" :loading="customersLoading"
            placeholder="输入客户名称搜索" style="width:100%" @change="onAssignCustomerChange">
            <el-option v-if="assignCustomerId && !customers.some(c => Number(c.id) === Number(assignCustomerId))"
              :value="assignCustomerId" :label="assignCustomerLabel || ('已关联客户 #' + assignCustomerId)" />
            <el-option v-for="c in customers" :key="c.id" :label="c.name" :value="Number(c.id)" />
          </el-select>
        </el-form-item>
        <el-form-item label="抬头客户">
          <el-checkbox v-model="assignSyncName">同步更新抬头客户</el-checkbox>
          <small class="input-help">勾选后把发票抬头文字一并改为所选客户名称；不勾选只修正「按客户应收」的归类。</small>
        </el-form-item>
      </el-form>
      <p class="assign-note">只修正归属客户，不改动发票金额、款项行和收汇记录；已收汇锁定的发票同样适用。</p>
      <template #footer>
        <el-button :disabled="assignSaving" @click="assignVisible = false">取消</el-button>
        <el-button type="primary" :loading="assignSaving" @click="doAssignCustomer">确认修改</el-button>
      </template>
    </el-dialog>
  </div>

    <FilePreviewDialog ref="preview" />
</template>

<script setup lang="ts">
import { vFitTable } from '@/utils/tableFit';
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import DialogHeading from '@/components/DialogHeading.vue';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import { errToast } from '@/api';
import { useRoute, useRouter } from 'vue-router';
import { ref, reactive, computed, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { droppedButFilledRows, droppedMessage } from '@/utils/lineCheck';
import { ElMessage, ElMessageBox } from 'element-plus';
import { exportDocXlsx, numCell } from '@/utils/docExcel';
import { exportInvoiceTemplate } from '@/utils/exportInvoiceTemplate';
import { Search, Plus } from '@element-plus/icons-vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import { exportInvoiceApi } from '@/api/exportInvoice';
import { customerApi } from '@/api/customer';
import { useRemoteOptions } from '@/utils/remoteOptions';
import { useAuthStore } from '@/stores/auth';
import DomesticInvoices from './DomesticInvoices.vue';
import InvoiceChecklist from './InvoiceChecklist.vue';
import ReceiptFeeDialog from './ReceiptFeeDialog.vue';
import { invoiceMoneyProduct, PAYMENT_SLIP_ROLES, UserRole, INVOICE_FEE_LABEL, type ReceiptFeeRecord, type InvoiceFeePayer, type InvoiceFeeKind, type CheckAction } from '@i9/types';
import FileUpload from '@/components/FileUpload.vue';

const invoiceTable = ref();
const detailItemTable = ref();
const receiptTable = ref();
const feeReceipt = ref<any>(null);
const feeKind = ref<InvoiceFeeKind>();
const payerLabel: Record<InvoiceFeePayer, string> = { COMPANY: '本公司承担', CUSTOMER: '客户承担', UNKNOWN: '承担方待核' };
const visibleFees = (row: { fees?: ReceiptFeeRecord[] }) => (row.fees ?? []).filter(f => f.status !== 'VOID');
async function afterFee(invoiceId: number) {
  feeReceipt.value = null;
  await refreshAfterChange(invoiceId);
}

const mobileViewport = window.matchMedia?.('(max-width: 620px)');
const smallScreen = ref(!!mobileViewport?.matches);
function syncScreenSize() { smallScreen.value = !!mobileViewport?.matches; }
onMounted(() => mobileViewport?.addEventListener('change', syncScreenSize));
onBeforeUnmount(() => mobileViewport?.removeEventListener('change', syncScreenSize));
const receivableTable = ref();
const authStore = useAuthStore();
const invCols = useTableColumns(
  'export-invoices.list',
  [
    { key: 'po_no', label: 'PO号' },
    { key: 'bds_order_no', label: 'BDS订单号' },
    { key: 'etd', label: '船期（ETD）' },
    { key: 'freight', label: '运费' },
    { key: 'po_order_qty', label: '下单数量' },
    { key: 'quantity', label: '开票数量' },
    { key: 'unit_price', label: '客人单价' },
    { key: 'amount', label: '总价' },
    { key: 'conversions', label: '结汇明细' },
    { key: 'invoice_date', label: '开票日期' },
    { key: 'customer_name', label: '抬头客户' },
    { key: 'items_summary', label: '款项行' },
    { key: 'total_amount', label: '发票总额' },
    { key: 'receipt_total', label: '已收汇' },
    { key: 'confirmed_fee', label: '本公司扣费' },
    { key: 'domestic_offset', label: '内销抵减' },
    { key: 'receipt_balance', label: '客户待收余额' },
    { key: 'deposit_rate', label: '收款约定' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => invoiceTable.value?.doLayout?.()); },
);
const recCols = useTableColumns(
  'export-invoices.receivables',
  [
    { key: 'currency', label: '币种' },
    { key: 'invoice_count', label: '发票张数' },
    { key: 'invoiced', label: '已开票' },
    { key: 'received', label: '已收汇' },
    { key: 'domestic_offset', label: '内销抵减' },
    { key: 'confirmed_fee', label: '本公司扣费' },
    { key: 'outstanding', label: '客户待收余额' },
    { key: 'open_count', label: '未收齐的发票' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => receivableTable.value?.doLayout?.()); },
);
const preview = ref<any>(null);
const isAdmin = computed(() => authStore.hasRole(UserRole.ADMIN));
const canRecordReceipt = computed(() => authStore.hasRole(...PAYMENT_SLIP_ROLES) && !detail.value?.order_restricted);
const canEdit = computed(() => isAdmin.value || authStore.hasRole(UserRole.FINANCE) || authStore.hasRole(UserRole.BUSINESS));
// 按客户应收接口只给管理员/财务（后端 @Roles 同口径），别人不显示入口
const canSeeReceivables = computed(() => isAdmin.value || authStore.hasRole(UserRole.FINANCE));
// 需求5：修正「按客户应收」归属客户仅 ADMIN/FINANCE（后端 @Roles 同口径；已收汇锁定不拦）
const canAssignCustomer = computed(() => isAdmin.value || authStore.hasRole(UserRole.FINANCE));

const loading = ref(false);
const saving = ref(false);
const route = useRoute();
const router = useRouter();
const list = ref<any[]>([]);
// 款项行各占一行；发票和结汇资料按整票合并，同一笔结汇只显示一次。
type BankConversion = {
  id: number | string; receipt_type: ReceiptType; conversion_amount: NumericInput; conversion_rate: NumericInput;
  conversion_date: string | null; conversion_cny: NumericInput;
};
const registerRows = computed(() => list.value.flatMap(invoice => {
  const conversions: Record<ReceiptType, BankConversion[]> = { DEPOSIT: [], BALANCE: [], GENERAL: [] };
  for (const entry of invoice.conversions ?? []) conversions[entry.receipt_type as ReceiptType]?.push(entry);
  const items: Array<(InvoiceItemData & { id?: string | number }) | null> = invoice.items?.length ? invoice.items : [null];
  return items.map((item, index) => ({
    key: invoice.id + '/' + (item?.id ?? index), id: invoice.id, invoice, item, conversions, rowspan: index === 0 ? items.length : 0,
  }));
}));
const conversionColumns = computed(() => {
  const stages: { type: ReceiptType; label: string }[] = [
    { type: 'DEPOSIT', label: '预收结汇' }, { type: 'BALANCE', label: '尾款结汇' },
  ];
  if (registerRows.value.some(row => row.conversions.GENERAL.length)) stages.push({ type: 'GENERAL', label: '普通收款结汇' });
  return stages;
});
function registerSpan({ row, column }: { row: { rowspan: number }; column: { property?: string } }) {
  return column.property?.startsWith('item.') ? [1, 1] : [row.rowspan, row.rowspan ? 1 : 0];
}
const total = ref(0);
const page = ref(1);
const size = ref(20);
const keyword = ref('');

async function load() {
  loading.value = true;
  try {
    const res: any = await exportInvoiceApi.list({
      page: page.value,
      size: size.value,
      keyword: keyword.value || undefined,
      customer_id: customerFilter.value?.id,
      ...(customerFilter.value?.customerName ? { customer_name: customerFilter.value.customerName } : {}),
    });
    list.value = res?.data ?? [];
    total.value = res?.total ?? 0;
  } finally { loading.value = false; }
}

// 点「搜索」时页码归 1（B107）：翻到第 3 页再搜，结果不足 3 页会得到一张空表
function search() { page.value = 1; load(); }

// ── #76 E 按客户应收 ──
const view = ref<'list' | 'receivables' | 'domestic'>('list');
const receivables = ref<any[]>([]);
const recLoading = ref(false);
const exportingRec = ref(false);
import {downloadLedger, invoiceOrderQty} from '@/utils/financeLedger';
const exportingList=ref(false);
async function downloadList(){
 if(exportingList.value)return;
 exportingList.value=true;
 try{await downloadLedger('invoice',exportInvoiceApi.list,{keyword:keyword.value||undefined,customer_id:customerFilter.value?.id,customer_name:customerFilter.value?.customerName||undefined});}
 catch(e:any){errToast(e.message||'导出失败，请重试');}
 finally{exportingList.value=false;}
}
async function downloadRec() {
  exportingRec.value = true;
  try {
    const amounts = (r:any) => [r.invoiced, r.received, r.domestic_offset ?? 0, r.confirmed_fee ?? 0, r.outstanding].map(n => numCell(Number(Number(n).toFixed(2))));
    const rows = receivables.value.map(r => [r.customer, r.currency, numCell(r.invoice_count, '0'), ...amounts(r),
      numCell(r.open_count ?? 0, '0'), r.oldest_open_date || '']);
    for (const total of recTotals.value) {
      const items = receivables.value.filter(r => r.currency === total.currency);
      const sum = (k:string) => numCell(items.reduce((n,r) => n + Number(r[k] || 0), 0), '0');
      rows.push(['合计', total.currency, sum('invoice_count'), ...amounts(total), sum('open_count'), '']);
    }
    await exportDocXlsx({ sheetName: '按客户应收', title: '按客户应收', filename: '按客户应收.xlsx',
      blocks: [{ kind: 'table', head: ['客户','币种','发票张数','已开票','已收汇','内销抵减','本公司扣费','客户待收余额','未收齐张数','最早未收齐开票日'], rows }] });
  } catch { errToast('应收表导出失败，请重试'); }
  finally { exportingRec.value = false; }
}
const customerFilter = ref<{ id?: number; customerName?: string; name: string } | null>(null);
function afterTransfer() {
  detailVisible.value = false;
  detail.value = null;
  load();
  if (view.value === 'receivables') loadReceivables();
}
async function loadReceivables() {
  recLoading.value = true;
  try { receivables.value = ((await exportInvoiceApi.receivables()) as any)?.data ?? []; }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '应收汇总获取失败'); }
  finally { recLoading.value = false; }
}
function onViewChange(v: any) { if (v === 'receivables') loadReceivables(); else if(v==='list')load(); }
const recTotals = computed(() => {
  const by = new Map<string, { currency: string; invoiced: number; received: number; domestic_offset:number; confirmed_fee: number; outstanding: number }>();
  for (const r of receivables.value) {
    const t = by.get(r.currency) ?? { currency: r.currency, invoiced: 0, received: 0, domestic_offset:0, confirmed_fee: 0, outstanding: 0 };
    t.domestic_offset+=Number((r as any).domestic_offset||0); t.invoiced += +r.invoiced; t.received += +r.received; t.confirmed_fee += Number(r.confirmed_fee ?? 0); t.outstanding += +r.outstanding;
    by.set(r.currency, t);
  }
  return [...by.values()];
});
/** 看某家客户的发票：有客户的按客户筛；没挂客户的按抬头文字搜（「未填客户」那组没法筛，只回到全部） */
function showCustomerInvoices(row: any) {
  view.value = 'list';
  if (row.customer_name) {
    customerFilter.value = { customerName: row.customer_name, name: row.customer };
    keyword.value = '';
  } else if (row.customer_id != null) {
    customerFilter.value = { id: Number(row.customer_id), name: row.customer };
    keyword.value = '';
  } else {
    customerFilter.value = null;
    keyword.value = row.customer === '未填客户' ? '' : row.customer;
  }
  search();
}
function clearCustomerFilter() { customerFilter.value = null; search(); }
const money = (v: any) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// 需求5：列表「抬头客户」列——归属客户名与抬头不一致时，显性标出真正参与「按客户应收」汇总的客户
function receivableOwnerLabel(invoice: any): string {
  const owner = String(invoice?.customer_label ?? '').trim();
  const legalName = String(invoice?.customer_legal_name ?? '').trim();
  const title = String(invoice?.customer_name ?? '').trim();
  if (!(Number(invoice?.customer_id) > 0) || !title || (!owner && !legalName)) return '';
  // 客户的 name 与 legal_name 可能不同：抬头命中任一都视为同一归属，不能只按 name 误报错位
  return sameCustomerName(owner, title) || sameCustomerName(legalName, title) ? '' : (owner || legalName);
}

// 登记发票的客户下拉：远程搜索（客户接口一页最多 100 条）
const { options: customers, loading: customersLoading, search: searchCustomers } = useRemoteOptions<any>({
  fetch: async (kw) => ((await customerApi.list({ page: 1, size: 50, ...(kw ? { keyword: kw } : {}) } as any)) as any).data ?? [],
});
function onPickCustomer(id: any) {
  customerMatchMissing.value = false;
  const c = customers.value.find((x: any) => Number(x.id) === Number(id));
  selectedCustomerLabel.value = c?.name || '';
  // 抬头空着时顺手用客户的英文全称（没有就用名称）补上；已经填了就不动
  if (c && !String(form.customer_name ?? '').trim()) form.customer_name = c.legal_name || c.name || '';
}

// 关联订单下拉走后端搜索（B102）：进页面先摆最近一批，输入时按款号/订单号去后端搜
const costOrderSource = ref<number | null>(null);
const orderSourceId = ref<number>();
async function loadOrderSource() {
  if (!canSeeReceivables.value || !authStore.canMenu('settlements')) return;
  try { costOrderSource.value = (await exportInvoiceApi.costOrderSource()).data.id; }
  catch { costOrderSource.value = null; }
}
function setOrderSource(sourceId?: number) {
  if (orderSourceId.value === sourceId) return;
  orderSourceId.value = sourceId;
  orders.value = [];
  void loadOrders();
}
function changeOrderSource(value: string | number | boolean | undefined) {
  const next = Number(value) || undefined;
  if (importing.value || saving.value || (next && next !== costOrderSource.value) || next === orderSourceId.value) return;
  invalidateImport();
  setOrderSource(next);
  formError.value = '';
  for (const item of form.items) {
    item.order_id = undefined;
    item.order_label = '';
    item.order_qty = undefined;
    item.po_options = [];
    item.po_currency = '';
  }
}
const { options: orders, loading: ordersLoading, search: searchOrders } = useRemoteOptions<any>({
  fetch: async (kw) => (((await exportInvoiceApi.orderOptions(kw, orderSourceId.value)) as any).data ?? []).map((o:any)=>({...o,id:Number(o.id)})),
});
const loadOrders = () => searchOrders('');
const loadCustomers = () => searchCustomers('');
function poKey(value?: string | null) { return String(value ?? '').trim().toUpperCase(); }

// 每行保留自己的 PO 选项。搜索下一张订单时，不依赖已被刷新的远程下拉列表。
function poFields(order?: InvoiceItemData, enteredPo = '', enteredBds = '') {
  const options = (order?.po_options ?? []).map(po => ({ ...po, po_no: po.po_no?.trim() || '' }));
  if (!options.length) return {
    po_options: options, po_no: enteredPo || order?.po_no || '', bds_order_no: enteredBds || order?.bds_order_no || '',
    order_qty: optionalNumber(order?.order_qty),
  };
  // 票面已有编号优先。只有唯一对应时才带入该 PO 的数量，不以整单数量代替。
  const po = poKey(enteredPo || (!enteredBds ? order?.po_no : ''));
  const bds = poKey(enteredBds || (!enteredPo ? order?.bds_order_no : ''));
  const matches = options.filter(p => (!po || poKey(p.po_no) === po) && (!bds || poKey(p.bds_order_no) === bds));
  const match = matches.length === 1 ? matches[0] : undefined;
  return {
    po_options: options, po_no: match?.po_no || enteredPo, bds_order_no: match?.bds_order_no || enteredBds,
    order_qty: optionalNumber(match?.order_qty),
  };
}
function onPickPo(it: InvoiceItemForm, value?: string) {
  const po = it.po_options.find(p => p.po_no === value);
  it.po_no = it.suggested.po_no = po?.po_no || '';
  it.bds_order_no = it.suggested.bds_order_no = po?.bds_order_no || '';
  it.order_qty = optionalNumber(po?.order_qty);
  applyPoTerms(it, po);
  if (formError.value === poError(form.items.indexOf(it))) formError.value = '';
}
const poError = (index: number) => '第 ' + (index + 1) + ' 行请选择对应的 PO 号，每个 PO 单独填写一行。';
function needsPo(it: InvoiceItemForm) {
  return it.po_options?.length > 1 && !it.po_options.some(p => p.po_no && p.po_no === it.po_no &&
    poKey(p.bds_order_no) === poKey(it.bds_order_no));
}
function onPickOrder(it: InvoiceItemForm, id?: number) {
  const order = orders.value.find(o => o.id === Number(id));
  const from = it.suggested;
  if (!it.style_no || it.style_no === from.style_no) it.style_no = order?.style_no || '';
  const enteredPo = it.po_no === from.po_no ? '' : it.po_no;
  const enteredBds = it.bds_order_no === from.bds_order_no ? '' : it.bds_order_no;
  Object.assign(it, poFields(order, enteredPo, enteredBds));
  Object.assign(from, { style_no: order?.style_no || '', po_no: enteredPo ? '' : it.po_no, bds_order_no: enteredBds ? '' : it.bds_order_no });
  it.order_label = order?.order_no || '';
  applyPoTerms(it, it.po_options.length ? selectedPo(it) : order);
  suggestAmount(it);
}
function selectedPo(it: InvoiceItemForm) {
  if (needsPo(it)) return undefined;
  return it.po_options.find(p => poKey(p.po_no) === poKey(it.po_no));
}
// 只替换上一次自动带出的单价。手填金额、发票原件及已保存的票面价格保持原值。
function applyPoTerms(it: InvoiceItemForm, po?: { currency?: string | null; unit_price?: NumericInput }) {
  it.po_currency = poKey(po?.currency);
  if (hasEnteredPrice(it)) return;
  if (it.suggested.unit_price != null) it.amount = undefined;
  const price = optionalNumber(po?.unit_price);
  it.unit_price = it.suggested.unit_price = price && price > 0 ? price : undefined;
  if (!importing.value) syncCurrency();
  suggestAmount(it);
}
function hasEnteredPrice(it: InvoiceItemForm) {
  return it.unit_price != null ? it.unit_price !== it.suggested.unit_price : it.amount != null;
}
function syncCurrency() {
  // 空白新票按第一个 PO 确定币种，已有手工金额、原件或修改原票时不自动换币。
  if (editing.value || form.source_url || form.items.some(it => it.freight != null || hasEnteredPrice(it))) return;
  const currencies = new Set(form.items.map(it => it.po_currency).filter(Boolean));
  if (currencies.size === 1) form.currency = [...currencies][0];
}
function removeItem(index: number) {
  form.items.splice(index, 1);
  syncCurrency();
}
function suggestAmount(it: InvoiceItemForm) {
  if (Number(it.quantity) > 0 && Number(it.unit_price) > 0) {
    it.amount = Math.round(Number(it.quantity) * Number(it.unit_price) * 10000) / 10000;
  }
}
onMounted(async () => {
  await Promise.all([load(), ...(canEdit.value ? [loadOrderSource(), loadOrders(), loadCustomers()] : [])]);
  // 别的单据跳过来(/export-invoices/:id/view):自动打开该单详情
  const rid = Number(route.params.id);
  if (rid) {
    await viewDetail(rid);
  }
});

// 登记和修改共用表单。编辑时从详情复制字段，取消不会改动列表或已保存的明细。
const createVisible = ref(false);
const editing = ref<{ id: number; version: string; source: string } | null>(null);
const formError = ref('');
const loadingEditId = ref<number | null>(null);
const deletingId = ref<number | null>(null);
const selectedCustomerLabel = ref('');
let recordRequest = 0;
let lineKey = 0;
let mounted = true;
type NumericInput = string | number | null;
interface InvoiceItemData {
  po_order_qty?: NumericInput;
  issued_refs?: { style_no?: string | null; po_no?: string | null; bds_order_no?: string | null };
  order_id?: NumericInput; order_no?: string; order_qty?: NumericInput; style_no?: string;
  po_options?: Array<{ po_no: string | null; bds_order_no: string | null; order_qty: number | null;
    unit_price?: NumericInput; currency?: string | null }>;
  po_no?: string; bds_order_no?: string; quantity?: NumericInput; unit_price?: NumericInput; freight?: NumericInput; amount?: NumericInput;
}
function optionalNumber(value?: NumericInput): number | undefined {
  return value == null || value === '' ? undefined : Number(value);
}
function newItem(item: InvoiceItemData & { id?: NumericInput } = {}) {
  return {
    key: ++lineKey, suggested: { style_no: '', po_no: '', bds_order_no: '', unit_price: undefined as number | undefined },
    source_item_id: optionalNumber(item.id), order_id: optionalNumber(item.order_id), order_label: item.order_no || '', po_currency: '',
    ...poFields(item, item.po_no || '', item.bds_order_no || ''),
    style_no: item.style_no || '', quantity: optionalNumber(item.quantity),
    unit_price: optionalNumber(item.unit_price), freight: optionalNumber(item.freight), amount: optionalNumber(item.amount),
  };
}
type InvoiceItemForm = ReturnType<typeof newItem>;
const form = reactive({
  source_url: '', invoice_no: '', invoice_date: '', etd: '', currency: 'USD', customer_name: '', customer_id: undefined as number | undefined, remark: '',
  deposit_rate: null as number | null, items: [newItem()],
});

// ── 需求5：出口发票客户归类错位修复（上传识别自动匹配 / 错位预警 / 列表标签 / 修改归属）──
type CustomerOption = { id: number | string; name?: string | null; legal_name?: string | null };
const customerMatchMissing = ref(false);
const normalizeCustomerName = (value: unknown) => String(value ?? '').trim().toLowerCase();
/** 客户名/抬头文本比较：忽略大小写与首尾空格；空串不算命中 */
function sameCustomerName(left: unknown, right: unknown) {
  const a = normalizeCustomerName(left), b = normalizeCustomerName(right);
  return !!a && a === b;
}
/** 在客户列表里按 name 或 legal_name 精确匹配（忽略大小写/首尾空格） */
function findCustomerByName(name: unknown, pool: CustomerOption[] = customers.value as CustomerOption[]): CustomerOption | null {
  const key = normalizeCustomerName(name);
  if (!key) return null;
  return pool.find(c => normalizeCustomerName(c.name) === key || normalizeCustomerName(c.legal_name) === key) ?? null;
}
/** 把搜索到的客户并入下拉选项（id 统一成 number，避免 bigint 字符串裸 ID 回显） */
function mergeCustomerOptions(rows: any[]) {
  const known = new Set((customers.value as CustomerOption[]).map(c => Number(c.id)));
  const fresh = (rows ?? []).filter(row => row && Number(row.id) > 0 && !known.has(Number(row.id)))
    .map(row => ({ ...row, id: Number(row.id) }));
  if (fresh.length) customers.value = [...(customers.value as CustomerOption[]), ...fresh];
  return customers.value as CustomerOption[];
}
const customerTitle = computed(() => String(form.customer_name ?? '').trim());
const selectedCustomer = computed<CustomerOption | null>(() => {
  const id = Number(form.customer_id);
  return id > 0 ? ((customers.value as CustomerOption[]).find(c => Number(c.id) === id) ?? null) : null;
});
const selectedCustomerOwnerLabel = computed(() => {
  const picked = selectedCustomer.value;
  return String(picked?.name || picked?.legal_name || selectedCustomerLabel.value || '').trim()
    || (Number(form.customer_id) > 0 ? `已关联客户 #${form.customer_id}` : '未选择');
});
type OrderCustomer = { customer_id?: number; customer_name: string };
/** 所选款项行订单的客户（orderOptions 每行新增 customer_id/customer_name；订单未带客户信息时为空） */
const orderCustomers = computed<OrderCustomer[]>(() => {
  const rows: OrderCustomer[] = [];
  for (const item of form.items) {
    const orderId = Number(item.order_id);
    if (!(orderId > 0)) continue;
    const order = (orders.value as any[]).find(candidate => Number(candidate.id) === orderId);
    const customerId = Number(order?.customer_id);
    const customer: OrderCustomer = {
      customer_id: customerId > 0 ? customerId : undefined,
      customer_name: String(order?.customer_name ?? '').trim(),
    };
    if (!customer.customer_id && !customer.customer_name) continue;
    if (rows.some(row => (customer.customer_id && row.customer_id === customer.customer_id)
      || (customer.customer_name && sameCustomerName(row.customer_name, customer.customer_name)))) continue;
    rows.push(customer);
  }
  return rows;
});
const orderCustomerLabel = (customer: OrderCustomer) => customer.customer_name || `客户 #${customer.customer_id}`;
/** 订单客户与「抬头 / 已选应收归属客户」是否冲突：有 customer_id 时以 id 为准，否则比名称 */
function orderCustomerConflicts(customer: OrderCustomer, title: string, pickedId: number, pickedNames: string[]) {
  if (customer.customer_id && pickedId && customer.customer_id === pickedId) return false;
  if (customer.customer_name && (sameCustomerName(customer.customer_name, title) || pickedNames.includes(normalizeCustomerName(customer.customer_name)))) return false;
  return true;
}
/** 抬头客户 vs 应收归属客户/所选订单客户 的错位警示文案（空串=无错位） */
const customerWarning = computed(() => {
  const title = customerTitle.value;
  if (!title) return '';
  const orderRows = orderCustomers.value;
  const pickedId = Number(form.customer_id) > 0 ? Number(form.customer_id) : 0;
  if (!pickedId) {
    // 没选应收归属客户：保存时后端会回退取订单客户——订单客户与抬头不一致或无从回退都是错位风险
    const mismatchedOrders = orderRows.filter(customer => orderCustomerConflicts(customer, title, 0, []));
    if (orderRows.length && !mismatchedOrders.length) return '';
    const owner = mismatchedOrders.map(orderCustomerLabel)[0] || '未选择';
    return `发票抬头「${title}」与应收归属客户「${owner}」不一致，请确认『客户（应收归类）』`
      + (mismatchedOrders.length > 1 ? `（关联订单客户：${mismatchedOrders.map(orderCustomerLabel).join('、')}）` : '');
  }
  const ownerNames = [selectedCustomer.value?.name, selectedCustomer.value?.legal_name, selectedCustomerLabel.value]
    .map(normalizeCustomerName).filter(Boolean);
  const owner = selectedCustomerOwnerLabel.value;
  const mismatchedOrders = orderRows.filter(customer => orderCustomerConflicts(customer, title, pickedId, ownerNames));
  if (!ownerNames.includes(normalizeCustomerName(title))) {
    return `发票抬头「${title}」与应收归属客户「${owner}」不一致，请确认『客户（应收归类）』`
      + (mismatchedOrders.length ? `；所选订单客户为「${mismatchedOrders.map(orderCustomerLabel).join('、')}」` : '');
  }
  if (mismatchedOrders.length) {
    return `发票抬头「${title}」与所选订单客户「${mismatchedOrders.map(orderCustomerLabel).join('、')}」不一致（应收归属：${owner}），请确认『客户（应收归类）』`;
  }
  return '';
});
const customerAlertText = computed(() => {
  if (!customerTitle.value) return '';
  if (customerMatchMissing.value && !(Number(form.customer_id) > 0)) return '未匹配到客户，请手工选择『客户（应收归类）』';
  return customerWarning.value;
});
/** 上传识别出的抬头客户 → 在客户列表里精确匹配应收归属客户；客户列表没加载时先搜索/补一页再匹配，不阻塞上面的识别结果填充 */
async function matchImportedCustomer(name: string): Promise<CustomerOption | null> {
  const local = findCustomerByName(name);
  if (local) return local;
  try {
    const keywordPage: any = await customerApi.list({ page: 1, size: 100, keyword: name.slice(0, 50) });
    const byKeyword = findCustomerByName(name, mergeCustomerOptions(keywordPage?.data ?? []));
    if (byKeyword) return byKeyword;
    // 后端客户搜索只检索名称/编号、不检索 legal_name：再补一页客户做 legal_name 的精确匹配
    const fullPage: any = await customerApi.list({ page: 1, size: 100 });
    return findCustomerByName(name, mergeCustomerOptions(fullPage?.data ?? []));
  } catch {
    return null;
  }
}
async function applyImportedCustomer(name: unknown, version: number) {
  const text = String(name ?? '').trim();
  customerMatchMissing.value = false;
  if (!text) {
    form.customer_id = undefined;
    selectedCustomerLabel.value = '';
    return;
  }
  const matched = await matchImportedCustomer(text);
  if (version !== importVersion || !createVisible.value) return; // 弹窗已关闭/换过附件：不覆盖用户当前选择
  if (matched) {
    form.customer_id = Number(matched.id);
    selectedCustomerLabel.value = matched.name || matched.legal_name || '';
  } else {
    form.customer_id = undefined;
    selectedCustomerLabel.value = '';
    customerMatchMissing.value = true;
  }
}

const currencyIssue = computed(() => {
  const index = form.items.findIndex(it => it.po_currency && it.po_currency !== form.currency);
  return index < 0 ? '' : `第 ${index + 1} 行订单币种为 ${form.items[index].po_currency}，与本票 ${form.currency} 不同，请按币种分开登记。`;
});
const itemsTotal = computed(() => currencyIssue.value ? 0 : form.items.reduce((sum, it) => sum + Math.round((Number(it.amount) || 0) * 10000), 0) / 10000);
const splitPayment = ref(false);
const plannedDeposit = computed(() => Math.min(itemsTotal.value, invoiceMoneyProduct(itemsTotal.value, form.deposit_rate || 0, true)));
const plannedBalance = computed(() => Math.round((itemsTotal.value - plannedDeposit.value) * 10000) / 10000);
const amountText = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
function optionalAmount(value?: NumericInput) {
  const number = optionalNumber(value);
  return number == null ? '—' : amountText(number);
}
function setPaymentTerms(mode: unknown) {
  splitPayment.value = mode === 'split';
  form.deposit_rate = splitPayment.value ? 30 : null;
}
function canMaintain(invoice: any) {
  return canSeeReceivables.value || (canEdit.value && !!authStore.userId && Number(invoice.created_by) === authStore.userId);
}
function blockReason(invoice: any): string {
  return invoice.mutation_block_reason || (Number(invoice.receipt_count) > 0 || invoice.receipts?.length || Number(invoice.receipt_total) > 0
    ? '已登记收汇，发票已锁定。' : '');
}
function invalidateImport() {
  importVersion++;
  importing.value = false;
}
function resetForm() {
  invalidateImport();
  editing.value = null;
  selectedCustomerLabel.value = '';
  customerMatchMissing.value = false;
  formError.value = '';
  importNotes.value = [];
  splitPayment.value = false;
  checkedImport.value = false;
  Object.assign(form, { source_url: '', invoice_no: '', invoice_date: '', etd: '', currency: 'USD', customer_name: '', customer_id: undefined, remark: '', deposit_rate: null, items: [newItem()] });
}
function openCreate() {
  if (!canEdit.value) return;
  ++recordRequest;
  loadingEditId.value = null;
  resetForm();
  setOrderSource();
  createVisible.value = true;
}
async function openEdit(row: any) {
  if (!canMaintain(row) || blockReason(row)) return;
  const id = Number(row.id);
  const request = ++recordRequest;
  loadingEditId.value = id;
  try {
    const res = await exportInvoiceApi.get(id);
    if (request !== recordRequest) return;
    const invoice = res?.data ?? res;
    if (!canMaintain(invoice) || blockReason(invoice) || !invoice.edit_version) {
      ElMessage.warning(blockReason(invoice) || '发票状态已变化，请刷新列表。');
      if (Number(detail.value?.id) === id) detail.value = invoice;
      void load();
      return;
    }
    resetForm();
    const costId = Number(invoice.items?.find((line: any) => line.order_company_id)?.order_company_id) || undefined;
    if (costId) costOrderSource.value = costId;
    setOrderSource(costId);
    editing.value = { id, version: invoice.edit_version, source: invoice.source_url || '' };
    const customerId = invoice.customer_id ? Number(invoice.customer_id) : undefined;
    splitPayment.value = invoice.deposit_rate != null;
    selectedCustomerLabel.value = invoice.customer_label || '';
    Object.assign(form, { invoice_no: invoice.invoice_no, invoice_date: invoice.invoice_date || '', etd: invoice.etd || '', currency: invoice.currency || 'USD',
      customer_name: invoice.customer_name || '', customer_id: customerId, remark: invoice.remark || '', source_url: invoice.source_url || '',
      deposit_rate: optionalNumber(invoice.deposit_rate) ?? null, items: (invoice.items || []).map(newItem),
    });
    createVisible.value = true;
  } catch (e: any) {
    if (request === recordRequest) errToast(e?.response?.data?.msg || '发票读取失败，请重新点击修改');
  } finally {
    if (request === recordRequest) loadingEditId.value = null;
  }
}
onBeforeUnmount(() => { mounted = false; ++recordRequest; invalidateImport(); });
const fileInput=ref<HTMLInputElement>();
const importing=ref(false), checkedImport=ref(false), importNotes=ref<string[]>([]);
let importVersion=0;
async function importSource(event:Event) {
  const input=event.target as HTMLInputElement, file=input.files?.[0]; input.value='';
  if (!file || importing.value) return;
  if (file.size>20*1024*1024) {ElMessage.warning('附件超过 20 MB');return;}
  const version = ++importVersion;
  if (form.source_url || form.invoice_no || form.invoice_date || form.etd || form.customer_id || form.customer_name || form.remark || form.deposit_rate != null || form.items.some(r=>r.order_id || r.style_no || r.po_no || r.bds_order_no || r.amount!=null || r.quantity!=null || r.unit_price!=null || r.freight!=null)) {
    try {await ElMessageBox.confirm('使用本次附件替换已填写的票头和款项行？','更换发票附件',{confirmButtonText:'替换',cancelButtonText:'取消'});} catch { return; }
  }
  if (version !== importVersion || !createVisible.value) return;
  importing.value=true;
  try {
    const {data}=await exportInvoiceApi.importFile(file, orderSourceId.value);
    if (version!==importVersion || !createVisible.value) return;
    if (data.currency && data.currency !== form.currency) {
      formError.value = '附件币种为 ' + data.currency + '，与本票 ' + form.currency + ' 不同。请核对附件或按票面手工填写。';
      return;
    }
    formError.value = '';
    form.source_url=data.source_url;
    checkedImport.value=false;
    splitPayment.value = data.deposit_rate != null;
    importNotes.value=[...new Set<string>(data.error ? [data.error] : (data.warnings || []))];
    Object.assign(form,{invoice_no:data.invoice_no || '',invoice_date:data.invoice_date || '',etd:data.etd || '',deposit_rate:optionalNumber(data.deposit_rate) ?? null,customer_name:data.customer_name || '',customer_id:undefined,remark:data.remark || ''});
    const rows=(data.items || []).map((r:any,i:number)=>{
      const known = orders.value.find(o => Number(o.id) === Number(r.order_id));
      if (r.order_id && !known) orders.value.push({
        id: Number(r.order_id), order_no: r.order_label, style_no: r.style_no, order_qty: r.order_qty,
        po_no: r.po_options?.length > 1 ? null : r.po_no, po_options: r.po_options, unit_price: r.order_unit_price, currency: r.order_currency,
      });
      if (!r.order_id) importNotes.value.push('第 '+(i+1)+' 行未关联订单'+(r.order_no||r.style_no?'（'+[r.order_no,r.style_no].filter(Boolean).join(' / ')+'）':'')+'，请核对。');
      const item = newItem({ ...r, id: undefined, order_no: r.order_label, po_options: r.po_options ?? known?.po_options });
      if (r.order_id) applyPoTerms(item, item.po_options.length ? selectedPo(item) : known);
      return item;
    });
    form.items=rows.length ? rows : [newItem()];
    // 需求5：抬头客户先照常填好，再按客户 name/legal_name 自动匹配「客户（应收归类）」；未命中高亮提示、不静默留空
    await applyImportedCustomer(data.customer_name, version);
    if (data.error) ElMessage.warning('附件已保留，请按原件填写');
    else ElMessage.success('识别结果已填入，请核对后保存');
  } catch(e:any) { if (version===importVersion) errToast(e?.response?.data?.msg || '附件上传失败，请重试'); }
  finally { if (version===importVersion) importing.value=false; }
}

async function doCreate() {
  if (importing.value || saving.value || !canEdit.value) return;
  if (currencyIssue.value) return;
  if (importNotes.value.length && !checkedImport.value) {ElMessage.warning('请先核对附件提示的项目');return;}
  if (!form.invoice_no.trim()) { ElMessage.warning('请填写出口合同号'); return; }
  // 金额 ≤ 0 的行会被下面这句丢掉。全空的行丢掉是对的，但「选了订单/填了款号却没填金额」
  // 是人没填完，静默扔掉等于丢数据——原来只有"一行都不剩"时才提示，部分行被丢时一声不吭
  //（8-26 深度审查：同类问题一周内已在合同/报价/样衣上各踩一次）
  const dropped = droppedMessage('款项明细',
    droppedButFilledRows(form.items as any[], (it: any) => Number(it.amount) > 0, ['order_id', 'style_no', 'po_no', 'bds_order_no', 'quantity', 'unit_price', 'freight']),
    '金额没填或不大于 0');
  if (dropped) { ElMessage.error(dropped); return; }
  if (splitPayment.value && !(Number(form.deposit_rate) > 0 && Number(form.deposit_rate) < 100)) {
    ElMessage.warning('预付比例须大于 0 且小于 100'); return;
  }
  const items = form.items.filter((it) => Number(it.amount) > 0);
  if (!items.length) { ElMessage.warning('请至少填写一行款项(金额>0)'); return; }
  const missingPo = form.items.findIndex(needsPo);
  if (missingPo >= 0) {
    formError.value = poError(missingPo);
    return;
  }
  if (orderSourceId.value) {
    const missing = items.findIndex(item => !item.order_id || !item.style_no.trim() || !item.po_no.trim() || /[,，、;；\n]/.test(item.po_no));
    if (missing >= 0) {
      formError.value = '第 ' + (missing + 1) + ' 行请选择滔远订单并填写对应款号和一个 PO 号';
      return;
    }
  }
  // 需求5：抬头客户与「按客户应收」归属客户错位/未匹配时保存前再确认一次（确认后仍可保存，避免静默存成错位单据）
  if (customerAlertText.value) {
    try {
      await ElMessageBox.confirm(
        `${customerAlertText.value}\n请核对『客户（应收归类）』后再保存；确认无误可选择继续保存。`,
        '应收归类核对', { type: 'warning', confirmButtonText: '仍要保存', cancelButtonText: '返回核对' },
      );
    } catch { return; }
  }
  saving.value = true;
  try {
    const current = editing.value;
    formError.value = '';
    const { source_url, ...header } = form;
    const dto = { ...header, ...(orderSourceId.value ? { order_company_id: orderSourceId.value } : {}),
      deposit_rate: splitPayment.value ? form.deposit_rate : null, etd: form.etd || null,
      items: items.map(({ source_item_id, order_id, style_no, po_no, bds_order_no, quantity, unit_price, freight, amount }) => ({
        ...(current && source_item_id != null ? { source_item_id } : {}),
        order_id, style_no, amount, po_no: po_no || null, bds_order_no: bds_order_no?.trim() || null,
        quantity: quantity ?? null, unit_price: unit_price ?? null, freight: freight ?? null,
      })),
    };
    if (current) {
      await exportInvoiceApi.update(current.id, { ...dto, edit_version: current.version, ...(source_url !== current.source && { source_url }) });
    } else {
      await exportInvoiceApi.create({ ...dto, source_url });
    }
    if (!mounted) return;
    ElMessage.success(current ? '发票已修改' : '发票已登记');
    createVisible.value = false;
    await refreshAfterChange(current?.id);
  } catch (e: any) {
    formError.value = e?.response?.data?.msg || (editing.value ? '修改失败' : '登记失败');
    errToast(formError.value);
  } finally { saving.value = false; }
}

function scrollToSection(section: string) {
  document.getElementById('invoice-check-'+section)?.scrollIntoView({block:'center'});
}
// 详情/收汇
const checklistExpanded = ref(false), checkRefreshKey = ref(0);
function openFee(row: any, kind?: InvoiceFeeKind) {
  feeKind.value = kind; feeReceipt.value = row;
}
function handleCheckAction(action: CheckAction) {
  if (action.type === 'open_items') { scrollToSection('items'); return; }
  if (action.type === 'open_add_receipt') { openReceipt(); return; }
  // 多笔收汇时扣费入口落在下方「逐笔收汇与结汇」表，平滑滚动过去由用户点对应收汇行
  if (action.type === 'open_receipts') { scrollToSection('receipts'); return; }
  if (action.type !== 'open_fee' && action.type !== 'open_conversion') return;
  const row = detail.value?.receipts.find((r: any) => Number(r.id) === action.receipt_id);
  if (!row) { errToast('收汇记录已变更，请重新打开发票。'); return; }
  if (action.type === 'open_fee') openFee(row, action.kind);
  else openReceipt(row);
}
const detailVisible = ref(false);
const detail = ref<any>(null);
async function viewDetail(id: number, expanded = false) {
  feeReceipt.value = null;
  const request = ++recordRequest;
  loadingEditId.value = null;
  try {
    const res = await exportInvoiceApi.get(id);
    if (request !== recordRequest) return;
    checklistExpanded.value = expanded;
    detail.value = res?.data ?? res;
    detailVisible.value = true;
  } catch (e: any) {
    if (request === recordRequest) errToast(e?.response?.data?.msg || '发票详情读取失败');
  }
}
async function afterArchive(id: number) {
  if (detailVisible.value && Number(detail.value?.id) === id) await reloadDetail().catch(() => errToast('原件已保存，请刷新收汇明细。'));
}
async function reloadDetail() {
  const id = detail.value?.id;
  if (!id) return;
  const request = recordRequest;
  const res = await exportInvoiceApi.get(id);
  if (request === recordRequest && detailVisible.value && detail.value?.id === id) detail.value = res?.data ?? res;
}
async function refreshAfterChange(id?: number) {
  if (id && detailVisible.value && Number(detail.value?.id) === Number(id)) checkRefreshKey.value++;
  try {
    await Promise.all([load(), ...(view.value === 'receivables' ? [loadReceivables()] : []), ...(id && detailVisible.value && Number(detail.value?.id) === id ? [reloadDetail()] : [])]);
  } catch {
    errToast('数据已保存，页面刷新失败，请重新查询。');
  }
}
async function confirmRemove(invoice: any) {
  if (deletingId.value !== null || !canMaintain(invoice) || blockReason(invoice)) return;
  const id = Number(invoice.id);
  deletingId.value = id;
  try {
    try {
      await ElMessageBox.confirm(
        `删除出口合同号为 ${invoice.invoice_no} 的发票及其全部款项行？发票总额为 ${invoice.currency || 'USD'} ${amountText(Number(invoice.total_amount))}。`,
        '删除整张出口发票', { type: 'warning', confirmButtonText: '删除整张发票', cancelButtonText: '取消' },
      );
    } catch { return; }
    if (!mounted) return;
    await exportInvoiceApi.remove(id, invoice.edit_version);
    if (!mounted) return;
    ElMessage.success('发票已删除');
    if (Number(detail.value?.id) === id) {
      detailVisible.value = false;
      detail.value = null;
    }
    if (Number(route.params.id) === id) {
      await router.replace({ name: 'ExportInvoices' });
      return;
    }
    if (page.value > 1 && list.value.length === 1 && Number(list.value[0].id) === id) page.value--;
    await refreshAfterChange();
  } catch (e: any) {
    errToast(e?.response?.data?.msg || '删除失败');
    try { await load(); } catch { /* 已显示删除失败原因，保留原列表供用户核对。 */ }
  } finally { deletingId.value = null; }
}

type ReceiptType = 'GENERAL' | 'DEPOSIT' | 'BALANCE';
const receiptName = (type?: ReceiptType) => type === 'DEPOSIT' ? '预付款' : type === 'BALANCE' ? '尾款' : type === 'GENERAL' ? '普通收款' : '未分类';
const paymentStages = computed(() => {
  const inv = detail.value;
  if (!inv || inv.deposit_rate == null) return [];
  return [
    { type: 'DEPOSIT', name: '预付款（' + Number(inv.deposit_rate) + '%）', due: inv.deposit_due, received: inv.deposit_received, fee: Number(inv.deposit_fee ?? 0) },
    { type: 'BALANCE', name: '尾款', due: inv.balance_due, received: inv.balance_received, fee: Number(inv.balance_fee ?? 0) },
  ].map(row => ({ ...row, remaining: row.due == null || row.received == null ? null : Math.round((Number(row.due) - Number(row.received) - row.fee) * 10000) / 10000 }));
});
const receiptVisible = ref(false);
const conversionReceipt = ref<any>(null);
const recordConversion = ref(false);
const receiptError = ref('');
function emptyReceipt() {
  return {
    receipt_type: 'GENERAL' as ReceiptType, amount: undefined as number | undefined, exchange_rate: undefined as number | undefined,
    receipt_date: '', slip_url: '', remark: '', conversion_amount: undefined as number | undefined, conversion_rate: undefined as number | undefined,
    conversion_date: '', available_cny: undefined as number | undefined,
  };
}
const receiptForm = reactive(emptyReceipt());
const stageRemaining = computed(() => detail.value?.deposit_rate != null
  ? paymentStages.value.find(row => row.type === receiptForm.receipt_type)?.remaining
  : optionalNumber(detail.value?.receipt_balance));
const conversionCny = computed(() => receiptForm.conversion_amount != null && receiptForm.conversion_rate != null
  ? invoiceMoneyProduct(receiptForm.conversion_amount, receiptForm.conversion_rate) : null);
function onReceiptType() {
  receiptForm.amount = undefined;
}
function openReceipt(row?: any) {
  if (!canRecordReceipt.value || !detail.value || saving.value) return;
  Object.assign(receiptForm, emptyReceipt());
  receiptError.value = '';
  conversionReceipt.value = row || null;
  recordConversion.value = !!row;
  if (row) {
    Object.assign(receiptForm, {
      conversion_amount: optionalNumber(row.conversion_amount), conversion_rate: optionalNumber(row.conversion_rate),
      conversion_date: row.conversion_date || '', available_cny: optionalNumber(row.available_cny),
    });
  } else if (detail.value.deposit_rate != null) {
    receiptForm.receipt_type = paymentStages.value[0]?.remaining === 0 ? 'BALANCE' : 'DEPOSIT';
  }
  receiptVisible.value = true;
}
async function doAddReceipt() {
  if (saving.value || !canRecordReceipt.value || !detail.value) return;
  receiptError.value = '';
  const existing = conversionReceipt.value;
  if (!existing && (!(Number(receiptForm.amount) > 0) || !receiptForm.receipt_date)) {
    receiptError.value = '请填写实收金额及收款日期。'; return;
  }
  if (!existing && detail.value.deposit_rate != null && stageRemaining.value != null && Number(receiptForm.amount) > stageRemaining.value) {
    receiptError.value = '本次收款超过该项尚未收取的金额。'; return;
  }
  const { conversion_amount, conversion_rate, conversion_date, available_cny, ...receipt } = receiptForm;
  if (recordConversion.value && (!(Number(conversion_amount) > 0) || !(Number(conversion_rate) > 0) || !conversion_date)) {
    receiptError.value = '请填写结汇外币金额、汇率和日期。'; return;
  }
  if (recordConversion.value && Number(conversion_amount) > Number(existing?.amount ?? receipt.amount)) {
    receiptError.value = '结汇外币金额不能超过本笔实收金额。'; return;
  }
  const conversion = { conversion_amount, conversion_rate, conversion_date, available_cny: available_cny ?? null };
  saving.value = true;
  const invoiceId = detail.value.id;
  try {
    if (existing) {
      await exportInvoiceApi.updateConversion(invoiceId, existing.id, conversion);
    } else {
      await exportInvoiceApi.addReceipt(invoiceId, { ...receipt, exchange_rate: receipt.exchange_rate || undefined, slip_url: receipt.slip_url || undefined,
        ...(recordConversion.value && conversion) });
    }
    ElMessage.success(existing ? '结汇已保存' : '收汇已登记');
    receiptVisible.value = false;
    await refreshAfterChange(Number(invoiceId));
  } catch (e: any) {
    receiptError.value = e?.response?.data?.msg || '登记失败，请重试。';
  } finally { saving.value = false; }
}
async function clearConversion() {
  if (saving.value || !canRecordReceipt.value || !conversionReceipt.value || !detail.value) return;
  const invoiceId = Number(detail.value.id);
  saving.value = true;
  receiptError.value = '';
  try {
    await exportInvoiceApi.updateConversion(invoiceId, conversionReceipt.value.id, {
      conversion_amount: null, conversion_rate: null, conversion_date: null, available_cny: null,
    });
    receiptVisible.value = false;
    ElMessage.success('结汇资料已清除');
    await refreshAfterChange(invoiceId);
  } catch (e: any) {
    receiptError.value = e?.response?.data?.msg || '清除结汇失败，请重试。';
  } finally { saving.value = false; }
}
async function doRemoveReceipt(rid: number) {
  try {
    await exportInvoiceApi.removeReceipt(detail.value.id, rid);
    await refreshAfterChange(Number(detail.value.id));
  } catch (e: any) { errToast(e?.response?.data?.msg || '删除收汇失败'); }
}

// ── 需求5：修改归属客户（仅 ADMIN/FINANCE；已收汇锁定的发票也允许修正）──
const assignVisible = ref(false);
const assignInvoice = ref<any>(null);
const assignCustomerId = ref<number | undefined>(undefined);
const assignCustomerLabel = ref('');
const assignSyncName = ref(true);
const assignSaving = ref(false);
const assignError = ref('');
function openAssignCustomer(invoice: any) {
  if (!canAssignCustomer.value || !invoice) return;
  assignInvoice.value = invoice;
  assignCustomerId.value = invoice.customer_id != null && Number(invoice.customer_id) > 0 ? Number(invoice.customer_id) : undefined;
  assignCustomerLabel.value = invoice.customer_label || '';
  assignSyncName.value = true;
  assignError.value = '';
  if (!customers.value.length) void searchCustomers('');
  assignVisible.value = true;
}
function onAssignCustomerChange(value: any) {
  assignCustomerId.value = value == null || value === '' ? undefined : Number(value);
  const picked = customers.value.find((c: any) => Number(c.id) === Number(assignCustomerId.value));
  assignCustomerLabel.value = picked?.name || '';
}
async function doAssignCustomer() {
  if (assignSaving.value || !assignInvoice.value) return;
  const customerId = Number(assignCustomerId.value);
  const invoiceId = Number(assignInvoice.value.id);
  if (!(customerId > 0)) { assignError.value = '请选择客户（应收归类）'; return; }
  assignSaving.value = true;
  assignError.value = '';
  try {
    const result: any = await exportInvoiceApi.updateCustomer(invoiceId, { customer_id: customerId, sync_customer_name: assignSyncName.value });
    if (!mounted) return;
    const updated = result?.data ?? result;
    if (updated && typeof updated === 'object') {
      // 先就地回写，接口刷新失败时列表也不会短暂显示旧归类
      const row = (list.value as any[]).find((invoice: any) => Number(invoice.id) === invoiceId);
      if (row) Object.assign(row, updated);
      if (detailVisible.value && Number(detail.value?.id) === invoiceId) detail.value = { ...detail.value, ...updated };
    }
    assignVisible.value = false;
    ElMessage.success(assignSyncName.value ? '应收归属与抬头客户已更新' : '应收归属客户已更新');
    await refreshAfterChange(invoiceId);
  } catch (e: any) {
    assignError.value = e?.response?.data?.msg || '修改归属客户失败';
    errToast(assignError.value);
  } finally { assignSaving.value = false; }
}

function invoiceRowActions(row: any): RowAction[] {
  const invoice = row.invoice;
  const allowed = canMaintain(invoice);
  const reason = allowed ? blockReason(invoice) : '';
  const editable = allowed && !reason;
  return [
    { label: '详情/收汇', run: () => viewDetail(row.id) },
    { label: '单票核对', run: () => viewDetail(row.id, true) },
    { label: '修改归属客户', hidden: !canAssignCustomer.value, run: () => openAssignCustomer(invoice) },
    { label: '修改', hidden: !editable, loading: loadingEditId.value === Number(row.id), run: () => openEdit(invoice) },
    { label: '已锁定', hidden: !reason, disabled: true, hint: reason },
    { label: '删除', danger: true, hidden: !editable, disabled: deletingId.value !== null, run: () => confirmRemove(invoice) },
  ];
}

function invoiceDetailActions(invoice: any): RowAction[] {
  const editable = canEdit.value && canMaintain(invoice) && !blockReason(invoice);
  return [
    { label: '修改发票', hidden: !editable, loading: loadingEditId.value === Number(invoice.id), run: () => openEdit(invoice) },
    { label: '修改归属客户', hidden: !canAssignCustomer.value, run: () => openAssignCustomer(invoice) },
    { label: '删除发票', danger: true, hidden: !editable, disabled: deletingId.value !== null, run: () => confirmRemove(invoice) },
  ];
}
function receiptRowActions(row: any): RowAction[] {
  return [
    { label: row.conversion_amount != null ? '修改结汇' : '登记结汇', run: () => openReceipt(row) },
    { label: '删除', danger: true, hidden: !canSeeReceivables.value, confirm: '删除该笔收汇？', run: () => doRemoveReceipt(row.id) },
  ];
}
</script>

<style scoped>
.invoice-source { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; margin-bottom: 12px; }
.invoice-source span { font-size: 13px; color: var(--el-text-color-secondary); }

.page-container { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.search-card :deep(.el-card__body) { padding: 16px 16px 0; }
.card-header { display: flex; justify-content: space-between; align-items: center; }
/* #76 E 按客户应收 */
.invoice-register :deep(td.el-table__cell[rowspan]) { vertical-align: top; }
.register-note { margin-left: 6px; color: var(--el-text-color-regular); font-weight: normal; }
.invoice-register :deep(.fx-cell .cell) { padding: 0 7px; }
.fx-entry { display: flex; flex-direction: column; justify-content: center; height: 42px; line-height: 17px; white-space: nowrap; }
.fx-entry + .fx-entry { border-top: 1px solid var(--el-border-color-lighter); }
.fx-entry small { font-size: 12px; color: var(--el-text-color-secondary); }
.rec-open { color: var(--el-color-danger); font-weight: 600; }
.rec-sub { color: var(--el-text-color-secondary); font-size: 12px; }
.rec-total { margin-top: 8px; font-size: 13px; }
.rec-total-item { margin-right: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
.pagination { margin-top: 16px; display: flex; justify-content: flex-end; }
.invoice-import{display:grid;gap:8px;background:#f2f5f6;border:1px solid #dce4e7;padding:14px;margin-bottom:16px;border-radius:6px}.invoice-import small{display:block;color:#546775;margin-top:5px}.import-notes{color:#885321;max-height:150px;overflow:auto;font-size:13px}
.etd-field :deep(.el-form-item__label) { white-space: nowrap; }
.fee-line { display:grid; margin:3px 0; font-size:12px; line-height:1.4; }
.fee-line span { color:var(--el-text-color-regular); }
.form-error { margin-bottom: 12px; }
.section-title { display: flex; gap: 8px; align-items: baseline; margin: 20px 0 10px; font-size: 15px; color: var(--el-text-color-primary); }
.section-title small, .order-qty, .input-help, .entry-note { color: var(--el-text-color-secondary); font-size: 12px; font-weight: normal; }
.item-grid { overflow-x: auto; container: items / inline-size; }
.item-grid:not([data-screen-fit]) .line-grid { min-width: 900px; }
.line-grid { display: grid; grid-template-columns: minmax(158px, 1.65fr) minmax(125px, 1.35fr) repeat(4, minmax(75px, 1fr)) 48px; gap: 8px; align-items: start; }
.line-grid > div { min-width: 0; }
.line-head { padding: 7px 9px; background: var(--el-fill-color-light); font-size: 13px; font-weight: 600; }
.item-row { padding: 9px; border-bottom: 1px solid var(--el-border-color-lighter); }
.item-refs { display: grid; gap: 4px; }
.item-row :deep(.el-input-number), .item-row :deep(.el-select), .item-row :deep(.el-input) { width: 100%; }
.order-qty { display: block; margin-top: 5px; }
.po-required { color: var(--el-color-warning-dark-2); }
.mobile-label { display: none; }
.invoice-total, .section-toolbar, .terms-fields { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 18px; }
.invoice-total, .section-toolbar { justify-content: space-between; }
.invoice-total b, .terms-fields b, output { font-variant-numeric: tabular-nums; }
.terms-fields { margin-top: 12px; }
.terms-fields :deep(.el-form-item) { margin: 0; }
.terms-fields :deep(.el-input-number) { width: 92px; }
.percent-unit { margin-left: 5px; }
.entry-note { margin: 7px 0 10px; }
.section-toolbar { margin: 18px 0 8px; }
.section-toolbar .section-title { margin: 0; }
.conversion-context { margin: 0 0 18px; }
.input-help { width: 100%; line-height: 1.4; margin-top: 4px; }
@container items (max-width: 800px) {
  .item-grid[data-screen-fit] .line-head { display: none; }
  .item-grid[data-screen-fit] .line-grid.item-row { grid-template-columns: repeat(2, minmax(0,1fr)); padding: 12px 0; }
  .item-grid[data-screen-fit] .mobile-label { display: block; margin-bottom: 4px; font-size: 12px; }
  .item-grid[data-screen-fit] .line-action { grid-column: 1 / -1; justify-self: end; }
}
.text-danger { color: #f56c6c; }
.hint { font-size: 13px; color: var(--el-text-color-secondary); }
/* 需求5：客户归类错位 */
.customer-title { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; white-space: normal; line-height: 1.35; }
.receipt-cell { display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; white-space: nowrap; }
.receivable-owner-tag { max-width: 100%; height: auto; align-items: flex-start; white-space: normal; line-height: 1.35; padding: 1px 6px; }
.customer-warning { margin-bottom: 12px; }
.customer-owner-mismatch :deep(.el-form-item__label) { color: var(--el-color-warning); font-weight: 600; }
.assign-context { margin: 0 0 16px; color: var(--el-text-color-regular); }
.assign-note { margin: 0; color: var(--el-text-color-secondary); font-size: 12px; }
.issued-ref { display: block; line-height: 1.5; font-size: 12px; color: var(--el-text-color-secondary); white-space: normal; overflow-wrap: anywhere; }
</style>
