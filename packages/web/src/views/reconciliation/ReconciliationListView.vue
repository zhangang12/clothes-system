<template>
  <div class="page-container">
    <RuleHint>一张对账单<b>只能含同一类型合同</b>(材料或加工),不可混;补料合同对账可勾「并入原合同」;含票时<b>发票金额须=对账金额</b>(±0.01);累计实发超合同量时,主管审批须填超发原因放行;<b>两级审批</b>:供应商发起的先由归属业务员复核(可加扣款),再由主管审批,复核人不能自己审批。</RuleHint>
    <el-card class="search-card">
      <el-form :model="query" inline>
        <el-form-item label="关键词">
          <el-input v-model="query.keyword" placeholder="对账单号 / 款号" clearable style="width:180px" @clear="search" @keyup.enter="search" />
        </el-form-item>
        <el-form-item label="类型">
          <el-select v-model="query.type" clearable placeholder="全部" style="width:120px" @change="search">
            <el-option label="合同对账" value="CONTRACT" />
            <el-option label="非合同对账" value="NO_CONTRACT" />
            <el-option label="工时对账" value="LABOR" />
          </el-select>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="query.status" clearable placeholder="全部" style="width:110px" @change="search">
            <el-option label="草稿" value="DRAFT" />
            <el-option label="待业务复核" value="PENDING" />
            <el-option label="待主管审批" value="REVIEWED" />
            <el-option label="已确认" value="CONFIRMED" />
            <el-option label="已付款" value="PAID" />
          </el-select>
        </el-form-item>
        <el-form-item label="工厂">
          <div style="width:200px"><factory-select v-model="query.factory_id" placeholder="按名称筛选工厂" @update:model-value="search" /></div>
        </el-form-item>
        <!-- #171 YSM「对账中不能按照业务筛选么」：对账单归属合同业务员，选项是建过对账单的人 -->
        <el-form-item label="业务">
          <el-select v-model="query.created_by" clearable filterable placeholder="全部" style="width:120px" @change="search">
            <el-option v-for="o in owners" :key="o.id" :label="o.name" :value="o.id" />
          </el-select>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :icon="Search" @click="search">搜索</el-button>
          <el-button :icon="Refresh" @click="reset">重置</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card>
      <template #header>
        <div class="card-header">
          <span>对账单列表</span>
          <div>
            <el-button v-if="canBusiness" :icon="Coin" @click="openLabor">生成工时对账</el-button>
            <el-button v-if="canEdit" type="primary" :icon="Plus" @click="openCreate">新建对账单</el-button>
          </div>
        </div>
      </template>

      <div class="table-bar">
        <TableColumnScroll :table="colTableRef" />
        <TableColumnConfig :state="listCols" />
      </div>
      <el-table class="business-list-table" ref="colTableRef" :data="list" v-loading="loading" border stripe @header-dragend="onHeaderDragend">
        <el-table-column prop="reconcile_no" label="对账单编号" min-width="180" show-overflow-tooltip>
          <template #default="{ row }"><span class="num-nowrap">{{ row.reconcile_no }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('style_no')" prop="style_no" label="款号" min-width="132" show-overflow-tooltip>
          <template #default="{ row }">{{ row.style_no || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('shipment_count')" label="发货批次" width="90" align="center">
          <template #default="{ row }"><span class="num-nowrap">{{ row.shipment_count ? `${row.shipment_count} 批` : '—' }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('type')" prop="type" label="类型" width="112">
          <template #default="{ row }">
            <el-tag size="small" :type="typeTag(row.type)">{{ typeLabel(row.type) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('party')" label="工厂/版师" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.type === 'LABOR' ? (row.patternmaker_name || '版师#' + row.patternmaker_id) : (row.factory_name || (row.factory_id ? '工厂#' + row.factory_id : '—')) }}
          </template>
        </el-table-column>
        <el-table-column prop="total_amount" label="对账金额" width="124" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ (+row.total_amount).toFixed(2) }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('tax_rate')" prop="tax_rate" label="税率%" width="80" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ row.tax_rate != null ? row.tax_rate + '%' : '--' }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('tax_amount')" prop="tax_amount" label="税额" width="106" align="right">
          <template #default="{ row }"><span class="num-nowrap">{{ row.tax_amount != null ? (+row.tax_amount).toFixed(2) : '--' }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('has_invoice')" prop="has_invoice" label="含发票" width="94" align="center">
          <template #default="{ row }">
            <el-link v-if="row.invoice_parts?.length" type="primary" @click.stop="viewDetail(row)">{{ row.invoice_parts.length }} 张发票</el-link>
            <el-link v-else-if="row.invoice_url?.includes(',')" type="primary" @click.stop="viewDetail(row)">查看 {{ attachmentUrls(row.invoice_url).length }} 份</el-link>
            <el-link v-else-if="row.invoice_url" type="primary" @click.stop="preview?.open(row.invoice_url, `发票 ${row.invoice_no || row.reconcile_no || ''}`)">查看</el-link>
            <el-tag v-else size="small" :type="row.has_invoice ? 'success' : 'info'">
              {{ row.has_invoice ? '是' : '否' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('created_by_name')" prop="created_by_name" label="归属业务员" width="110" show-overflow-tooltip><template #default="{ row }">{{ row.created_by_name || '—' }}</template></el-table-column>
        <el-table-column v-if="listCols.isVisible('business_remark')" prop="business_remark" label="复核备注" min-width="140" show-overflow-tooltip><template #default="{ row }">{{ row.business_remark || '—' }}</template></el-table-column>
        <el-table-column prop="status" label="状态" width="118" fixed="right">
          <template #default="{ row }">
            <div class="status-cell">
              <el-tag :type="statusTagType(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
              <el-tooltip v-if="row.business_remark" :content="'业务复核备注：' + row.business_remark" placement="top">
                <span class="remark-dot" aria-label="有业务复核备注">注</span>
              </el-tooltip>
            </div>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('created_at')" label="创建时间" width="156">
          <template #default="{ row }"><span class="num-nowrap">{{ fmtDateTime(row.created_at) }}</span></template>
        </el-table-column>
        <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="142">
          <template #default="{ row }">
            <RowActions :items="reconciliationActions(row)" :context="row.reconcile_no" transfer-kind="reconciliation" :source="row" @transferred="load" />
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
    <el-dialog v-model="detailVisible" title="对账单详情" width="940px" style="max-width:96vw">
      <template #header="{ titleId, titleClass }">
        <DialogHeading :title-id="titleId" :title-class="titleClass" title="对账单详情">
          <RowActions v-if="detailData" toolbar :direct-count="2" :items="[{ label: '导出Excel', run: exportDetail }]"
            :context="detailData.reconcile_no" transfer-kind="reconciliation" :source="detailData" @transferred="detailVisible = false; load()" />
        </DialogHeading>
      </template>
      <template v-if="detailData">
        <CompanyAssignmentHistory kind="reconciliation" :doc-id="detailData.id" />
        <DocLinks :links="detailLinks" style="margin-bottom:12px" />
        <el-descriptions :column="3" border size="small">
          <el-descriptions-item label="对账单编号">{{ detailData.reconcile_no }}</el-descriptions-item>
          <el-descriptions-item label="款号">{{ detailData.style_no || '—' }}</el-descriptions-item>
          <el-descriptions-item label="归属业务员">{{ detailData.created_by_name || '—' }}</el-descriptions-item>
          <el-descriptions-item label="类型">{{ typeLabel(detailData.type) }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="statusTagType(detailData.status)" size="small">{{ statusLabel(detailData.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item :label="detailData.type === 'LABOR' ? '版师' : '工厂'">
            {{ detailData.type === 'LABOR'
              ? (detailData.patternmaker_name || (detailData.patternmaker_id ? '版师#' + detailData.patternmaker_id : '--'))
              : (detailData.factory_name || (detailData.factory_id ? '工厂#' + detailData.factory_id : '--')) }}
          </el-descriptions-item>
          <el-descriptions-item label="来源合同">
            <el-link v-if="detailData.contract_id" type="primary" @click="goContract(detailData.contract_id)">
              {{ detailData.contract_no || `合同#${detailData.contract_id}` }}
            </el-link>
            <span v-else>--</span>
          </el-descriptions-item>
          <el-descriptions-item label="对账金额">{{ (+detailData.total_amount).toFixed(2) }}</el-descriptions-item>
          <el-descriptions-item label="税率">{{ detailData.tax_rate != null ? detailData.tax_rate + '%' : '--' }}</el-descriptions-item>
          <el-descriptions-item label="税额">{{ detailData.tax_amount != null ? (+detailData.tax_amount).toFixed(2) : '--' }}</el-descriptions-item>
          <el-descriptions-item label="开票日期">{{ detailData.invoice_date || '待核实' }}</el-descriptions-item>
          <el-descriptions-item label="发票号">{{ detailData.invoice_parts?.length ? '共 ' + detailData.invoice_parts.length + ' 张' : detailData.invoice_no ?? '--' }}</el-descriptions-item>
          <el-descriptions-item label="发票金额">{{ detailData.invoice_amount != null ? (+detailData.invoice_amount).toFixed(2) : '--' }}</el-descriptions-item>
          <el-descriptions-item label="发票差额">{{ detailData.invoice_diff != null ? (+detailData.invoice_diff).toFixed(2) : '--' }}</el-descriptions-item>
          <!-- 供应商上传的发票文件此前只入库、界面上没有任何入口（2026-08-08 King：「供应商上传发票后，在哪里看到呀？」）。
               在页面内预览（PDF 走 iframe）：开新标签页是否内联由浏览器说了算，国产浏览器多半直接下载。
               预览组件内部会换短时签名链接——供应商上传一律落 private/，裸 URL 点开必 403 -->
          <el-descriptions-item v-if="!detailData.invoice_parts?.length" label="发票附件">
            <el-space v-if="detailData.invoice_url" wrap>
              <el-link v-for="(url, index) in attachmentUrls(detailData.invoice_url)" :key="url" type="primary" :icon="Paperclip"
                @click="preview?.open(url, `发票 ${detailData.invoice_no || ''}`)">{{ detailData.invoice_url.includes(',') ? `原件 ${index + 1}` : '查看 / 下载' }}</el-link>
            </el-space>
            <span v-else>--</span>
          </el-descriptions-item>
          <el-descriptions-item label="确认时间">{{ fmtDateTime(detailData.confirmed_at) }}</el-descriptions-item>
          <el-descriptions-item v-if="detailData.reviewed_by_name" label="业务复核">{{ detailData.reviewed_by_name }} · {{ fmtDateTime(detailData.reviewed_at) }}</el-descriptions-item>
          <el-descriptions-item v-if="detailData.confirmed_by_name" label="主管审批">{{ detailData.confirmed_by_name }}</el-descriptions-item>
          <el-descriptions-item v-if="detailData.business_remark" label="业务复核备注" :span="3">
            <span class="biz-remark-text">{{ detailData.business_remark }}</span>
          </el-descriptions-item>
          <el-descriptions-item v-if="detailData.review_remark" :label="detailData.status === 'PENDING' ? '主管退回原因' : '退回批注'" :span="3">
            <span style="color:var(--el-color-danger)">{{ detailData.review_remark }}</span>
          </el-descriptions-item>
          <el-descriptions-item v-if="detailData.over_reason" label="超发放行原因" :span="3">
            <span style="color:var(--el-color-warning)">{{ detailData.over_reason }}</span>
          </el-descriptions-item>
        </el-descriptions>
        <template v-if="detailData.invoice_parts?.length">
          <el-divider>发票明细</el-divider>
          <el-table :data="detailData.invoice_parts" border size="small">
            <el-table-column prop="invoice_no" label="发票号" min-width="170" />
            <el-table-column label="票面金额" align="right"><template #default="{row}">{{ Number(row.invoice_amount).toLocaleString('zh-CN',{ minimumFractionDigits:2, maximumFractionDigits:4 }) }}</template></el-table-column>
            <el-table-column label="本票原件"><template #default="{row}">
              <el-space v-if="row.invoice_url" wrap><el-link v-for="(url, i) in attachmentUrls(row.invoice_url)" :key="url" type="primary" @click="preview?.open(url, '发票 ' + row.invoice_no)">原件 {{ i + 1 }}</el-link></el-space>
              <span v-else>待补传</span>
            </template></el-table-column>
          </el-table>
        </template>
        <template v-if="detailData.type === 'LABOR'">
          <el-divider>工时明细（多款合并）</el-divider>
          <el-table :data="detailData.laborItems ?? []" border size="small">
            <el-table-column prop="sample_no" label="样衣编号" width="120" />
            <el-table-column prop="style_no" label="客户款号" />
            <el-table-column prop="piece_count" label="件数" width="80" align="right" />
            <el-table-column prop="labor_unit_price" label="工时单价" width="100" align="right">
              <template #default="{ row }">{{ row.labor_unit_price != null ? (+row.labor_unit_price).toFixed(2) : '--' }}</template>
            </el-table-column>
            <el-table-column prop="labor_amount" label="工时金额" width="110" align="right">
              <template #default="{ row }">{{ row.labor_amount != null ? (+row.labor_amount).toFixed(2) : '--' }}</template>
            </el-table-column>
          </el-table>
        </template>
        <template v-else-if="detailData.type === 'NO_CONTRACT'">
          <el-divider>费用明细（无合同空白对账单{{ detailData.sub_type ? '·' + subTypeLabel(detailData.sub_type) : '' }}）</el-divider>
          <el-table :data="detailData.expenseItems ?? []" border size="small">
            <el-table-column prop="expense_name" label="费用项目/事由" />
            <el-table-column prop="style_no" label="相关款号" width="110"><template #default="{ row }">{{ row.style_no || '—' }}</template></el-table-column>
            <el-table-column prop="amount" label="金额" width="120" align="right"><template #default="{ row }">{{ (+row.amount).toFixed(2) }}</template></el-table-column>
            <el-table-column prop="attach_url" label="附件" width="90"><template #default="{ row }"><el-link v-if="row.attach_url" :href="row.attach_url" target="_blank" type="primary">查看</el-link><span v-else>—</span></template></el-table-column>
          </el-table>
        </template>
        <template v-else>
          <!-- 有扣款才显示这一块，没有的单据不平白多一张空表 -->
          <template v-if="(detailData.expenseItems ?? []).length">
            <el-divider>费用 / 扣款调整（合同保持原样，调整只发生在对账）</el-divider>
            <el-table :data="detailData.expenseItems" border size="small">
              <el-table-column prop="expense_name" label="事由" min-width="180" />
              <el-table-column prop="style_no" label="相关款号" width="110"><template #default="{ row }">{{ row.style_no || '—' }}</template></el-table-column>
              <el-table-column prop="amount" label="金额" width="120" align="right">
                <template #default="{ row }"><span :class="+row.amount < 0 ? 'ded-minus' : 'ded-plus'">{{ (+row.amount).toFixed(2) }}</span></template>
              </el-table-column>
              <el-table-column label="附件" width="110">
                <template #default="{ row }">
                  <template v-if="row.attach_url">
                    <el-link v-for="(u, i) in String(row.attach_url).split(',').filter(Boolean)" :key="i"
                      type="primary" style="margin-right:6px" @click="preview?.open(u, '扣款附件')">图{{ i + 1 }}</el-link>
                  </template>
                  <span v-else>—</span>
                </template>
              </el-table-column>
            </el-table>
            <div class="labor-sum">
              发货金额 ¥{{ (Number(detailData.total_amount) - detailDeductionTotal).toFixed(2) }}
              <span :class="detailDeductionTotal < 0 ? 'ded-minus' : 'ded-plus'">
                {{ detailDeductionTotal < 0 ? '− 扣款' : '＋ 费用' }} ¥{{ Math.abs(detailDeductionTotal).toFixed(2) }}
              </span>
              ＝ 对账金额 <b>¥{{ Number(detailData.total_amount).toFixed(2) }}</b>
            </div>
          </template>
          <el-divider>出货明细（一单多合同·批次可跳来源合同）</el-divider>
          <el-table :data="shipmentDetailRows" border size="small" :row-class-name="shipRowClass">
            <el-table-column prop="shipment_id" label="出货单ID" width="82" />
            <el-table-column prop="contract_id" label="来源合同" min-width="145">
              <template #default="{ row }">
                <el-link v-if="row.contract_id" type="primary" @click="goContract(row.contract_id)">
                  {{ row.contract_no || (String(row.contract_id) === String(detailData.contract_id) && detailData.contract_no
                    ? detailData.contract_no : ('#' + row.contract_id)) }}
                </el-link>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column prop="style_no" label="款号" min-width="120">
              <template #default="{ row }">{{ row.style_no || '—' }}</template>
            </el-table-column>
            <el-table-column prop="item_name" label="品名" min-width="140">
              <template #default="{ row }">
                <!-- 逐品名行缩进显示；批次没按行填报时仍是整批一行（品名即发货单号）-->
                <span :style="row._sub ? 'padding-left:14px;color:var(--el-text-color-regular)' : ''">
                  {{ row._sub ? '└ ' : '' }}{{ row.item_name ?? '—' }}
                </span>
              </template>
            </el-table-column>
            <el-table-column prop="snapshot_unit_price" label="单价" width="95" align="right">
              <template #default="{ row }"><span class="num-cell">{{ (+row.snapshot_unit_price).toFixed(4) }}</span></template>
            </el-table-column>
            <el-table-column prop="contract_qty" label="合同数量" width="100" align="right">
              <template #default="{ row }">
                <span class="num-cell contract-qty-cell">{{ fmtQty(row.contract_qty) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="qty" label="发货数量" width="108" align="right">
              <template #default="{ row }">
                <span
                  class="num-cell"
                  :class="{ 'qty-over': isOverContractQty(row) }"
                  :title="isOverContractQty(row) ? `超出合同数量 +${fmtQty(+row.qty - +row.contract_qty)}` : ''"
                >{{ fmtQty(row.qty) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="amount" label="金额" width="105" align="right">
              <template #default="{ row }"><span class="num-cell">{{ (+row.amount).toFixed(2) }}</span></template>
            </el-table-column>
          </el-table>
          <div v-if="shipmentQtySummary" class="labor-sum">
            本次发货合计 <b>{{ fmtQty(shipmentQtySummary.shipped) }}</b>
            <template v-if="shipmentQtySummary.contractQty != null">
              <span class="muted" style="margin:0 6px">|</span>
              合同数量 <b>{{ fmtQty(shipmentQtySummary.contractQty) }}</b>
              <span v-if="shipmentQtySummary.diff > 0.0001" class="qty-over" style="margin-left:8px">
                （超发 +{{ fmtQty(shipmentQtySummary.diff) }}）
              </span>
              <span v-else-if="shipmentQtySummary.diff < -0.0001" class="muted" style="margin-left:8px">
                （差量 {{ fmtQty(shipmentQtySummary.diff) }}）
              </span>
              <span v-else style="color:var(--el-color-success);margin-left:8px">（与合同数量一致）</span>
            </template>
          </div>
        </template>
      </template>
      <template #footer>
        <el-button @click="detailVisible = false">关闭</el-button>
        <el-button v-if="detailData && canReviewRow(detailData)" type="primary"
          :disabled="!!busyKey" @click="openReview(detailData)">业务复核</el-button>
        <el-button v-if="detailData && canApproveRow(detailData)" :disabled="!!busyKey" @click="doReject(detailData, true)">退回业务</el-button>
        <el-button v-if="detailData && canApproveRow(detailData)" type="success"
          :loading="busyKey === `confirm:${detailData.id}`" :disabled="!!busyKey" @click="doConfirm(detailData)">主管审批</el-button>
      </template>
    </el-dialog>

    <!-- 生成工时对账弹窗：勾选同一版师的已对账样衣 -->
    <el-dialog v-model="laborVisible" title="生成工时对账（勾选多款样衣·同一版师）" width="820px">
      <el-alert
        type="info" :closable="false" show-icon style="margin-bottom:12px"
        title="仅显示「已对账」状态的样衣；一张工时对账单需为同一版师，勾选后合并金额生成对账单草稿，提交后等主管审批。"
      />
      <el-form inline style="margin-bottom:8px">
        <el-form-item label="筛选">
          <el-input v-model="laborKeyword" clearable placeholder="样衣编号 / 款号 / 版师" style="width:240px" />
        </el-form-item>
        <el-form-item>
          <span class="muted" style="font-size:12px">共 {{ laborSamples.length }} 款可选{{ laborKeyword ? `，匹配 ${laborSamplesShown.length} 款` : '' }}</span>
        </el-form-item>
      </el-form>
      <el-table
        :data="laborSamplesShown" v-loading="laborLoading" border size="small"
        max-height="420" @selection-change="onLaborSelect"
      >
        <el-table-column type="selection" width="46" />
        <el-table-column prop="sample_no" label="样衣编号" width="130" />
        <el-table-column prop="style_no" label="客户款号" width="120" />
        <el-table-column prop="patternmaker_name" label="版师" width="100">
          <template #default="{ row }">{{ row.patternmaker_name || ('#' + (row.patternmaker_id ?? '')) }}</template>
        </el-table-column>
        <el-table-column prop="piece_count" label="件数" width="70" align="right" />
        <el-table-column prop="labor_unit_price" label="工时单价" width="90" align="right">
          <template #default="{ row }">{{ row.labor_unit_price != null ? (+row.labor_unit_price).toFixed(2) : '--' }}</template>
        </el-table-column>
        <el-table-column prop="labor_amount" label="工时金额" width="100" align="right">
          <template #default="{ row }">{{ row.labor_amount != null ? (+row.labor_amount).toFixed(2) : '--' }}</template>
        </el-table-column>
      </el-table>
      <div class="labor-sum">已选 {{ laborSelection.length }} 款 · 合计工时金额 ¥{{ laborTotal.toFixed(2) }}</div>
      <template #footer>
        <el-button @click="laborVisible = false">取消</el-button>
        <el-button type="primary" :loading="laborSaving" :disabled="!laborSelection.length" @click="doGenerateLabor">生成工时对账单</el-button>
      </template>
    </el-dialog>

    <!-- 新建对账单弹窗 -->
    <el-dialog v-model="createVisible" title="新建对账单" width="800px" @closed="resetCreateForm">
      <el-form scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" ref="createFormRef" :model="createForm" :rules="createRules" label-width="90px">
        <el-row :gutter="16">
          <el-col :span="8">
            <el-form-item label="类型" prop="type">
              <el-select v-model="createForm.type" style="width:100%">
                <el-option label="合同对账" value="CONTRACT" />
                <el-option label="非合同对账" value="NO_CONTRACT" />
              </el-select>
            </el-form-item>
          </el-col>
          <!-- 无合同:直接按名称选工厂;合同对账:搜款号→选合同,自动带出工厂(免填数字ID) -->
          <template v-if="createForm.type === 'NO_CONTRACT'">
            <el-col :span="8">
              <el-form-item label="工厂" prop="factory_id">
                <factory-select v-model="createForm.factory_id" />
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="费用类型">
                <!-- 选项来自共享清单：「预付款」已停用（与付款管理的预付款同名却互不相通、
                     冲抵时算不进余额），新建不再可选；历史单据仍能正常显示 -->
                <el-select v-model="createForm.subType" style="width:100%">
                  <el-option v-for="t in RECONCILE_SUBTYPE_OPTIONS" :key="t" :label="RECONCILE_SUBTYPE_LABEL[t]" :value="t" />
                </el-select>
              </el-form-item>
            </el-col>
          </template>
          <template v-else>
            <el-col :span="8">
              <el-form-item label="款号">
                <el-input v-model="styleSearch" placeholder="输入款号回车搜合同" clearable @keyup.enter="searchContracts" @clear="onClearStyle">
                  <template #append><el-button :loading="contractLoading" @click="searchContracts">搜合同</el-button></template>
                </el-input>
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="选合同" prop="contract_id">
                <el-select v-model="createForm.contract_id" filterable clearable placeholder="先搜款号,再选合同" style="width:100%" @change="onPickContract">
                  <el-option v-for="c in styleContracts" :key="c.id" :label="contractLabel(c)" :value="c.id" />
                </el-select>
              </el-form-item>
            </el-col>
          </template>
        </el-row>
        <!-- 合同对账:选中合同后展示带出的工厂 + 补料并入原合同 -->
        <el-row v-if="createForm.type !== 'NO_CONTRACT'" :gutter="16">
          <el-col :span="24">
            <div class="picked-bar">
              <span v-if="createForm.contract_id">选中合同带出工厂：<b>{{ pickedFactoryName || ('工厂#' + createForm.factory_id) }}</b></span>
              <span v-else class="muted">尚未选择合同（先在上方搜款号）</span>
              <el-checkbox v-model="createForm.merge_into_parent" style="margin-left:16px">补料对账并入原合同（仅补料合同可勾，货款归母合同名下）</el-checkbox>
            </div>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="8">
            <el-form-item label="税率%">
              <el-input-number v-model="createForm.tax_rate" :min="0" :max="100" :precision="2" style="width:100%" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="发票号">
              <el-input v-model="createForm.invoice_no" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="发票金额">
              <el-input-number v-model="createForm.invoice_amount" :min="0" :precision="2" style="width:100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="开票日期"><el-date-picker v-model="createForm.invoice_date" value-format="YYYY-MM-DD" placeholder="按票面填写" /></el-form-item>
        <el-form-item label="发票原件"><InvoiceImageInput v-if="createVisible" v-model:url="createForm.invoice_url" v-model:number="createForm.invoice_no" @busy="createOcrBusy=$event" /></el-form-item>
        <el-form-item label="备注">
          <el-input v-model="createForm.description" type="textarea" :rows="2" />
        </el-form-item>

        <!-- 合同对账：出货明细（一单多合同：每批次可填各自来源合同/款号；仅同一类型合同） -->
        <template v-if="createForm.type !== 'NO_CONTRACT'">
          <el-divider>出货明细（一单多合同：每批次可填各自来源合同/款号；仅限同一类型合同）</el-divider>
          <div v-for="(s, idx) in createForm.shipments" :key="idx" class="item-row">
            <el-row :gutter="8" align="middle">
              <el-col :span="3"><el-input-number v-model="s.shipment_id" :min="1" :controls="false" placeholder="出货单ID" style="width:100%" /></el-col>
              <el-col :span="3">
                <el-select v-model="s.contract_id" filterable clearable placeholder="合同" style="width:100%">
                  <el-option v-for="c in styleContracts" :key="c.id" :label="c.contract_no" :value="c.id" />
                </el-select>
              </el-col>
              <el-col :span="3"><el-input v-model="s.style_no" placeholder="款号" /></el-col>
              <el-col :span="4"><el-input v-model="s.item_name" placeholder="品名" /></el-col>
              <el-col :span="4"><el-input-number v-model="s.snapshot_unit_price" :min="0" :precision="4" :controls="false" placeholder="单价" style="width:100%" /></el-col>
              <el-col :span="3"><el-input-number v-model="s.qty" :min="0" :precision="2" :controls="false" placeholder="数量" style="width:100%" /></el-col>
              <el-col :span="2"><span class="amount">{{ s.snapshot_unit_price && s.qty ? (s.snapshot_unit_price * s.qty).toFixed(2) : '--' }}</span></el-col>
              <el-col :span="2"><el-button link type="danger" @click="removeShipment(idx)">删</el-button></el-col>
            </el-row>
          </div>
          <el-button style="width:100%;margin-top:8px" @click="addShipment">+ 添加出货行</el-button>

          <!-- 扣款明细（#74）：已确认合同要打折/次品退货时，合同不动，在这里扣 -->
          <el-divider>费用 / 扣款调整（可不填）</el-divider>
          <div class="adj-hint">
            <b>加钱填正数</b>：运费、版费、打样费等对方垫付的；
            <b>减钱填负数</b>：打折、次品退货、短装扣款。合同不用改，调整只发生在对账。
          </div>
          <div v-for="(d, idx) in createForm.deductions" :key="'d' + idx" class="item-row">
            <el-row :gutter="8" align="top">
              <el-col :span="7"><el-input v-model="d.reason" placeholder="事由，如：运费 / 次品退货 20 件" /></el-col>
              <el-col :span="5">
                <el-input-number v-model="d.amount" :precision="2" :controls="false" placeholder="加钱正数/减钱负数" style="width:100%" />
              </el-col>
              <el-col :span="4"><el-input v-model="d.style_no" placeholder="相关款号(可空)" /></el-col>
              <el-col :span="6"><file-upload v-model="d.attach_url" :limit="3" multiple tip="照片/说明" /></el-col>
              <el-col :span="2"><el-button link type="danger" @click="removeDeduction(idx)">删</el-button></el-col>
            </el-row>
          </div>
          <el-button style="width:100%;margin-top:8px" @click="addDeduction">+ 添加费用 / 扣款行</el-button>
          <!-- 金额构成必须当场算给业务看：只显示一个总额，扣错了没人发现 -->
          <div v-if="createForm.deductions.length" class="labor-sum">
            发货金额 ¥{{ shipGoodsTotal.toFixed(2) }}
            <span :class="deductionTotal < 0 ? 'ded-minus' : 'ded-plus'">
              {{ deductionTotal < 0 ? '− 扣款' : '＋ 费用' }} ¥{{ Math.abs(deductionTotal).toFixed(2) }}
            </span>
            ＝ 对账金额 <b>¥{{ (shipGoodsTotal + deductionTotal).toFixed(2) }}</b>
          </div>
        </template>

        <!-- 无合同空白对账单：费用明细（费用项目/事由·金额·相关款号可空·附件） -->
        <template v-else>
          <el-divider>费用明细（无合同空白对账单：费用项目/金额/相关款号/附件）</el-divider>
          <div v-for="(e, idx) in createForm.expenses" :key="idx" class="item-row">
            <div style="display:flex;gap:12px;align-items:center;margin-bottom:6px"><span>凭据数量</span><el-input-number v-model="e.qty" :precision="4" :min="0" :controls="false" placeholder="可留空" /><span>原单价</span><el-input-number v-model="e.unit_price" :precision="4" :min="0" :controls="false" placeholder="可留空" /></div>
            <el-row :gutter="8" align="middle">
              <el-col :span="8"><el-input v-model="e.expense_name" placeholder="费用项目/事由" /></el-col>
              <el-col :span="5"><el-input-number v-model="e.amount" :min="0" :precision="2" :controls="false" placeholder="金额" style="width:100%" /></el-col>
              <el-col :span="5"><el-input v-model="e.style_no" placeholder="相关款号(可空)" /></el-col>
              <el-col :span="4"><el-input v-model="e.attach_url" placeholder="附件URL(可空)" /></el-col>
              <el-col :span="2"><el-button link type="danger" @click="removeExpense(idx)">删</el-button></el-col>
            </el-row>
          </div>
          <el-button style="width:100%;margin-top:8px" @click="addExpense">+ 添加费用行</el-button>
          <div class="labor-sum">合计费用 ¥{{ expenseTotal.toFixed(2) }}</div>
        </template>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doCreate">保存</el-button>
      </template>
    </el-dialog>
  </div>

    <!-- 发票等附件在页面内预览，不再靠浏览器开新标签（2026-08-10 King：能不能直接点开，不要下载）-->
    <!-- 改草稿：只放开非结构性字段 -->
    <!-- #178 业务复核：发完货才知道的扣款在这里加；改了扣款对账金额跟着变，主管批完后供应商门户才看得到 -->
    <el-dialog v-model="returnVisible" title="退回合同重新对账" width="490px" destroy-on-close>
      <p>{{ returnRow?.reconcile_no }} · 对账金额 {{ Number(returnRow?.total_amount ?? 0).toFixed(2) }} {{ returnRow?.currency }}</p>
      <p>退回后，本单退出有效对账清单，原发票信息留档，发货批次回到合同等待重新审批。</p>
      <el-input v-model="returnReason" type="textarea" maxlength="200" show-word-limit placeholder="填写退回原因" />
      <el-checkbox v-model="cancelRequests">同时撤销仅关联本单、尚未批准的未付申请</el-checkbox>
      <template #footer><el-button @click="returnVisible=false">取消</el-button><el-button type="danger" :loading="returnBusy" :disabled="!returnReason.trim()" @click="submitReturn">确认退回</el-button></template>
    </el-dialog>
    <el-dialog v-model="reviewVisible" :title="`业务复核 · ${reviewRow?.reconcile_no ?? ''}`" width="760px" destroy-on-close>
      <div v-loading="reviewLoading">
        <el-alert v-if="reviewRow?.review_remark" type="warning" :closable="false" show-icon
          :title="`主管退回原因：${reviewRow.review_remark}`" style="margin-bottom:12px" />
        <template v-if="reviewRow?.type === 'CONTRACT'">
          <div class="adj-hint">
            <b>减钱填负数</b>：次品退货、短装、延期等扣款；<b>加钱填正数</b>：运费、版费等。
            扣款在主管审批通过后才显示给供应商。
          </div>
          <div v-for="(d, idx) in reviewDeductions" :key="'rv' + idx" class="item-row">
            <el-row :gutter="8" align="top">
              <el-col :span="7"><el-input v-model="d.reason" placeholder="事由，如：次品退货 20 件" /></el-col>
              <el-col :span="5">
                <el-input-number v-model="d.amount" :precision="2" :controls="false" placeholder="减钱负数/加钱正数" style="width:100%" />
              </el-col>
              <el-col :span="4"><el-input v-model="d.style_no" placeholder="相关款号(可空)" maxlength="60" /></el-col>
              <el-col :span="6"><file-upload v-model="d.attach_url" :limit="3" multiple tip="照片/说明" /></el-col>
              <el-col :span="2"><el-button link type="danger" @click="reviewDeductions.splice(idx, 1)">删</el-button></el-col>
            </el-row>
          </div>
          <el-button style="width:100%;margin-top:8px" @click="reviewDeductions.push({ reason: '', amount: undefined, style_no: '', attach_url: '' })">+ 添加扣款 / 费用行</el-button>
          <div class="labor-sum">
            发货金额 ¥{{ reviewGoods.toFixed(2) }}
            <span :class="reviewDedTotal < 0 ? 'ded-minus' : 'ded-plus'">
              {{ reviewDedTotal < 0 ? '− 扣款' : '＋ 费用' }} ¥{{ Math.abs(reviewDedTotal).toFixed(2) }}
            </span>
            ＝ 对账金额 <b>¥{{ (reviewGoods + reviewDedTotal).toFixed(2) }}</b>
          </div>
        </template>
        <p v-else class="adj-hint">对账金额 ¥{{ (+(reviewRow?.total_amount ?? 0)).toFixed(2) }}。这类对账单复核时不改明细。</p>
        <div class="review-remark-box">
          <div class="review-remark-label">业务复核备注 <span class="review-remark-hint">（选填，供主管审批查看，不会显示给供应商）</span></div>
          <el-input
            v-model="reviewBusinessRemark"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-word-limit
            placeholder="例如：实发数量超过合同数量的原因、客户加单确认、差量或费用说明等"
          />
        </div>
      </div>
      <template #footer>
        <el-button @click="reviewVisible = false">取消</el-button>
        <el-button type="primary" :loading="busyKey === `review:${reviewRow?.id}`"
          :disabled="reviewLoading || !!busyKey" @click="submitReview">复核通过，交主管审批</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="editDraftVisible" title="修改对账单草稿" width="460px" destroy-on-close>
      <el-form label-width="92px">
        <el-form-item label="发票原件"><InvoiceImageInput v-if="editDraftVisible" :key="editDraftId ?? 0" v-model:url="editDraftForm.invoice_url" v-model:number="editDraftForm.invoice_no" @busy="editOcrBusy=$event" /></el-form-item>
        <el-form-item label="开票日期"><el-date-picker v-model="editDraftForm.invoice_date" value-format="YYYY-MM-DD" placeholder="按票面填写" /></el-form-item>
        <el-form-item label="发票号"><el-input v-model="editDraftForm.invoice_no" placeholder="没有就留空" /></el-form-item>
        <el-form-item label="发票金额"><el-input-number v-model="editDraftForm.invoice_amount" :min="0" :precision="2" :controls="false" style="width:100%" /></el-form-item>
        <el-form-item label="税率(%)"><el-input-number v-model="editDraftForm.tax_rate" :min="0" :max="100" :precision="2" :controls="false" style="width:100%" /></el-form-item>
        <el-form-item label="说明"><el-input v-model="editDraftForm.description" type="textarea" :rows="3" /></el-form-item>
      </el-form>
      <div class="hint">批次和费用明细属于结构性内容，改动牵扯批次占用与金额重算——需要改这些请删掉草稿重新建。</div>
      <template #footer>
        <el-button @click="editDraftVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingDraft" @click="doSaveDraft">保存</el-button>
      </template>
    </el-dialog>

    <FilePreviewDialog ref="preview" />
</template>

<script setup lang="ts">
import DialogHeading from '@/components/DialogHeading.vue';
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import InvoiceImageInput from './InvoiceImageInput.vue';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import { errToast } from '@/api';
import { ref, reactive, computed, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useListState, useColumnWidths } from '@/utils/listState';
import { APPROVAL_CHANGED, OPEN_APPROVAL_DETAIL } from '@/api/reconciliation';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { fmtDateTime } from '@/utils/format';
import { Search, Refresh, Plus, Coin, Paperclip } from '@element-plus/icons-vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import FileUpload from '@/components/FileUpload.vue';
import type { FormInstance, FormRules } from 'element-plus';
import { reconciliationApi } from '@/api/reconciliation';
import { exportReconciliationExcel } from '@/utils/reconciliationExcel';
import { sampleApi } from '@/api/sample';
import { contractApi } from '@/api/contract';
import { paymentRequestApi } from '@/api/payment';
import type { DocLink } from '@/components/DocLinks.vue';
import FactorySelect from '@/components/FactorySelect.vue';
import { useAuthStore } from '@/stores/auth';
import { attachmentUrls, UserRole, RECONCILE_SUBTYPE_OPTIONS, RECONCILE_SUBTYPE_LABEL } from '@i9/types';

const authStore = useAuthStore();
const listCols = useTableColumns(
  'reconciliations.list',
  [
    { key: 'style_no', label: '款号' },
    { key: 'shipment_count', label: '发货批次' },
    { key: 'type', label: '类型' },
    { key: 'party', label: '工厂/版师' },
    { key: 'tax_rate', label: '税率%' },
    { key: 'tax_amount', label: '税额' },
    { key: 'has_invoice', label: '含发票' },
    { key: 'created_by_name', label: '归属业务员' },
    { key: 'business_remark', label: '复核备注', defaultHidden: true },
    { key: 'created_at', label: '创建时间' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => colTableRef.value?.doLayout?.()); },
);
const route = useRoute();
const router = useRouter();
const preview = ref<any>(null);
// 改草稿
const editDraftVisible = ref(false);
const savingDraft = ref(false);
const editDraftId = ref<number | null>(null);
const createOcrBusy=ref(false), editOcrBusy=ref(false);
const editDraftForm = reactive<any>({ invoice_url: '', invoice_no: '', invoice_amount: undefined, tax_rate: undefined, description: '' });
function openEditDraft(row: any) {
  editDraftId.value = row.id;
  Object.assign(editDraftForm, {
    invoice_date: row.invoice_date || undefined, invoice_url: row.invoice_url ?? '', invoice_no: row.invoice_no ?? '',
    invoice_amount: row.invoice_amount != null ? +row.invoice_amount : undefined,
    tax_rate: row.tax_rate != null ? +row.tax_rate : undefined,
    description: row.description ?? '',
  });
  editDraftVisible.value = true;
}
async function doSaveDraft() {
  if (!editDraftId.value) return;
  savingDraft.value = true;
  try {
    if(editOcrBusy.value){ElMessage.warning('请等待发票识别完成');return}
    await reconciliationApi.updateDraft(editDraftId.value, { ...editDraftForm });
    ElMessage.success('已保存');
    editDraftVisible.value = false;
    load();
  } finally { savingDraft.value = false; }
}

/**
 * 出货明细摊成「逐品名」行（2026-08-11 King：合同里多个品名、单价不同，
 * 要按数量×单价一行一行列，不要一个平均价）。
 *
 * 对账行是**按发货批次**存的，单价取批次锁价——一个批次含多个品名时那就是加权平均
 * （实证 DZ-MNA263M525-001：9941 × 15.3130，实际是 4 条不同单价的料，合计分毫不差）。
 * 逐品名数据在批次的 items 里（后端详情已带出）。
 * 【两种都要兼容】门户发货时「按物料行填写实发数」是可选的，只有部分批次有 items；
 * 没有的批次照旧整批一行，不要因为摊开而把它们弄丢。
 */
function fmtQty(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return String(Number(n.toFixed(4)));
}
function isOverContractQty(row: any): boolean {
  if (row?.contract_qty == null || row?.qty == null) return false;
  return Number(row.qty) > Number(row.contract_qty) + 0.0001;
}
const shipRowClass = ({ row }: { row: any }) => (row?._sub ? 'ship-sub' : '');
const shipmentDetailRows = computed(() => {
  const out: any[] = [];
  for (const s of (detailData.value?.shipments ?? []) as any[]) {
    const items: any[] = s.items ?? [];
    if (!items.length) { out.push(s); continue; }
    // 批次汇总行保留（看得到这一批总额），其下挂逐品名行
    out.push({ ...s, _batch: true });
    for (const it of items) {
      out.push({
        _sub: true,
        shipment_id: '', contract_id: null, style_no: '',
        item_name: it.item_name,
        snapshot_unit_price: it.unit_price,
        contract_qty: it.contract_qty ?? null,
        qty: it.qty,
        amount: it.amount ?? (+it.unit_price || 0) * (+it.qty || 0),
      });
    }
  }
  return out;
});
// 汇总本次对账发货总量；单合同时同时展示合同总量与差量，方便一单多批核对
const shipmentQtySummary = computed(() => {
  const ships: any[] = detailData.value?.shipments ?? [];
  if (!ships.length) return null;
  const shipped = ships.reduce((acc, s) => acc + (Number(s.qty) || 0), 0);
  const cids = new Set(ships.map((s) => Number(s.contract_id || detailData.value?.contract_id || 0)).filter(Boolean));
  let contractQty: number | null = null;
  if (cids.size <= 1) {
    if (detailData.value?.contract_qty != null) contractQty = Number(detailData.value.contract_qty);
    else if (ships.length === 1 && ships[0].contract_qty != null) contractQty = Number(ships[0].contract_qty);
  }
  return {
    shipped,
    contractQty,
    diff: contractQty != null ? shipped - contractQty : 0,
  };
});
const canCorrect = computed(() => authStore.canMenu('reconciliations') && authStore.hasRole(UserRole.ADMIN, UserRole.FINANCE));

// 合同号可点跳合同页（对账付款串流程 B7/C12）。原先跳的是 Contracts?open=<id> 让列表开弹框，
// 但多页签以 fullPath 为键、标题取 meta.title，?open=3 与 ?open=7 会开出两个都叫「合同管理」
// 的页签、分不清；改跳合同自己的 :id 路由，页签能自动带出「#id」。
function goContract(contractId: number) {
  detailVisible.value = false;
  router.push({ name: 'ContractEdit', params: { id: contractId } });
}
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.FINANCE) || authStore.hasRole(UserRole.BUSINESS));
// #178（11-04 老板拍板）：业务复核 = 归属业务员（主管/管理员可代）；主管审批只有主管，且不能审自己复核的
const isSupervisor = computed(() => authStore.role === UserRole.SUPERVISOR);
const isMine = (row: any) => authStore.userId != null && Number(row.created_by) === authStore.userId;
const canReviewRow = (row: any) => row.status === 'PENDING'
  && (authStore.hasRole(UserRole.ADMIN) || (authStore.hasRole(UserRole.BUSINESS) && isMine(row)));
const canApproveRow = (row: any) => row.status === 'REVIEWED' && isSupervisor.value
  && !(row.reviewed_by != null && Number(row.reviewed_by) === authStore.userId);
const canRejectRow = (row: any) => canReviewRow(row) || (row.status === 'REVIEWED' && authStore.hasRole(UserRole.ADMIN));
// 与付款页「新建付款申请」同一套口径（后端 POST /payments/requests 放行 ADMIN/FINANCE/BUSINESS）
const canCreatePayment = computed(() => authStore.hasRole(UserRole.ADMIN)
  || authStore.hasRole(UserRole.FINANCE) || authStore.hasRole(UserRole.BUSINESS));

/**
 * 从对账单直接去建付款申请，把对账单/工厂/金额/款号都带过去（2026-08-08 King 反馈）。
 * 金额优先取发票金额——他的原话是「按发票生成付款申请单」，有票就以票面为准；
 * 没票才退回对账金额。真正的校验仍在后端（状态闸门、工厂一致性、累计超付拦截）。
 */
function goCreatePayment(row: any) {
  router.push({
    path: '/payments',
    query: {
      tab: 'request', create: '1',
      reconcile_id: String(row.id),
      type: row.type ?? 'CONTRACT',
      ...(row.factory_id != null ? { factory_id: String(row.factory_id) } : {}),
      amount: String(row.invoice_amount ?? row.total_amount ?? ''),
      ...(row.style_no ? { related_style_no: String(row.style_no) } : {}),
    },
  });
}
const canBusiness = computed(() =>
  authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.FINANCE) || authStore.hasRole(UserRole.BUSINESS));

function statusLabel(s: string) {
  return { DRAFT: '草稿', PENDING: '待业务复核', REVIEWED: '待主管审批', CONFIRMED: '已确认', PAID: '已付款' }[s] ?? s;
}
function statusTagType(s: string): any {
  return { DRAFT: 'info', PENDING: 'warning', REVIEWED: 'warning', CONFIRMED: 'primary', PAID: 'success' }[s] ?? 'info';
}
function typeLabel(t: string) {
  return { CONTRACT: '合同对账', NO_CONTRACT: '非合同对账', LABOR: '工时对账' }[t] ?? t;
}
// 用共享的标签表：历史单据里还有 PREPAY，要能显示（并带上「已停用」字样），
// 但它已不在新建下拉里 —— 两处各写一份的话，退役一个值就会漏改一处
function subTypeLabel(s: string) {
  return (RECONCILE_SUBTYPE_LABEL as Record<string, string>)[s] ?? s;
}
function typeTag(t: string): any {
  return { CONTRACT: 'primary', NO_CONTRACT: 'warning', LABOR: 'success' }[t] ?? 'info';
}

const loading = ref(false);
const saving = ref(false);
const list = ref<any[]>([]);
const total = ref(0);
const query = reactive({
  page: 1, size: 20, keyword: '',
  type: undefined as string | undefined,
  status: undefined as string | undefined,
  factory_id: undefined as number | undefined,
  created_by: undefined as number | undefined, // #171 业务
});
// #171 业务下拉选项；拿不到就空着，不挡列表
const owners = ref<Array<{ id: number; name: string }>>([]);
async function loadOwners() {
  try { owners.value = ((await reconciliationApi.owners()) as any)?.data ?? []; } catch { owners.value = []; }
}
// 返回列表时筛选条件、页码、调过的列宽保持原样（#139/#140，见 utils/listState.ts）
useListState('reconciliations', { query });
const { tableRef: colTableRef, onHeaderDragend } = useColumnWidths('reconciliations');

async function load() {
  loading.value = true;
  try {
    const res = await reconciliationApi.list(query);
    list.value = res?.data ?? [];
    total.value = res?.data?.total ?? res?.total ?? 0;
  } finally { loading.value = false; }
}

// 点「搜索」/改筛选条件时页码归 1（B107）：翻到第 3 页再搜，结果不足 3 页会得到一张空表
function search() { query.page = 1; load(); }
function reset() {
  Object.assign(query, { keyword: '', type: undefined, status: undefined, factory_id: undefined, created_by: undefined, page: 1 });
  load();
}

async function reopenApprovalDetail(event: Event) {
  const id = Number((event as CustomEvent).detail);
  if (id !== Number(route.params.id)) return;
  try { await viewDetail({ id }); }
  catch { /* 接口拦截器显示当前错误 */ }
}
onBeforeUnmount(() => window.removeEventListener(OPEN_APPROVAL_DETAIL, reopenApprovalDetail));
onMounted(async () => {
  window.addEventListener(OPEN_APPROVAL_DETAIL, reopenApprovalDetail);
  loadOwners();
  await load();
  // 别的单据跳过来(/reconciliations/:id/view):自动打开该对账单详情。
  // 该单可能不在当前页,故列表里找不到就只按 id 开,工厂名由详情接口自己带。
  const rid = Number(route.params.id);
  if (rid) {
    try { await viewDetail(list.value.find((r: any) => r.id === rid) ?? { id: rid }); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '对账单不存在或已删除'); }
  }
});

// Detail
const detailVisible = ref(false);
const detailData = ref<any>(null);

// 下游·付款申请。付款模块没有详情页(只有列表),故 chip 落到付款列表并按本对账单过滤，
// 而不是硬造一个详情路由。上游合同链接不在这里，见「来源合同」那行的 goContract。
const detailPRs = ref<any[]>([]);
const detailLinks = computed<DocLink[]>(() =>
  detailPRs.value.map((p) => ({
    key: p.id,
    text: `付款申请 ${p.pr_no}`,
    type: p.approval_status === 'PAID' ? 'success' : 'warning',
    to: { name: 'Payments', query: { tab: 'request', reconcile_id: String(detailData.value?.id ?? '') } },
  })),
);
async function loadDetailLinks(reconcileId: number) {
  detailPRs.value = [];
  // 没有「付款管理」菜单就别查：付款列表接口已挂 @MenuAccess('payments')，无权限的账号
  // （船务、被自定义 menu_keys 的账号）一查就是 403，拦截器会在详情弹框上冒红字。
  // 这一块是附加信息，查不了就不显示
  if (!authStore.canMenu('payments')) return;
  // 反查失败不能带崩详情弹框——关联链接是附加信息，不是主内容
  try {
    const res: any = await paymentRequestApi.list({ reconcile_id: reconcileId, page: 1, size: 50 });
    // 再筛一道防串单：付款列表原先无 query DTO、不做白名单校验，后端万一没接住
    // reconcile_id 会静默回全量——那会把别家的付款申请挂到这张对账单上，比不显示更糟
    detailPRs.value = ((res?.data ?? []) as any[]).filter((p) => Number(p.reconcile_id) === Number(reconcileId));
  } catch { /* 反查失败宁可不显示，也不显示错的关联 */ }
}
// 详情接口不回 factory_name(仅列表补名),合并列表行的工厂名,供弹框导出用。
// 行上没有时不能覆盖——否则会把详情自己的 factory_name 抹成 undefined。
async function viewDetail(row: any) {
  const res = await reconciliationApi.get(row.id);
  const detail = res?.data ?? res;
  detailData.value = { ...detail, ...(row.factory_name ? { factory_name: row.factory_name } : {}) };
  detailVisible.value = true;
  void loadDetailLinks(row.id); // 不 await：关联单据是附加信息，不该拖住弹框打开
}
// 导出 Excel(取详情含发货/工时/费用明细;.xls)
async function exportRow(row: any) {
  try {
    const res: any = await reconciliationApi.get(row.id);
    exportReconciliationExcel({ ...(res.data ?? res), factory_name: row.factory_name });
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}
// 弹框内导出(复用已取的详情,不再请求)
function exportDetail() {
  try { exportReconciliationExcel(detailData.value); }
  catch (e: any) { errToast(e?.message ?? '导出失败'); }
}

// 状态流转按钮的进行中标志（B110）：双击会发两次请求
const busyKey = ref<string | null>(null);
async function doSubmit(row: any) {
  if (busyKey.value) return;
  busyKey.value = `submit:${row.id}`;
  try {
    await reconciliationApi.submit(row.id);
    ElMessage.success('已提交，等主管审批');
    load();
  } finally { busyKey.value = null; }
}

async function refreshOpenApproval(row: any) {
  if (!detailVisible.value || detailData.value?.id !== row.id) return;
  try {
    const res = await reconciliationApi.get(row.id);
    if (detailVisible.value && detailData.value?.id === row.id) {
      detailData.value = { ...detailData.value, ...(res.data ?? res) };
    }
  } catch {
    if (detailData.value?.id === row.id) detailVisible.value = false;
  }
}

async function doConfirm(row: any) {
  if (busyKey.value) return;
  busyKey.value = `confirm:${row.id}`;
  try {
    await reconciliationApi.confirm(row.id);
    ElMessage.success('主管审批已通过');
    load();
  } catch (e: any) {
    const msg = String(e?.response?.data?.msg ?? e?.response?.data?.msg ?? '');
    // 超发闸门(P2#28):累计实发超合同量→业务填写放行原因留痕后确认
    if (msg.startsWith('OVER_SHIP:')) {
      try {
        const bizNote = String(row.business_remark ?? '').trim();
        const promptText = bizNote
          ? `${msg.slice('OVER_SHIP:'.length)}\n业务复核备注：${bizNote}`
          : msg.slice('OVER_SHIP:'.length);
        const { value } = await ElMessageBox.prompt(
          promptText, '超发确认放行',
          {
            inputValue: bizNote ? bizNote.slice(0, 200) : '',
            inputPlaceholder: '请填写超发放行原因（留痕）',
            inputPattern: /\S+/,
            inputErrorMessage: '原因必填',
            type: 'warning',
          },
        );
        await reconciliationApi.confirm(row.id, value);
        ElMessage.success('已确认（超发原因已留痕）');
        load();
      } catch { /* 取消 */ }
      return;
    }
    ElMessage.error(msg || '审批失败');
  } finally { await refreshOpenApproval(row); busyKey.value = null; }
}

// toBusiness：主管「退回业务」——回到待业务复核、批次不释放；否则整单退回（批次释放，门户可见退回原因）
async function doReject(row: any, toBusiness = false) {
  if (busyKey.value) return;
  busyKey.value = `${toBusiness ? 'back' : 'reject'}:${row.id}`;
  try {
    const { value } = await ElMessageBox.prompt('请填写退回原因（批注）', toBusiness ? '退回业务' : '整单退回', {
      confirmButtonText: '确认退回', cancelButtonText: '取消', inputType: 'textarea',
    });
    await reconciliationApi.reject(row.id, value, toBusiness);
    ElMessage.success(toBusiness ? '已退回业务，业务员改好后重新复核' : '已整单退回');
    load();
  } catch (e: any) {
    if (e !== 'cancel') errToast(e?.response?.data?.msg ?? '退回失败');
  } finally { await refreshOpenApproval(row); busyKey.value = null; }
}

// #178 业务复核弹窗：扣款明细（合同对账）可增删改；没动过就不提交扣款，免得按发货明细重算出零头差
const reviewVisible = ref(false);
const reviewLoading = ref(false);
const reviewRow = ref<any>(null);
const reviewDeductions = ref<any[]>([]);
const reviewBusinessRemark = ref('');
const reviewGoods = ref(0);
let reviewBaseline = '';
let reviewRemarkBaseline = '';
let reviewRequest = 0;
const reviewDedTotal = computed(() => reviewDeductions.value.reduce((t: number, d: any) => t + (+d.amount || 0), 0));
async function openReview(row: any) {
  if (busyKey.value || !canReviewRow(row)) return;
  const request = ++reviewRequest;
  reviewRow.value = row;
  reviewDeductions.value = [];
  reviewBusinessRemark.value = '';
  reviewGoods.value = 0;
  reviewVisible.value = true;
  reviewLoading.value = true;
  try {
    const res = await reconciliationApi.get(row.id);
    // 关闭后另开一单时，上一单的迟到响应不能替换当前复核明细。
    if (request !== reviewRequest || !reviewVisible.value) return;
    const d = res.data ?? res;
    reviewRow.value = { ...row, ...d };
    if (!canReviewRow(reviewRow.value)) {
      reviewVisible.value = false;
      if (detailVisible.value && detailData.value?.id === row.id) detailData.value = reviewRow.value;
      ElMessage.warning('该对账单已不在您的待复核清单中');
      window.dispatchEvent(new Event(APPROVAL_CHANGED));
      void load();
      return;
    }
    reviewGoods.value = (d.shipments ?? []).reduce((t: number, x: any) => t + (+x.amount || 0), 0);
    reviewDeductions.value = (d.expenseItems ?? []).map((e: any) => ({
      reason: e.expense_name, amount: +e.amount, style_no: e.style_no ?? '', attach_url: e.attach_url ?? '',
    }));
    reviewBaseline = JSON.stringify(reviewDeductions.value);
    reviewBusinessRemark.value = d.business_remark ?? '';
    reviewRemarkBaseline = reviewBusinessRemark.value.trim();
  } catch (e: any) {
    if (request !== reviewRequest || !reviewVisible.value) return;
    errToast(e?.response?.data?.msg ?? '加载对账单失败');
    reviewVisible.value = false;
  } finally { if (request === reviewRequest) reviewLoading.value = false; }
}
async function submitReview() {
  const row = reviewRow.value;
  if (!row || !reviewVisible.value || reviewLoading.value || busyKey.value || !canReviewRow(row)) return;
  const rows = reviewDeductions.value.filter((d: any) => String(d.reason ?? '').trim() || d.amount);
  if (rows.some((d: any) => !String(d.reason ?? '').trim() || !+d.amount)) {
    ElMessage.warning('扣款行要写事由，金额填非零数字（扣钱填负数）');
    return;
  }
  const changed = row.type === 'CONTRACT' && JSON.stringify(reviewDeductions.value) !== reviewBaseline;
  if (changed && reviewGoods.value + reviewDedTotal.value <= 0) {
    ElMessage.warning('扣完后对账金额不能为零或负数，请核对扣款金额');
    return;
  }
  const trimmedRemark = reviewBusinessRemark.value.trim();
  const remarkChanged = trimmedRemark !== reviewRemarkBaseline;
  const deductionsPayload = changed ? rows.map((d: any) => ({
    reason: String(d.reason).trim(), amount: +d.amount, style_no: d.style_no || undefined, attach_url: d.attach_url || undefined,
  })) : undefined;
  busyKey.value = `review:${row.id}`;
  try {
    if (remarkChanged) {
      await reconciliationApi.review(row.id, deductionsPayload, trimmedRemark);
    } else {
      await reconciliationApi.review(row.id, deductionsPayload);
    }
    ElMessage.success('已复核，等主管审批');
    reviewVisible.value = false;
    load();
    await refreshOpenApproval(row);
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '复核失败');
  } finally { busyKey.value = null; }
}

const returnVisible=ref(false),returnBusy=ref(false),returnRow=ref<any>(),returnReason=ref(''),cancelRequests=ref(false);
function openReturn(row:any) {returnRow.value=row;returnReason.value='';cancelRequests.value=false;returnVisible.value=true;}
async function submitReturn() {
  if (returnBusy.value || !returnReason.value.trim()) return;
  returnBusy.value=true;
  try {
    const {data}=await reconciliationApi.returnContract(Number(returnRow.value.id),returnReason.value.trim(),cancelRequests.value);
    ElMessage.success('已退回合同 '+data.contract_no);returnVisible.value=false;await load();
  } catch(e:any) {errToast(e?.response?.data?.msg || '退回失败');}
  finally {returnBusy.value=false;}
}
async function doRemove(id: number) {
  await reconciliationApi.remove(id);
  ElMessage.success('删除成功');
  load();
}

// Create
const createVisible = ref(false);
const createFormRef = ref<FormInstance>();
const createForm = reactive({
  type: 'CONTRACT',
  subType: 'EXPENSE',
  factory_id: undefined as number | undefined,
  contract_id: undefined as number | undefined,
  merge_into_parent: false,
  tax_rate: undefined as number | undefined,
  invoice_date: undefined as string | undefined, invoice_url: '', invoice_no: '',
  invoice_amount: undefined as number | undefined,
  description: '',
  shipments: [] as any[],
  expenses: [] as any[],
  deductions: [] as any[],
});
const expenseTotal = computed(() => createForm.expenses.reduce((s: number, e: any) => s + (+e.amount || 0), 0));
// 扣款明细（#74）：金额带符号，扣款为负；界面填什么、库里存什么、导出显示什么，三处一致
const deductionTotal = computed(() => createForm.deductions.reduce((s: number, d: any) => s + (+d.amount || 0), 0));
const shipGoodsTotal = computed(() => createForm.shipments.reduce(
  (s: number, x: any) => s + (+x.snapshot_unit_price || 0) * (+x.qty || 0), 0));
function addDeduction() { createForm.deductions.push({ reason: '', amount: undefined, style_no: '', attach_url: '' }); }
function removeDeduction(idx: number) { createForm.deductions.splice(idx, 1); }
// 详情页的扣款合计：明细表在合同类对账里就是扣款（无合同类型走上面的费用分支）
const detailDeductionTotal = computed(() => (detailData.value?.expenseItems ?? [])
  .reduce((s: number, e: any) => s + (+e.amount || 0), 0));
const createRules: FormRules = {
  type: [{ required: true, message: '请选择类型', trigger: 'change' }],
};

// 款号→合同(合同对账):搜款号列出该款所有合同,选中即带出工厂/合同ID(免手填数字ID)
const styleSearch = ref('');
const styleContracts = ref<any[]>([]);
const contractLoading = ref(false);
const pickedFactoryName = ref('');
const contractLabel = (c: any) =>
  `${c.contract_no} · ${c.factory_name || ('工厂#' + c.factory_id)} · ${typeLabel(c.type)}`
  + (c.total_amount != null ? ` · ¥${Number(c.total_amount).toFixed(2)}` : '');
async function searchContracts() {
  const s = styleSearch.value.trim();
  if (!s) { ElMessage.warning('请输入款号'); return; }
  contractLoading.value = true;
  try {
    const res: any = await contractApi.byStyle(s);
    styleContracts.value = (res.data ?? res) ?? [];
    if (!styleContracts.value.length) ElMessage.info('该款号下未找到合同');
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '查询合同失败');
  } finally { contractLoading.value = false; }
}
function onPickContract(id?: number) {
  const c = styleContracts.value.find((x) => x.id === id);
  createForm.factory_id = c ? Number(c.factory_id) : undefined;
  pickedFactoryName.value = c?.factory_name ?? '';
}
function onClearStyle() { styleContracts.value = []; }

function openCreate() { createVisible.value = true; }
function resetCreateForm() {
  Object.assign(createForm, {
    type: 'CONTRACT', subType: 'EXPENSE', factory_id: undefined, contract_id: undefined,
    tax_rate: undefined, invoice_date: undefined, invoice_url: '', invoice_no: '', invoice_amount: undefined, description: '', shipments: [], expenses: [], deductions: [], merge_into_parent: false,
  });
  styleSearch.value = '';
  styleContracts.value = [];
  pickedFactoryName.value = '';
}
function addShipment() {
  // 默认带上已选合同 + 搜索款号,便于「一单多合同」逐行填
  createForm.shipments.push({ shipment_id: undefined, contract_id: createForm.contract_id, style_no: styleSearch.value.trim(), item_name: '', snapshot_unit_price: undefined, qty: undefined });
}
function removeShipment(idx: number) { createForm.shipments.splice(idx, 1); }
function addExpense() {
  createForm.expenses.push({ expense_name: '', amount: undefined, style_no: '', attach_url: '' });
}
function removeExpense(idx: number) { createForm.expenses.splice(idx, 1); }

async function doCreate() {
  if(createOcrBusy.value){ElMessage.warning('请等待发票识别完成');return}
  await createFormRef.value?.validate();
  const isNoContract = createForm.type === 'NO_CONTRACT';
  if (isNoContract) {
    if (!createForm.factory_id) { ElMessage.warning('请选择工厂'); return; }
    if (!createForm.expenses.length) { ElMessage.warning('请至少添加一条费用明细'); return; }
  } else {
    if (!createForm.contract_id) { ElMessage.warning('请先搜款号并选择合同'); return; }
    if (!createForm.shipments.length) { ElMessage.warning('请至少添加一条出货明细'); return; }
  }
  // 扣款行：点了「添加扣款行」又没填的空行直接丢掉，别拿去撞后端校验；填了一半的拦下来说清楚
  const deductions = (createForm.deductions as any[]).filter((d) => d.reason?.trim() || d.amount != null);
  for (const d of deductions) {
    if (!d.reason?.trim()) { ElMessage.warning('每行都要写清事由（如「运费」「次品退货 20 件」），否则事后没人说得清这笔钱是怎么回事'); return; }
    if (!d.amount) { ElMessage.warning('金额不能为空或 0：加钱（运费/版费）填正数，减钱（打折/退货）填负数'); return; }
  }
  saving.value = true;
  try {
    // 只发当前类型那一组明细：先在另一类型下加过行再切换，隐藏的那组还留在表单里，
    // 一起发出去会撞后端 B018「不能同时填写」，而用户在页面上根本看不到那组行（2026-09-22 复查）
    const payload: any = { ...createForm, deductions };
    if (isNoContract) payload.shipments = []; else payload.expenses = [];
    await reconciliationApi.create(payload);
    ElMessage.success('创建成功');
    createVisible.value = false;
    load();
  } finally { saving.value = false; }
}

// 生成工时对账：勾选已对账样衣（同一版师）合并
const laborVisible = ref(false);
const laborLoading = ref(false);
const laborSaving = ref(false);
const laborSamples = ref<any[]>([]);
const laborSelection = ref<any[]>([]);
const laborKeyword = ref('');
// 弹窗内本地筛选：候选池已经是全量（见 openLabor），几百款里找一款靠滚动太慢
const laborSamplesShown = computed(() => {
  const kw = laborKeyword.value.trim().toLowerCase();
  if (!kw) return laborSamples.value;
  return laborSamples.value.filter((s: any) =>
    [s.sample_no, s.style_no, s.patternmaker_name].some((v) => String(v ?? '').toLowerCase().includes(kw)));
});
const laborTotal = computed(() =>
  laborSelection.value.reduce((s, x) => s + (+x.labor_amount || 0), 0));

/** 已对账样衣分页取完（B028）。后端 size 上限 100 且按 id 倒序、样衣进入 RECONCILED 后不再改状态，
 *  只取第一页等于「第 101 款起的老样衣永远开不了工时对账单」（生产已 289 件样衣）。
 *  上限 50 页（5000 款）只是防失控；真到那个量级会提示，而不是悄悄少一截。 */
const LABOR_MAX_PAGES = 50;
async function fetchAllReconciledSamples(): Promise<{ items: any[]; truncated: boolean }> {
  const size = 100;
  const items: any[] = [];
  let total = 0;
  for (let page = 1; page <= LABOR_MAX_PAGES; page++) {
    const res: any = await sampleApi.list({ status: 'RECONCILED', page, size });
    const batch: any[] = res?.data ?? [];
    items.push(...batch);
    total = Number(res?.total ?? items.length);
    if (batch.length < size || items.length >= total) return { items, truncated: false };
  }
  return { items, truncated: items.length < total };
}

async function openLabor() {
  laborVisible.value = true;
  laborSelection.value = [];
  laborKeyword.value = '';
  laborLoading.value = true;
  try {
    // 仅拉「已对账」样衣（版师已填件数+单价、工时金额生成）——分页拉全，别只看最近 100 条
    const { items, truncated } = await fetchAllReconciledSamples();
    laborSamples.value = items.filter((s: any) => +s.labor_amount > 0);
    if (truncated) ElMessage.warning(`已对账样衣超过 ${LABOR_MAX_PAGES * 100} 款，只加载了前 ${items.length} 款；更早的请联系管理员处理`);
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '候选样衣加载失败，请重试');
  } finally { laborLoading.value = false; }
}
function onLaborSelect(rows: any[]) { laborSelection.value = rows; }

async function doGenerateLabor() {
  if (!laborSelection.value.length) return;
  const makerIds = Array.from(new Set(laborSelection.value.map((s) => s.patternmaker_id)));
  if (makerIds.length > 1) {
    ElMessage.warning('一张工时对账单需为同一版师，请勿跨版师勾选');
    return;
  }
  laborSaving.value = true;
  try {
    await reconciliationApi.generateLabor(laborSelection.value.map((s) => s.id));
    ElMessage.success('工时对账单已生成（草稿·待提交复核）');
    laborVisible.value = false;
    query.type = 'LABOR';
    load();
  } finally { laborSaving.value = false; }
}

function reconciliationActions(row: any): RowAction[] {
  const draft = row.status === 'DRAFT';
  const confirmed = row.status === 'CONFIRMED';
  return [
    { label: '详情', run: () => viewDetail(row) },
    { label: '修改', hidden: !draft || !canEdit.value, run: () => openEditDraft(row) },
    { label: '生成付款申请', hidden: !confirmed || !canCreatePayment.value, run: () => goCreatePayment(row) },
    { label: '提交审批', hidden: !draft || !canEdit.value, loading: busyKey.value === `submit:${row.id}`, disabled: !!busyKey.value, run: () => doSubmit(row) },
    { label: '业务复核', hidden: !canReviewRow(row), disabled: !!busyKey.value, run: () => openReview(row) },
    { label: '主管审批', hidden: !canApproveRow(row), loading: busyKey.value === `confirm:${row.id}`, disabled: !!busyKey.value, run: () => doConfirm(row) },
    { label: '导出Excel', run: () => exportRow(row) },
    { label: '业务复核（需归属业务员）', hidden: row.status !== 'PENDING' || canReviewRow(row), disabled: true, hint: '由归属业务员复核，主管或管理员可以代复核' },
    { label: isSupervisor.value ? '主管审批（需另一位主管）' : '主管审批（需主管）', hidden: row.status !== 'REVIEWED' || canApproveRow(row), disabled: true, hint: isSupervisor.value ? '复核人和审批人须为不同人员' : '主管审批由主管办理' },
    { label: '提交审批（无权限）', hidden: !draft || canEdit.value, disabled: true, hint: '提交由业务、财务或管理员办理' },
    { label: '退回业务', hidden: row.status !== 'REVIEWED' || !isSupervisor.value, loading: busyKey.value === `back:${row.id}`, disabled: !!busyKey.value, run: () => doReject(row, true) },
    { label: '整单退回', danger: true, hidden: !canRejectRow(row), loading: busyKey.value === `reject:${row.id}`, disabled: !!busyKey.value, run: () => doReject(row) },
    { label: '退回合同', danger: true, hidden: !canCorrect.value || row.type !== 'CONTRACT' || !confirmed || !row.contract_id || !!row.invoice_group, run: () => openReturn(row) },
    { label: '删除（无权限）', danger: true, hidden: !draft || canCorrect.value, disabled: true, hint: '请联系财务、主管或管理员删除草稿' },
    { label: '删除', danger: true, hidden: !draft || !canCorrect.value, confirm: `确认删除对账草稿 ${row.reconcile_no}？`, run: () => doRemove(row.id) },
  ];
}
</script>

<style scoped>
.adj-hint { font-size: 12px; color: var(--el-text-color-secondary); margin: -4px 0 8px; line-height: 1.7; }
.ded-minus { color: var(--el-color-danger); font-weight: 600; }
.ded-plus { color: var(--el-color-success); font-weight: 600; }
.num-cell { font-variant-numeric: tabular-nums; white-space: nowrap; }
.contract-qty-cell { color: var(--el-text-color-secondary); }
.qty-over { color: var(--el-color-danger); font-weight: 600; }
/* 逐品名行淡一点，跟批次汇总行区分开 */
:deep(.el-table .ship-sub) > td { background: var(--el-fill-color-lighter); }

.page-container { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.search-card :deep(.el-card__body) { padding: 16px 16px 0; }
.card-header { display: flex; justify-content: space-between; align-items: center; }
.pagination { margin-top: 16px; display: flex; justify-content: flex-end; }
.item-row { margin-bottom: 8px; }
.amount { font-size: 13px; color: #909399; }
.labor-sum { margin-top: 10px; text-align: right; font-weight: 600; color: var(--el-color-primary); }
.picked-bar { display: flex; align-items: center; margin-bottom: 12px; font-size: 14px; color: var(--el-text-color-regular); }
.picked-bar .muted { color: var(--el-text-color-placeholder); }
.review-remark-box { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--el-border-color-lighter); }
.review-remark-label { font-size: 13px; font-weight: 600; color: var(--indigo); margin-bottom: 6px; }
.review-remark-hint { font-weight: 400; font-size: 12px; color: var(--el-text-color-secondary); }
.biz-remark-text { color: var(--indigo); font-weight: 500; white-space: pre-wrap; }
.status-cell { display: inline-flex; align-items: center; gap: 4px; }
.remark-dot {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 0 4px; height: 18px; border-radius: 4px;
  background: #edf3fa; border: 1px solid #c6d4e4; color: var(--indigo);
  font-size: 11px; font-weight: 600; line-height: 1; cursor: default;
}
</style>
