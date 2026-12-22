<template>
  <div class="page-container">
    <RuleHint>付款<b>支持分批</b>，多次付款自动累计已付/未付，余额=0 整单转已付清；<b>门户开票自动生成的合同付款及后台提交的申请免审批，直接进入「待付款」</b>，仅同一合同自动冲抵。其他预付款在提交时手工选择。误抵可在「详情 → 预付冲抵记录」撤销；业务/船务给待付款申请「传水单」即按未付余额记为已付清，财务亦可在「付款」里分批付款或补做预付冲抵。</RuleHint>
    <div class="page-toolbar">
      <span class="toolbar-tip">按工厂导出当前主体的付款申请、实付记录、预付款和对账单</span>
      <div class="toolbar-actions">
        <el-button v-if="canCreatePR" type="primary" :icon="Plus" @click="openCreatePR">新建付款申请</el-button>
        <el-button type="primary" plain :icon="Download" @click="openStatement">导出工厂账单</el-button>
      </div>
    </div>
    <el-tabs v-model="activeTab" type="border-card">
      <!-- ====== 预付款 Tab ====== -->
      <el-tab-pane label="预付款管理" name="prepayment">
        <el-card class="search-card" shadow="never">
          <el-form :model="prepayQuery" inline>
            <el-form-item label="工厂">
              <div style="width:200px"><factory-select v-model="prepayQuery.factory_id" placeholder="按名称筛选工厂" @update:model-value="searchPrepay" /></div>
            </el-form-item>
            <el-form-item>
              <el-button type="primary" :icon="Search" @click="searchPrepay">搜索</el-button>
              <el-button :icon="Refresh" @click="resetPrepay">重置</el-button>
            </el-form-item>
          </el-form>
        </el-card>

        <div class="table-toolbar">
          <!-- 余额接口按角色开放（管理员/主管/财务/业务）：仍要挡住版师、打样间这些角色，
               否则他们选个工厂就撞 403 -->
          <div class="balance-info" v-if="canPrepay && prepayQuery.factory_id">
            工厂可用预付款余额：<strong class="balance-num">{{ prepayBalance.toFixed(2) }}</strong>
            <el-button link type="primary" size="small" style="margin-left:8px" @click="loadBalance">刷新余额</el-button>
          </div>
          <el-button v-if="canPrepay" type="primary" :icon="Plus" @click="openCreatePrepay">创建预付款</el-button>
        </div>

        <div class="table-bar">
          <TableColumnScroll :table="prepayTableRef" />
          <TableColumnConfig :state="prepayCols" />
        </div>
        <el-table class="business-list-table" ref="prepayTableRef" :data="prepayList" v-loading="prepayLoading" border stripe @header-dragend="onPrepayHeaderDragend">
          <el-table-column v-if="prepayCols.isVisible('id')" prop="id" label="ID" width="72" align="center" />
          <el-table-column label="工厂" min-width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ row.factory_name || ('工厂#' + row.factory_id) }}</template>
          </el-table-column>
          <!-- #135：一笔预付可挂多张合同，全部列出（老数据只有一张的照旧） -->
          <el-table-column v-if="prepayCols.isVisible('contracts')" label="关联合同" width="176" show-overflow-tooltip>
            <template #default="{ row }">
              <div>{{ row.contract_nos?.length ? row.contract_nos.join('、') : (row.contract_no || (row.contract_id ? '合同#' + row.contract_id : '—')) }}</div>
              <el-button v-if="row.contract_allocations?.length" link type="primary" size="small" @click="allocationDialog?.open(row)">
                {{ row.needs_contract_allocation ? (canEdit ? '核实合同分摊' : '查看待核分摊') : '查看合同分摊' }}
              </el-button>
            </template>
          </el-table-column>
          <el-table-column prop="amount" label="预付金额" width="124" align="right">
            <template #default="{ row }"><span class="num-nowrap">{{ contractMoney(row.amount) }}</span></template>
          </el-table-column>
          <!-- #138 qiao：「预付款上传水单，怎么不显示已付清」。预付款登记的就是**已经付出去的钱**，没有待付；
               原来的「已用金额/剩余余额」说的是被付款申请冲抵了多少，被看成了「还欠多少」。
               列名改成冲抵口径，再加一列付款状态：有水单=已付款，没水单=待传水单 -->
          <el-table-column v-if="prepayCols.isVisible('pay_status')" label="付款状态" width="98" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.slip_count || row.slip_url" type="success" size="small">已付款</el-tag>
              <el-tag v-else type="warning" size="small">待传水单</el-tag>
            </template>
          </el-table-column>
          <!-- #214：水单流水号（上传水单后 OCR 预填/人工填写，列表可见） -->
          <el-table-column v-if="prepayCols.isVisible('bank_serial_no')" label="水单流水号" width="154" show-overflow-tooltip>
            <template #default="{ row }"><span class="num-nowrap">{{ row.bank_serial_no || '—' }}</span></template>
          </el-table-column>
          <el-table-column v-if="prepayCols.isVisible('used_amount')" prop="used_amount" width="114" align="right">
            <template #header>
              <el-tooltip placement="top" content="已在付款申请里「冲抵预付款」用掉的部分">
                <span>已冲抵 ⓘ</span>
              </el-tooltip>
            </template>
            <template #default="{ row }"><span class="num-nowrap">{{ (+row.used_amount).toFixed(2) }}</span></template>
          </el-table-column>
          <el-table-column v-if="prepayCols.isVisible('balance')" prop="balance" width="126" align="right">
            <template #header>
              <el-tooltip placement="top" content="还能在后续付款申请里冲抵的预付金额，不是欠款">
                <span>可冲抵余额 ⓘ</span>
              </el-tooltip>
            </template>
            <template #default="{ row }">
              <span v-if="+row.balance <= 0" class="muted">已冲抵完</span>
              <span v-else class="num-nowrap">{{ (+row.balance).toFixed(2) }}</span>
            </template>
          </el-table-column>
          <el-table-column v-if="prepayCols.isVisible('pay_date')" prop="pay_date" label="付款日期" width="116">
            <template #default="{ row }"><span class="num-nowrap">{{ row.pay_date || '—' }}</span></template>
          </el-table-column>
          <!-- #133 qiao：预付款也要看得见是谁登记的（created_by 一直在存，列表接口早已带出 created_by_name） -->
          <el-table-column v-if="prepayCols.isVisible('applicant')" label="申请人" width="96" show-overflow-tooltip>
            <template #default="{ row }">{{ row.created_by_name || '—' }}</template>
          </el-table-column>
          <!-- #134 qiao：预付款也是一笔真实付款，水单要有地方放 -->
          <el-table-column v-if="prepayCols.isVisible('slips')" label="预付款水单" width="126" align="center">
            <template #default="{ row }">
              <el-link type="primary" @click="slipsDialog?.open(row)">{{ row.slip_count ?? (row.slip_url ? 1 : 0) }} 张 · 明细</el-link>
            </template>
          </el-table-column>
          <!-- #145 daisy：供应商对账单（图片/PDF/Excel，可多份），逐份点开看 -->
          <el-table-column v-if="prepayCols.isVisible('statement')" label="对账单" width="96" align="center">
            <template #default="{ row }">
              <template v-if="filesOf(row.statement_url).length">
                <el-link v-for="(u, i) in filesOf(row.statement_url)" :key="u" type="primary" style="margin-right:6px"
                  @click="preview?.open(u, '对账单')">{{ filesOf(row.statement_url).length > 1 ? `第${i + 1}份` : '查看' }}</el-link>
              </template>
              <span v-else class="muted">—</span>
            </template>
          </el-table-column>
          <!-- #170 qiao「预付款上传发票在哪边上传」：发票号 + 附件（可多份） -->
          <el-table-column v-if="prepayCols.isVisible('invoice')" label="发票" width="150">
            <template #default="{ row }">
              <template v-if="row.invoice_no || filesOf(row.invoice_url).length">
                <div v-if="row.invoice_no" class="prepay-inv-no" :title="row.invoice_no">{{ row.invoice_no }}</div>
                <el-link v-for="(u, i) in filesOf(row.invoice_url)" :key="u" type="primary" style="margin-right:6px"
                  @click="preview?.open(u, '预付款发票')">{{ filesOf(row.invoice_url).length > 1 ? `第${i + 1}份` : '查看' }}</el-link>
              </template>
              <span v-else class="muted">—</span>
            </template>
          </el-table-column>
          <el-table-column v-if="prepayCols.isVisible('remark')" prop="remark" label="备注" min-width="140" show-overflow-tooltip />
          <el-table-column v-if="prepayCols.isVisible('created_at')" label="创建时间" width="156">
            <template #default="{ row }"><span class="num-nowrap">{{ fmtDateTime(row.created_at) }}</span></template>
          </el-table-column>
          <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="156">
            <template #default="{ row }">
              <RowActions :items="prepaymentActions(row)" :context="'预付款 ' + row.id" transfer-kind="prepayment" :source="row" @transferred="afterTransfer" />
            </template>
          </el-table-column>
        </el-table>

        <div class="pagination">
          <el-pagination
            v-model:current-page="prepayQuery.page"
            v-model:page-size="prepayQuery.size"
            :total="prepayTotal"
            :page-sizes="[10, 20, 50]"
            layout="total, sizes, prev, pager, next"
            @change="loadPrepay"
          />
        </div>
      </el-tab-pane>

      <!-- ====== 付款申请 Tab ====== -->
      <el-tab-pane label="付款申请" name="request">
        <!-- 从对账单跳来时的过滤条：必须显式可见可清，否则用户在本页再检索会被这个
             看不见的条件夹着、以为是系统查不到数据 -->
        <el-alert v-if="filteredByReconcile" type="info" :closable="false" show-icon style="margin-bottom:8px">
          <template #title>
            仅显示对账单 #{{ filteredByReconcile }} 关联的付款申请
            <el-link type="primary" style="margin-left:8px" @click="clearReconcileFilter">显示全部</el-link>
          </template>
        </el-alert>
        <el-card class="search-card" shadow="never">
          <el-form :model="prQuery" inline>
            <el-form-item label="工厂">
              <div style="width:200px"><factory-select v-model="prQuery.factory_id" placeholder="按名称筛选工厂" @update:model-value="searchPR" /></div>
            </el-form-item>
            <el-form-item label="状态">
              <el-select v-model="prQuery.approval_status" clearable placeholder="全部" style="width:110px" @change="searchPR">
                <el-option label="草稿" value="DRAFT" />
                <el-option label="待付款" value="APPROVED" />
                <el-option label="已付款" value="PAID" />
                <el-option label="已驳回" value="REJECTED" />
                <el-option label="已作废" value="VOIDED" />
              </el-select>
            </el-form-item>
            <!-- #167 YSM「申请付款中查找，申请人能筛选么」：选项是提过付款申请的人 -->
            <el-form-item label="申请人">
              <el-select v-model="prQuery.created_by" clearable filterable placeholder="全部" style="width:120px" @change="searchPR">
                <el-option v-for="a in applicants" :key="a.id" :label="a.name" :value="a.id" />
              </el-select>
            </el-form-item>
            <el-form-item label="申请日期">
              <el-date-picker
                v-model="prDateRange"
                type="daterange"
                value-format="YYYY-MM-DD"
                range-separator="至"
                start-placeholder="开始日期"
                end-placeholder="结束日期"
                style="width:240px"
                @change="searchPR"
              />
            </el-form-item>
          <el-form-item label="到期日">
            <el-date-picker v-model="prQuery.due_start" type="date" value-format="YYYY-MM-DD" placeholder="起" style="width:130px" @change="searchPR" />
            <span style="margin:0 4px">—</span>
            <el-date-picker v-model="prQuery.due_end" type="date" value-format="YYYY-MM-DD" placeholder="止" style="width:130px" @change="searchPR" />
          </el-form-item>
          <el-form-item label="付款日">
            <el-date-picker v-model="prQuery.paid_start" type="date" value-format="YYYY-MM-DD" placeholder="起" style="width:130px" @change="searchPR" />
            <span style="margin:0 4px">—</span>
            <el-date-picker v-model="prQuery.paid_end" type="date" value-format="YYYY-MM-DD" placeholder="止" style="width:130px" @change="searchPR" />
          </el-form-item>
            <el-form-item>
              <el-button type="primary" :icon="Search" @click="searchPR">搜索</el-button>
              <el-button :icon="Refresh" @click="resetPR">重置</el-button>
            </el-form-item>
          </el-form>
        </el-card>


        <div class="table-bar">
          <div class="table-bar-left pr-legend">
            <span class="lg lg-paid"></span>已付清
            <span class="lg lg-partial"></span>部分付款
            <span class="lg-tip">（按已付/应付判定，与审批状态无关）</span>
          </div>
          <TableColumnScroll :table="prTableRef" />
          <TableColumnConfig :state="prCols" />
        </div>
        <el-table class="business-list-table" ref="prTableRef" :data="prList" v-loading="prLoading" border stripe :row-class-name="prRowClass" @header-dragend="onPrHeaderDragend">
          <el-table-column prop="pr_no" label="申请编号" width="176">
            <template #default="{ row }"><span class="num-nowrap">{{ row.pr_no }}</span></template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('payer')" label="我方抬头" min-width="180" show-overflow-tooltip>
            <template #default="{row}">{{ payerName(row) }}</template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('type')" prop="type" label="类型" width="110">
            <template #default="{ row }">
              <el-tag size="small" :type="row.type === 'CONTRACT' ? 'primary' : 'warning'">
                {{ row.type === 'CONTRACT' ? '合同付款' : '非合同付款' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('contract_no')" label="关联合同" width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ row.contract_no || '—' }}</template>
          </el-table-column>
          <el-table-column label="工厂" min-width="148" show-overflow-tooltip>
            <template #default="{ row }">{{ row.factory_name || ('工厂#' + row.factory_id) }}</template>
          </el-table-column>
          <!-- 申请人（#119 qiao：财务审批时不知道该找谁核对）。created_by 一直有存，
               只是从没带出来过；查不到账号时显示「—」，不伪造名字 -->
          <el-table-column v-if="prCols.isVisible('applicant')" label="申请人" width="96" show-overflow-tooltip>
            <template #default="{ row }">{{ row.created_by_name || '—' }}</template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('related_business')" label="关联业务" min-width="110" show-overflow-tooltip>
            <template #default="{ row }">{{ row.related_business_names?.join('、') || '—' }}</template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('amount')" prop="amount" label="申请金额" width="116" align="right">
            <template #default="{ row }"><span class="num-nowrap">{{ (+row.amount).toFixed(2) }}</span></template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('prepay_offset')" prop="prepay_offset" label="冲抵预付" width="108" align="right">
            <template #default="{ row }"><span class="num-nowrap">{{ (+row.prepay_offset).toFixed(2) }}</span></template>
          </el-table-column>
          <el-table-column prop="actual_pay" label="应付总额" width="116" align="right">
            <template #default="{ row }">
              <strong class="num-nowrap">{{ row.approval_status === 'VOIDED' ? '0.00' : row.actual_pay != null ? (+row.actual_pay).toFixed(2) : '--' }}</strong>
            </template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('account_period')" label="账期" width="76" align="center">
            <template #default="{ row }">{{ row.account_period_days != null ? row.account_period_days + '天' : '—' }}</template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('due_date')" label="到期日" width="136">
            <template #default="{ row }">
              <span class="num-nowrap" :class="{ 'text-danger': isOverdue(row) }">{{ row.due_date ? String(row.due_date).slice(0, 10) : '—' }}</span>
              <el-tag v-if="isOverdue(row)" type="danger" size="small" style="margin-left:4px">逾期</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="已付/余额" width="152" align="right">
            <template #default="{ row }">
              <span class="num-nowrap">{{ (+(row.paid_total ?? 0)).toFixed(2) }} / <b :class="{ 'text-danger': prBalance(row) > 0 && row.approval_status === 'APPROVED' }">{{ prBalance(row).toFixed(2) }}</b></span>
            </template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('supplier_invoice')" label="供应商发票" min-width="150">
            <template #default="{ row }">
              <el-link type="primary" @click="openPRDetail(row)">
                {{ row.supplier_invoice_status || '尚未登记' }} · {{ row.supplier_file_count || 0 }} 份
              </el-link>
            </template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('internal_invoice')" label="内部补充发票" width="116" align="center">
            <template #default="{ row }">
              <!-- 发票附件可传 3 份，逐份给入口（B153：此前只开第一份，第二、三份从列表里看不到） -->
              <el-tooltip v-if="filesOf(row.invoice_url).length" :content="row.invoice_no || '发票附件'" placement="top">
                <span>
                  <el-link v-for="(u, i) in filesOf(row.invoice_url)" :key="u" type="primary" style="margin-right:6px"
                    @click="preview?.open(u, `发票 ${row.invoice_no || ''}`.trim())">{{ filesOf(row.invoice_url).length > 1 ? `第${i + 1}份` : '查看' }}</el-link>
                </span>
              </el-tooltip>
              <span v-else-if="row.invoice_no" class="mono">{{ row.invoice_no }}</span>
              <span v-else class="muted">—</span>
            </template>
          </el-table-column>
          <!-- #130：水单挂在申请上就能看见，业务传了、财务确认时自动带入 -->
          <el-table-column v-if="prCols.isVisible('slip')" label="水单" width="70" align="center">
            <template #default="{ row }">
              <el-link v-if="row.slip_url" type="primary" @click="preview?.open(row.slip_url, '付款水单')">查看</el-link>
              <span v-else class="muted">—</span>
            </template>
          </el-table-column>
          <el-table-column v-if="prCols.isVisible('status')" prop="approval_status" label="状态" width="110">
            <template #default="{ row }">
              <el-tag :type="prTagType(row.approval_status)" size="small">{{ prStatusLabel(row.approval_status) }}</el-tag>
              <!-- #157：批准后追加了行、还没审批；结束本单后不能再追加 -->
              <el-tag v-if="hasPendingLines(row)" type="warning" size="small" class="sub-tag">{{ row.pending_line_count }} 行待审批</el-tag>
              <el-tag v-if="row.closed_at" type="info" size="small" class="sub-tag">已结束</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="141">
            <template #default="{ row }">
              <RowActions :items="paymentActions(row)" :context="row.pr_no" transfer-kind="payment_request" :source="row" @transferred="afterTransfer" />
            </template>
          </el-table-column>
        </el-table>

        <div class="pagination">
          <el-pagination
            v-model:current-page="prQuery.page"
            v-model:page-size="prQuery.size"
            :total="prTotal"
            :page-sizes="[10, 20, 50]"
            layout="total, sizes, prev, pager, next"
            @change="loadPR"
          />
        </div>
      </el-tab-pane>
    </el-tabs>

    <!-- 工厂账单导出（2026-08-11 qiao 反馈） -->
    <el-dialog v-model="stmtVisible" title="导出工厂账单" width="520px" destroy-on-close>
      <el-form label-width="90px">
        <el-form-item label="工厂" required>
          <factory-select v-model="stmtForm.factory_id" placeholder="按名称/编号搜索工厂" />
        </el-form-item>
        <el-form-item label="账单区间">
          <div style="display:grid;gap:8px;width:100%">
            <el-date-picker v-model="stmtStart" type="date" value-format="YYYY-MM-DD" placeholder="开始日期（含）" style="width:100%" />
            <el-date-picker v-model="stmtEnd" type="date" value-format="YYYY-MM-DD" placeholder="结束日期（含）" style="width:100%" />
            <div><el-button size="small" @click="statementPeriod('quarter')">近三个月</el-button><el-button size="small" @click="statementPeriod('year')">本年</el-button><el-button size="small" @click="statementPeriod('all')">全部历史</el-button></div>
          </div>
        </el-form-item>
        <!-- 口径必须当面说清：三类单据各按自己的自然日期过滤，不写出来业务会以为是同一个日期 -->
        <el-alert type="info" :closable="false" show-icon>
          <template #title>
            <div>不选区间即导出<b>全部</b>历史账单。</div>
            <div style="margin-top:4px">区间口径：付款申请按<b>申请日期</b>、预付款按<b>付款日期</b>、对账单按<b>创建日期</b>。实付记录随原付款申请列出，保留实际付款日。</div>
          </template>
        </el-alert>
      </el-form>
      <template #footer>
        <el-button @click="stmtVisible = false">取消</el-button>
        <el-button type="primary" :loading="stmtLoading" @click="doExportStatement">导出 Excel</el-button>
      </template>
    </el-dialog>

    <!-- 创建 / 编辑预付款弹窗（#220 支持编辑调整） -->
    <el-dialog v-model="createPrepayVisible" :title="editingPrepayId ? `编辑预付款 #${editingPrepayId}` : '创建预付款'" width="min(950px, 96vw)" :show-close="!saving" :close-on-press-escape="!saving" :close-on-click-modal="!saving" destroy-on-close @closed="resetPrepayForm">
      <el-form scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" ref="prepayFormRef" :disabled="saving" :model="prepayForm" :rules="prepayRules" label-width="90px">
        <el-form-item label="付款主体">{{ currentCompany?.name }}</el-form-item>
        <el-form-item label="工厂" prop="factory_id">
          <factory-select :model-value="prepayForm.factory_id" :disabled="editingPrepayLockedFactory" @update:model-value="changePrepayFactory" />
          <div v-if="editingPrepayLockedFactory" class="small-tip">已上传水单或已有冲抵记录，工厂不可更换</div>
        </el-form-item>
        <!-- #135 daisy「申请预付款需要同时能搜不同订单号」：一笔预付挂多张合同，订单号/PO/款号一次输多个 -->
        <el-form-item label="涉及合同">
          <contract-multi-picker :key="prepayPickerKey" :model-value="prepayForm.contract_ids" :initial-picked="editingPrepayInitialContracts" :factory-id="prepayForm.factory_id" @pick="onPrepayPickContracts" />
        </el-form-item>
        <el-form-item v-if="prepayForm.contract_ids.length" label="合同余额">
          <section class="contract-balances" aria-label="合同余额与本次分摊">
            <span v-if="balanceLoading">正在查询合同余额…</span>
            <div v-else-if="balanceError" role="alert">
              {{ balanceError }} <el-button link type="primary" @click="loadContractBalances">重新查询</el-button>
            </div>
            <template v-if="prepayReport">
              <!-- 需求 3（2026-12-09）：多合同默认按 100% 未付填满，业务不知道 30% 定金怎么改。
                   这里给比例快捷填入，逐行写「本次预付」，仍受每行 remaining 上限约束（不超未付）。 -->
              <div v-if="prepayRatioBarVisible" class="prepay-ratio-bar">
                <span class="prepay-ratio-label">按比例填入本次预付：</span>
                <el-button size="small" @click="applyPrepayRatio(30)">30%</el-button>
                <el-button size="small" @click="applyPrepayRatio(50)">50%</el-button>
                <el-button size="small" @click="applyPrepayContractDepositRatio">按合同定金%</el-button>
                <el-button size="small" @click="applyPrepayFullRemaining">全额未付</el-button>
                <span class="prepay-ratio-custom">
                  <el-input-number v-model="prepayCustomRatio" :min="1" :max="100" :precision="2" :controls="false" size="small" style="width:96px" aria-label="自定义预付比例" />
                  <span class="prepay-ratio-unit">%</span>
                  <el-button size="small" type="primary" plain @click="applyPrepayCustomRatio">应用</el-button>
                </span>
              </div>
              <el-table :data="prepayReport.contracts" size="small" border>
                <el-table-column prop="contract_no" label="合同号" min-width="120" />
                <el-table-column label="币种" prop="currency" width="65" />
                <el-table-column label="合同原额" min-width="90" align="right"><template #default="{ row }">{{ contractMoney(row.contract_amount) }}</template></el-table-column>
                <el-table-column label="已付预付款" min-width="95" align="right"><template #default="{ row }">{{ contractMoney(row.prepaid_amount) }}</template></el-table-column>
                <el-table-column label="另付货款" min-width="90" align="right"><template #default="{ row }">{{ contractMoney(row.cash_paid_amount) }}</template></el-table-column>
                <el-table-column label="合同未付" min-width="90" align="right"><template #default="{ row }">{{ row.remaining == null ? '待核' : contractMoney(row.remaining) }}</template></el-table-column>
                <el-table-column label="本次预付" min-width="120">
                  <template #default="{ row }">
                    <el-input-number v-if="row.remaining != null" :model-value="prepayAllocations[row.contract_id]" :min="0"
                      :disabled="(row.remaining === 0 && !prepayAllocations[row.contract_id]) || saving" :aria-label="row.contract_no + ' 本次预付'" :precision="4" :controls="false"
                      style="width:100%" @update:model-value="setPrepayAllocation(row.contract_id, $event)" />
                    <span v-else>待核</span>
                  </template>
                </el-table-column>
              </el-table>
              <div v-if="prepayReport.group_remaining != null">所选合同未付合计 <b>¥{{ contractMoney(prepayReport.group_remaining) }}</b></div>
              <div v-for="row in prepayReport.contracts.filter(r => r.reason)" :key="row.contract_id">{{ row.contract_no }} · {{ row.reason }}</div>
              <div v-if="prepayReport.issues.length">表中已付金额仅含已明确归属的款项。以下单据仍待核实。</div>
              <div v-for="issue in prepayReport.issues" :key="issue.type + issue.source_id">
                {{ issue.type === 'prepayment' ? '待核预付款' : '待核普通付款' }} {{ issue.source_no }} · ¥{{ contractMoney(issue.amount) }}
              </div>
              <div v-if="prepayReport.issues.some(i => i.type === 'prepayment')">财务可在预付款列表的「核实合同分摊」中登记历史付款归属。</div>
              <div v-if="prepayReport.unlinked_cash_count">该工厂有 {{ prepayReport.unlinked_cash_count }} 笔已付货款缺少合同来源，尚未计入以上合同。</div>
              <div v-if="prepayProblem" role="status">{{ prepayProblem }}</div>
            </template>
          </section>
        </el-form-item>
        <el-form-item label="预付金额" prop="amount" :class="{ 'ocr-filled': prepayOcrFilled.amount }">
          <strong v-if="prepayForm.contract_ids.length">{{ prepayForm.amount == null ? '—' : '¥' + contractMoney(prepayForm.amount) }}</strong>
          <el-input-number v-else v-model="prepayForm.amount" :min="editingPrepayMinAmount" :precision="2" style="width:100%" />
          <!-- 需求 3（2026-12-09）：这格由上方「本次预付」自动汇总、不可直接编辑，不说明业务会找不到改的地方 -->
          <div v-if="prepayForm.contract_ids.length" class="small-tip prepay-total-hint">
            由上方各合同「本次预付」自动汇总，请修改上表金额或使用上方比例快捷填入
          </div>
          <div v-if="editingPrepayUsedAmount > 0" class="small-tip prepay-total-hint">
            已冲抵 ¥{{ contractMoney(editingPrepayUsedAmount) }}，调整后的预付金额不能小于已冲抵金额
          </div>
        </el-form-item>
        <el-form-item label="付款日期" prop="pay_date" :class="{ 'ocr-filled': prepayOcrFilled.txDate }">
          <el-date-picker v-model="prepayForm.pay_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
        </el-form-item>
        <el-form-item label="相关款号">
          <el-input v-model="prepayForm.style_no" placeholder="预付归集用(选填,P3#40)" />
        </el-form-item>
        <el-form-item v-if="!editingPrepayHasSlips" label="银行水单">
          <FileUpload v-model="prepayForm.slip_url" :limit="1" accept="image/*,.pdf" list-type="text" sensitive
            tip="预付款的银行回单/截图（#134）；上传后自动识别流水号/日期/金额（#214），也可登记后在列表里补传"
            @file-uploaded="onPrepaySlipUploaded" />
          <p v-if="prepayOcrNote" class="ocr-note" role="status">{{ prepayOcrNote }}</p>
        </el-form-item>
        <el-form-item label="水单流水号" :class="{ 'ocr-filled': prepayOcrFilled.bankSerialNo }">
          <el-input v-model="prepayForm.bank_serial_no" maxlength="100" placeholder="上传水单后自动识别，可修改（选填）" />
        </el-form-item>
        <el-form-item label="对账单">
          <FileUpload v-model="prepayForm.statement_url" :limit="5" multiple accept="image/*,.pdf,.xlsx,.xls,.csv" list-type="text" sensitive tip="供应商对账单，图片 / PDF / Excel 都可以，最多 5 份；也可登记后在列表里补传" />
        </el-form-item>
        <!-- #170：发票（选填；多半是付完款才来票，也可登记后在列表里「传发票」） -->
        <el-form-item label="发票号">
          <el-input v-model="prepayForm.invoice_no" maxlength="100" placeholder="选填" />
        </el-form-item>
        <el-form-item label="发票附件">
          <FileUpload v-model="prepayForm.invoice_url" :limit="5" multiple accept="image/*,.pdf" list-type="text" sensitive tip="发票照片或 PDF，最多 5 份；也可登记后在列表里补传" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="prepayForm.remark" type="textarea" :rows="2" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="createPrepayVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!!prepayProblem" @click="doCreatePrepay">保存</el-button>
      </template>
    </el-dialog>

    <!-- 预付款挂/换对账单附件（#145）：只写附件，不动金额与余额 -->
    <el-dialog v-model="prepayStatementVisible" title="预付款对账单" width="480px" destroy-on-close>
      <el-descriptions :column="2" border size="small" style="margin-bottom:12px">
        <el-descriptions-item label="工厂">{{ prepayStatementTarget?.factory_name || ('工厂#' + prepayStatementTarget?.factory_id) }}</el-descriptions-item>
        <el-descriptions-item label="预付金额">{{ prepayStatementTarget ? (+prepayStatementTarget.amount).toFixed(2) : '—' }}</el-descriptions-item>
      </el-descriptions>
      <el-form label-width="90px">
        <el-form-item label="对账单">
          <FileUpload v-model="prepayStatementUrl" :limit="5" multiple accept="image/*,.pdf,.xlsx,.xls,.csv" list-type="text" sensitive tip="图片 / PDF / Excel 都可以，最多 5 份；删光后保存即清除" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="prepayStatementVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doAttachPrepayStatement">保存对账单</el-button>
      </template>
    </el-dialog>

    <!-- 预付款挂/换发票（#170）：只写发票号与附件，不动金额与余额 -->
    <el-dialog v-model="prepayInvoiceVisible" title="预付款发票" width="480px" destroy-on-close>
      <el-descriptions :column="2" border size="small" style="margin-bottom:12px">
        <el-descriptions-item label="工厂">{{ prepayInvoiceTarget?.factory_name || ('工厂#' + prepayInvoiceTarget?.factory_id) }}</el-descriptions-item>
        <el-descriptions-item label="预付金额">{{ prepayInvoiceTarget ? (+prepayInvoiceTarget.amount).toFixed(2) : '—' }}</el-descriptions-item>
      </el-descriptions>
      <el-form label-width="90px">
        <el-form-item label="发票号">
          <el-input v-model="prepayInvoiceForm.invoice_no" maxlength="100" placeholder="选填" />
        </el-form-item>
        <el-form-item label="发票附件">
          <FileUpload v-model="prepayInvoiceForm.invoice_url" :limit="5" multiple accept="image/*,.pdf" list-type="text" sensitive tip="发票照片或 PDF，最多 5 份；发票号和附件都清空后保存即清除" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="prepayInvoiceVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doAttachPrepayInvoice">保存发票</el-button>
      </template>
    </el-dialog>

    <PrepaymentAllocationDialog ref="allocationDialog" :editable="canEdit" @changed="loadPrepay" />
    <PrepaymentSlipsDialog ref="slipsDialog" :editable="canUploadSlip" @changed="loadPrepay" @transferred="afterTransfer" />

    <!-- 创建付款申请弹窗 -->
    <el-dialog v-model="createPRVisible" :title="editingPRId ? '修改付款申请（草稿）' : '新建付款申请'" :width="prForm.type === 'NO_CONTRACT' ? '880px' : '560px'" destroy-on-close @closed="resetPRForm">
      <el-form scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" ref="prFormRef" :model="prForm" :rules="prRules" label-width="100px">
        <el-form-item label="付款主体">{{ currentCompany?.name }}</el-form-item>
        <el-form-item label="类型" prop="type">
          <el-select v-model="prForm.type" style="width:100%">
            <el-option label="合同付款" value="CONTRACT" />
            <el-option label="非合同付款" value="NO_CONTRACT" />
          </el-select>
        </el-form-item>
        <el-form-item label="工厂" prop="factory_id">
          <factory-select v-model="prForm.factory_id" />
        </el-form-item>
        <el-form-item v-if="prForm.type === 'CONTRACT' && !prForm.reconcile_id && !prForm.recLines.length" label="按款号选合同">
          <contract-picker :key="prPickerKey" @pick="onPrPickContract" />
          <el-tag v-if="prDirectContract" closable @close="clearPrContract">货款所属合同　{{ prDirectContract.no }}</el-tag>
          <!-- 需求 2（2026-12-09）：超发尾款/按实发结算走对账单，不是「预付款直付合同」入口 -->
          <div class="small-tip pr-contract-hint">超发尾款或按实发结算，请点下方「＋ 挑对账单」按对账金额申请付款并冲抵预付。</div>
        </el-form-item>
        <!-- 需求 2（2026-12-09）：「该工厂存在可用预付款余额」原口径是跨合同预付池合计，业务拿它跟单张合同对不上。
             横幅拆成「工厂合计」+（选了合同时）「其中关联本合同约多少」，并给「查看明细」。 -->
        <el-alert
          v-if="prPrepayBalance > 0"
          type="warning"
          :closable="false"
          show-icon
          style="margin: 0 0 12px;"
        >
          <template #title>
            {{ prBalanceBannerText }}
            <el-button v-if="prBalanceBreakdown?.items?.length" link type="primary" size="small" style="margin-left:8px" @click="prBalanceDetailVisible = true">查看明细</el-button>
            <div>提交时自动匹配同合同预付款，其他预付款需手工选择。</div>
          </template>
        </el-alert>
        <!-- 发票（#92 King：「非合同付款可以我们自己上传发票吗？」）。
             合同付款的发票在对账单上，这里主要给非合同付款用；不硬性按类型隐藏，
             因为"对账时没票、付款时补票"确实存在，藏掉只会让业务绕路。 -->
        <el-form-item label="发票号">
          <el-input v-model="prForm.invoice_no" placeholder="选填；非合同付款可自行登记" />
        </el-form-item>
        <el-form-item label="发票附件">
          <file-upload v-model="prForm.invoice_url" :limit="3" multiple accept="image/*,.pdf" tip="发票照片或 PDF" />
        </el-form-item>
        <!-- #135 daisy：同一家供应商的多张对账单合成一张付款申请（每张一行，金额 = 各行合计） -->
        <el-form-item v-if="prForm.type === 'CONTRACT'" label="对账单">
          <div class="pr-lines">
            <el-table v-if="prForm.recLines.length" :data="prForm.recLines" size="small" border>
              <el-table-column type="index" label="#" width="40" align="center" />
              <el-table-column prop="reconcile_no" label="对账单号" min-width="130" />
              <el-table-column prop="contract_no" label="合同号" min-width="120" show-overflow-tooltip />
              <el-table-column prop="style_no" label="款号" min-width="100" show-overflow-tooltip />
              <el-table-column label="对账金额" width="100" align="right"><template #default="{ row }">{{ money(row.total_amount) }}</template></el-table-column>
              <el-table-column label="本次申请" width="130">
                <template #default="{ row }"><el-input-number v-model="row.amount" :min="0.01" :max="row.remaining ?? undefined" :precision="2" :controls="false" style="width:100%" /></template>
              </el-table-column>
              <el-table-column width="56" align="center">
                <template #default="{ $index }"><el-button link type="danger" size="small" @click="prForm.recLines.splice($index, 1)">删除</el-button></template>
              </el-table-column>
            </el-table>
            <div class="pr-lines-foot">
              <el-button size="small" :disabled="!prForm.factory_id" @click="openRecPicker">＋ 挑对账单（同一家可多张）</el-button>
              <span v-if="prForm.recLines.length">合计 <b>{{ prRecTotal.toFixed(2) }}</b></span>
              <span v-else-if="!prForm.factory_id" class="muted">先选工厂</span>
            </div>
          </div>
        </el-form-item>
        <el-form-item v-if="!prForm.recLines.length" label="对账单ID">
          <el-input-number v-model="prForm.reconcile_id" :min="1" style="width:100%" />
        </el-form-item>
        <el-form-item v-if="prForm.type !== 'NO_CONTRACT' && !prForm.recLines.length" label="申请金额" prop="amount">
          <el-input-number v-model="prForm.amount" :min="0.01" :precision="2" style="width:100%" />
        </el-form-item>
        <!-- #157 qiao：非合同付款按行填费用（老系统那张单的「费用明细」），申请金额 = 各行合计 -->
        <el-form-item v-else-if="prForm.type === 'NO_CONTRACT'" label="费用明细" required>
          <div class="pr-lines">
            <el-table :data="prForm.lines" size="small" border>
              <el-table-column type="index" label="#" width="40" align="center" />
              <el-table-column label="费用名称" min-width="150">
                <template #default="{ row }"><el-input v-model="row.expense_name" maxlength="200" placeholder="如 国际快递费" /></template>
              </el-table-column>
              <el-table-column label="月份" width="128">
                <template #default="{ row }"><el-date-picker v-model="row.period" type="month" value-format="YYYY-MM" placeholder="选填" style="width:100%" /></template>
              </el-table-column>
              <el-table-column label="款号" width="110">
                <template #default="{ row }"><el-input v-model="row.style_no" placeholder="选填" /></template>
              </el-table-column>
              <el-table-column label="金额" width="128">
                <template #default="{ row }"><el-input-number v-model="row.amount" :min="0.01" :precision="2" :controls="false" style="width:100%" /></template>
              </el-table-column>
              <el-table-column label="发票号" width="130">
                <template #default="{ row }"><el-input v-model="row.invoice_no" maxlength="100" placeholder="选填" /></template>
              </el-table-column>
              <el-table-column width="56" align="center">
                <template #default="{ $index }">
                  <el-button link type="danger" size="small" :disabled="prForm.lines.length <= 1" @click="prForm.lines.splice($index, 1)">删除</el-button>
                </template>
              </el-table-column>
            </el-table>
            <div class="pr-lines-foot">
              <el-button size="small" @click="addPrLine">＋ 加一行</el-button>
              <span>合计 <b>{{ prLinesTotal.toFixed(2) }}</b></span>
            </div>
          </div>
        </el-form-item>
        <!-- 10-15 yao 给没有预付余额的工厂填了冲抵 680，连提 5 次都被后端以「超过可用余额 0.00」拒掉：
             没余额就不给这一栏；老草稿里已填过冲抵的照常显示，方便改回 0 -->
        <el-form-item v-if="+prForm.prepay_offset > 0" label="原拟冲抵金额">
          <el-input-number v-model="prForm.prepay_offset" :min="0" :precision="2" style="width:100%" />
          <div v-if="+prForm.prepay_offset > prPrepayBalance + 0.005" class="small-tip warn-tip">
            超过该工厂可用预付余额 ¥{{ prPrepayBalance.toFixed(2) }}，请改小
          </div>
        </el-form-item>
        <template v-if="prForm.type === 'NO_CONTRACT'">
          <el-form-item label="收款银行">
            <el-input v-model="prForm.bank_name" placeholder="无合同付款须留收款信息" />
          </el-form-item>
          <el-form-item label="收款账号">
            <el-input v-model="prForm.bank_account" />
          </el-form-item>
          <el-form-item label="相关款号">
            <el-input v-model="prForm.related_style_no" placeholder="归集用(选填)" />
          </el-form-item>
        </template>
        <el-form-item label="备注">
          <el-input v-model="prForm.description" type="textarea" :rows="2" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createPRVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doCreatePR">保存</el-button>
      </template>
    </el-dialog>

    <!-- 需求 2（2026-12-09）：预付款余额明细（只读浮层，不离开新建付款申请表单） -->
    <el-dialog v-model="prBalanceDetailVisible" title="未冲抵预付款明细（只读）" width="min(900px, 96vw)" append-to-body>
      <div class="small-tip" style="margin: 0 0 8px">
        工厂全部未冲抵预付款 {{ prBalanceBreakdown?.open_count ?? 0 }} 笔，合计 ¥{{ (prBalanceBreakdown?.factory_balance ?? 0).toFixed(2) }}；
        此处仅查看，提交时按合同核对冲抵来源。
      </div>
      <el-table :data="prBalanceBreakdown?.items ?? []" size="small" border>
        <el-table-column prop="pay_date" label="付款日期" width="108" />
        <el-table-column label="关联合同" min-width="170" show-overflow-tooltip>
          <template #default="{ row }">
            {{ (row.contract_nos ?? []).join('、') || '—' }}
            <el-tag v-if="row.is_multi_contract" type="info" size="small" effect="plain" class="sub-tag">多合同合并</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="预付金额" width="112" align="right"><template #default="{ row }">{{ money(row.amount) }}</template></el-table-column>
        <el-table-column label="已冲抵" width="112" align="right"><template #default="{ row }">{{ money(row.used_amount) }}</template></el-table-column>
        <el-table-column label="可冲抵余额" width="122" align="right"><template #default="{ row }"><b>{{ money(row.balance) }}</b></template></el-table-column>
        <el-table-column label="备注" min-width="140" show-overflow-tooltip><template #default="{ row }">{{ row.remark || '—' }}</template></el-table-column>
      </el-table>
      <template #footer><el-button type="primary" @click="prBalanceDetailVisible = false">关闭</el-button></template>
    </el-dialog>

    <!-- 驳回弹窗 -->
    <el-dialog v-model="offsetVisible" :title="offsetTitle + ' · ' + offsetTarget?.pr_no" width="min(900px, 96vw)"
      append-to-body :close-on-click-modal="false" :close-on-press-escape="!busyKey" :show-close="!busyKey">
      <div class="offset-intro"><strong>{{ offsetTarget?.factory_name }}</strong>
        <span v-if="offsetTarget?.contract_no">合同 {{ offsetTarget.contract_no }}</span>
        <span>{{ offsetMode === 'pay' ? '未付' : '申请' }}金额 ¥{{ money(offsetDue) }}</span>
      </div>
      <p class="small-tip" v-if="offsetMode !== 'pay'">同合同已自动填入，可清空或修改。使用其他预付款时，请核对登记人和合同后手工填入。
        <template v-if="+offsetTarget?.prepay_offset > 0">原拟冲抵 ¥{{ money(offsetTarget.prepay_offset) }}，请核实本次金额。</template>
      </p>
      <el-table :data="offsetRows" max-height="330" size="small" border empty-text="暂无可冲抵的预付款">
        <el-table-column label="预付款" width="86"><template #default="{ row }">#{{ row.id }}</template></el-table-column>
        <el-table-column prop="pay_date" label="付款日期" width="110" />
        <el-table-column prop="applicant" label="登记人" width="92" />
        <el-table-column label="关联合同 / 备注" min-width="175">
          <template #default="{ row }">{{ row.contract_nos?.join('、') || '未关联合同' }}<el-tag v-if="row.suggested" type="success" size="small">同合同</el-tag><div v-if="row.remark" class="small-tip">{{ row.remark }}</div></template>
        </el-table-column>
        <el-table-column label="可用余额" width="120" align="right"><template #default="{ row }">{{ money(row.balance) }}</template></el-table-column>
        <el-table-column label="本次冲抵（元）" width="191">
          <template #default="{ row }">
            <div class="offset-fill">
              <el-input-number v-model="row.take" size="small" :min="0" :precision="4" :controls="false" placeholder="不冲抵" :disabled="!!busyKey" />
              <el-button link type="primary" :disabled="!!busyKey" @click="fillSource(row)">{{ row.take ? '清空' : '填入' }}</el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>
      <div class="offset-summary"><span>本次冲抵 <b>¥{{ money(offsetSum) }}</b></span><span>仍需付款 <b>¥{{ money(Math.max(0,offsetDue-offsetSum)) }}</b></span></div>
      <el-alert v-if="offsetProblem" type="error" :closable="false" :title="offsetProblem" />
      <el-alert v-else-if="offsetSum && offsetDue===offsetSum" type="warning" :closable="false" title="本次将全额冲抵，申请转为已付清，不再安排银行付款。" />
      <template #footer>
        <el-button :disabled="!!busyKey" @click="offsetVisible=false">取消</el-button>
        <el-button type="primary" :loading="!!busyKey" :disabled="!!offsetProblem || (offsetMode==='pay' && !offsetSum)" @click="confirmSources">
          {{ offsetMode === 'pay' ? '确认冲抵' : (offsetSum ? '确认冲抵并' : '不冲抵，直接') + offsetTitle }}
        </el-button>
      </template>
    </el-dialog>


    <el-dialog v-model="rejectVisible" :title="rejectTitle" width="400px">
      <el-input v-model="rejectReason" type="textarea" :rows="3" placeholder="请填写驳回原因" />
      <template #footer>
        <el-button @click="rejectVisible = false">取消</el-button>
        <el-button type="danger" :loading="saving" @click="doReject">确认驳回</el-button>
      </template>
    </el-dialog>

    <!-- 财务付款（分批 v1.1：多次付款累计已付/未付，余额=0 整单转已付清；水单支持上传/拖拽/Ctrl+V 粘贴） -->
    <el-dialog v-model="markPaidVisible" :title="payMode ? '💰 财务付款（可分批）' : '付款水单'" width="560px" @closed="resetSlip">
      <el-descriptions :column="3" border size="small" style="margin-bottom:12px">
        <el-descriptions-item label="应付总额">{{ payTarget ? payableOf(payTarget).toFixed(2) : '—' }}</el-descriptions-item>
        <el-descriptions-item label="已付总额">{{ payTarget ? (+(payTarget.paid_total ?? 0)).toFixed(2) : '—' }}</el-descriptions-item>
        <el-descriptions-item label="未付余额"><b class="text-danger">{{ payTarget ? prBalance(payTarget).toFixed(2) : '—' }}</b></el-descriptions-item>
      </el-descriptions>
      <template v-if="payRecords.length">
        <el-table :data="payRecords" size="small" border style="margin-bottom:12px">
          <el-table-column type="index" label="批次" width="56" align="center" />
          <el-table-column label="方式" width="90"><template #default="{ row }">{{ payMethodLabel(row.pay_method) }}</template></el-table-column>
          <el-table-column prop="pay_date" label="付款日期" width="104" />
          <el-table-column prop="amount" label="金额" width="100" align="right"><template #default="{ row }">{{ (+row.amount).toFixed(2) }}</template></el-table-column>
          <el-table-column label="水单" width="70" align="center"><template #default="{ row }"><el-link v-if="row.slip_url" type="primary" @click="preview?.open(row.slip_url, '付款水单')">查看</el-link><span v-else>—</span></template></el-table-column>
          <el-table-column prop="bank_serial_no" label="水单流水号" width="150" show-overflow-tooltip />
          <el-table-column prop="remark" label="备注" min-width="90" />
        </el-table>
      </template>
      <!-- #160（2026-10-07 老板拍板 A）：这家工厂还有预付余额时，财务可以直接用预付抵掉未付 -->
      <div v-if="payMode && payPrepayBalance > 0.005 && payTarget && prBalance(payTarget) > 0.005" class="prepay-offset-hint">
        该厂可用预付余额 <b>{{ payPrepayBalance.toFixed(2) }}</b>
        <el-button link type="primary" @click="openOffset">用预付冲抵</el-button>
      </div>
      <el-form v-if="payMode" label-width="112px">
        <el-form-item label="付款方式" required>
          <el-radio-group v-model="payForm.pay_method">
            <el-radio value="BANK">银行转账</el-radio>
            <el-radio value="ACCEPTANCE">承兑汇票</el-radio>
            <el-radio value="OTHER">其他</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="付款日期" required :class="{ 'ocr-filled': payOcrFilled.txDate }">
          <el-date-picker v-model="payForm.pay_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
        </el-form-item>
        <el-form-item label="本次付款金额" required :class="{ 'ocr-filled': payOcrFilled.amount }">
          <el-input-number v-model="payForm.amount" :min="0.01" :precision="2" :controls="false" style="width:100%" placeholder="默认=未付余额，可改小分批付" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="payForm.remark" placeholder="选填" />
        </el-form-item>
      </el-form>
      <!-- 水单区两种人共用：财务付款时随记录一起交；业务/船务传水单（#130；10-12 #166 起已批准的单传水单即付清） -->
      <el-form v-if="payMode || slipOnlyMode" label-width="112px">
        <el-alert v-if="slipOnlyMode" :type="payTarget?.approval_status === 'PAID' ? 'info' : 'warning'" show-icon :closable="false" style="margin-bottom:10px"
          :title="payTarget?.approval_status === 'PAID' ? '这笔已付清，这里只是补传/更换水单，不会改动金额与状态' : slipPayOffText" />
        <el-form-item label="付款水单">
          <div class="slip-uploader" @paste="onSlipPaste" tabindex="0">
            <el-upload
              :show-file-list="false"
              :before-upload="onSlipBeforeUpload"
              accept="image/*,application/pdf"
              drag
            >
              <!-- 水单落 private/，裸地址直接放进 <img> 必 403 裂图（B027）：显示用签名链接；PDF 水单没法用 img 显示，给个可点开的占位 -->
              <div v-if="slipUrl" class="slip-preview" @click.stop>
                <img v-if="slipPreviewKind === 'image' && slipPreviewUrl" :src="slipPreviewUrl" alt="付款水单" />
                <div v-else-if="slipPreviewKind === 'pdf'" class="slip-pdf">
                  📄 PDF 水单已上传
                  <el-link type="primary" style="margin-left:6px" @click.stop="preview?.open(slipUrl, '付款水单')">查看</el-link>
                </div>
                <div v-else class="slip-pdf">已上传：{{ fileNameOf(slipUrl) || slipUrl }}</div>
              </div>
              <div v-else class="slip-empty">
                <el-icon :size="34"><UploadFilled /></el-icon>
                <div class="slip-tip">点击上传 / 拖拽文件，或聚焦此处按 <b>Ctrl+V</b> 粘贴截图</div>
              </div>
            </el-upload>
            <div v-if="slipUploading" class="slip-loading">上传中…</div>
            <el-button v-if="slipUrl && !slipUploading" link type="danger" size="small" @click="slipUrl = ''">移除水单</el-button>
          </div>
        </el-form-item>
        <el-form-item label="水单URL">
          <el-input v-model="slipUrl" placeholder="上传后自动填入，也可手动粘贴地址" />
        </el-form-item>
        <!-- #214：水单 OCR 预填流水号（金额/日期在「财务付款」模式下同时预填，均加浅绿高亮提示核对） -->
        <el-form-item label="水单流水号" :class="{ 'ocr-filled': payOcrFilled.bankSerialNo }">
          <el-input v-model="slipBankSerialNo" maxlength="100" placeholder="上传水单后自动识别，可修改（选填）" />
        </el-form-item>
        <p v-if="slipOcrNote" class="ocr-note" role="status">{{ slipOcrNote }}</p>
      </el-form>
      <template #footer>
        <el-button @click="markPaidVisible = false">关闭</el-button>
        <el-button v-if="payMode" type="primary" :loading="saving" :disabled="slipUploading" @click="doAddRecord">💰 确认付款</el-button>
        <el-button v-else-if="slipOnlyMode" type="primary" :loading="saving" :disabled="slipUploading || !slipUrl" @click="doAttachSlip">{{ payTarget?.approval_status === 'PAID' ? '保存水单' : '上传并付清' }}</el-button>
      </template>
    </el-dialog>
  </div>

    <!-- #151 付款申请只读详情 -->
    <el-dialog v-model="prDetailVisible" :title="`付款申请详情 ${prDetail?.pr_no ?? ''}`" width="min(1310px,96vw)">
      <template #header="{ titleId, titleClass }">
        <DialogHeading :title-id="titleId" :title-class="titleClass" :title="'付款申请详情 ' + (prDetail?.pr_no ?? '')">
          <RowActions v-if="prDetail" toolbar :items="paymentDetailActions(prDetail)" :context="prDetail.pr_no"
            transfer-kind="payment_request" :source="prDetail" @transferred="afterTransfer" />
        </DialogHeading>
      </template>
      <div v-loading="prDetailLoading">
        <el-descriptions v-if="prDetail" :column="2" border size="small">
          <el-descriptions-item label="申请编号">{{ prDetail.pr_no }}</el-descriptions-item>
          <el-descriptions-item label="状态"><el-tag size="small" :type="prTagType(prDetail.approval_status)">{{ prStatusLabel(prDetail.approval_status) }}</el-tag></el-descriptions-item>
          <el-descriptions-item label="类型">{{ prDetail.type === 'CONTRACT' ? '合同付款' : '非合同付款' }}</el-descriptions-item>
          <el-descriptions-item label="我方抬头（付款主体）" :span="2">{{ payerName(prDetail) }}</el-descriptions-item>
          <el-descriptions-item label="工厂">{{ prDetail.factory_name || (prDetail.factory_id ? '工厂#' + prDetail.factory_id : '—') }}</el-descriptions-item>
          <el-descriptions-item label="对账单号">{{ prDetail.reconcile_no || '—' }}</el-descriptions-item>
          <el-descriptions-item label="合同号">{{ prDetail.contract_no || '—' }}</el-descriptions-item>
          <el-descriptions-item label="相关款号">{{ prDetail.related_style_no || '—' }}</el-descriptions-item>
          <el-descriptions-item label="账期 / 到期日">{{ prDetail.account_period_days != null ? prDetail.account_period_days + ' 天' : '—' }} / {{ prDetail.due_date ? String(prDetail.due_date).slice(0, 10) : '—' }}</el-descriptions-item>
          <el-descriptions-item label="申请金额">{{ money(prDetail.amount) }}</el-descriptions-item>
          <el-descriptions-item label="冲抵预付">{{ money(prDetail.prepay_offset) }}</el-descriptions-item>
          <el-descriptions-item label="应付总额"><b>{{ payableOf(prDetail).toFixed(2) }}</b></el-descriptions-item>
          <el-descriptions-item label="已付 / 余额">{{ money(prDetail.paid_total) }} / <b>{{ prBalance(prDetail).toFixed(2) }}</b></el-descriptions-item>
          <el-descriptions-item label="收款银行">{{ prDetail.bank_name || '—' }}</el-descriptions-item>
          <el-descriptions-item label="收款账号">{{ prDetail.bank_account || '—' }}</el-descriptions-item>
          <el-descriptions-item label="水单">
            <el-link v-if="prDetail.slip_url" type="primary" @click="preview?.open(prDetail.slip_url, '付款水单')">查看</el-link><span v-else>—</span>
          </el-descriptions-item>
          <el-descriptions-item label="水单流水号">{{ prDetail.bank_serial_no || '—' }}</el-descriptions-item>
          <el-descriptions-item label="关联业务">{{ prDetail.related_business_names?.join('、') || '—' }}</el-descriptions-item>
          <el-descriptions-item label="申请人">{{ prDetail.created_by_name || '—' }} · {{ fmtDateTime(prDetail.created_at) || '—' }}</el-descriptions-item>
          <el-descriptions-item label="提交">{{ prDetail.submitted_by_name || '—' }}<template v-if="prDetail.submitted_at"> · {{ fmtDateTime(prDetail.submitted_at) }}</template></el-descriptions-item>
          <el-descriptions-item label="审批">{{ prDetail.approved_by_name || '—' }}<template v-if="prDetail.approved_at"> · {{ fmtDateTime(prDetail.approved_at) }}</template></el-descriptions-item>
          <el-descriptions-item label="付款">{{ prDetail.paid_by_name || '—' }}<template v-if="prDetail.slip_uploaded_at"> · {{ fmtDateTime(prDetail.slip_uploaded_at) }}</template></el-descriptions-item>
          <el-descriptions-item v-if="prDetail.voided_at" label="作废记录" :span="2">
            {{ prDetail.voided_by_name || '姓名待维护' }} · {{ fmtDateTime(prDetail.voided_at) }} · {{ prDetail.void_reason }}
          </el-descriptions-item>
          <el-descriptions-item v-if="prDetail.reject_reason" label="驳回原因" :span="2">{{ prDetail.reject_reason }}</el-descriptions-item>
          <el-descriptions-item label="说明" :span="2">{{ prDetail.description || '—' }}</el-descriptions-item>
          <el-descriptions-item v-if="prDetail.closed_at" label="已结束" :span="2">{{ prDetail.closed_by_name || '—' }} · {{ fmtDateTime(prDetail.closed_at) }}（不能再追加）</el-descriptions-item>
        </el-descriptions>
        <template v-if="prDetail">
        <template v-if="prDetail.offsets?.length || prDetail.offset_corrections?.length || (+prDetail.prepay_offset > 0 && ['APPROVED','PAID'].includes(prDetail.approval_status))">
          <div class="detail-sub">预付冲抵记录</div>
          <div class="small-tip" v-for="log in prDetail.offset_corrections" :key="log.created_at">{{ fmtDateTime(log.created_at) }} · {{ log.old_value }} → {{ log.new_value }}</div>
          <el-table v-if="prDetail.offsets?.length" :data="prDetail.offsets" border size="small">
            <el-table-column label="预付款" min-width="165"><template #default="{ row }">#{{ row.prepayment_id }} · {{ row.mode==='CONTRACT' ? '同合同' : row.mode==='LEGACY' ? '历史核对' : '手工选择' }}<div>{{ row.contract_no }}</div></template></el-table-column>
            <el-table-column label="冲抵金额" width="120" align="right"><template #default="{ row }">¥{{ money(row.amount) }}</template></el-table-column>
            <el-table-column label="冲抵人 / 时间" width="180"><template #default="{ row }">{{ row.mode==='LEGACY' ? '原冲抵人未记录' : row.operator }}<div v-if="row.mode!=='LEGACY'">{{ fmtDateTime(row.created_at) }}</div></template></el-table-column>
            <el-table-column label="状态及操作" min-width="200"><template #default="{ row }">
              <template v-if="row.reversed_at">已撤销 · {{ row.reviewer }} · {{ fmtDateTime(row.reversed_at) }}<div>{{ row.reason }}</div></template>
              <template v-else>已冲抵　<el-button v-if="canManageDraft(prDetail) && !prDetail.closed_at && !+prDetail.pending_line_count" link type="danger" :disabled="!!busyKey" @click="reverseOffset(row)">撤销冲抵</el-button></template>
            </template></el-table-column>
          </el-table>
          <div v-if="unknownOffset > 0" class="small-tip warn-tip">历史冲抵 ¥{{ money(unknownOffset) }} 缺少逐笔来源，请财务核对原始凭证。</div>
        </template>

        <CompanyAssignmentHistory kind="payment_request" :doc-id="prDetail.id" />
          <div class="detail-sub">供应商发票 · {{ prDetail.supplier_file_count || 0 }} 份原件</div>
          <SupplierPaymentInvoices :payment="prDetail" />
          <details class="internal-invoice" :open="!!filesOf(prDetail.invoice_url).length">
            <summary>内部补充发票</summary>
            <span>{{ prDetail.invoice_no || '' }}</span>
            <el-link v-for="(u, k) in filesOf(prDetail.invoice_url)" :key="u" type="primary"
              style="margin-left: 8px" @click="preview?.open(u, '内部补充发票')">查看原件 {{ k + 1 }}</el-link>
            <span v-if="!prDetail.invoice_no && !filesOf(prDetail.invoice_url).length">申请表头尚未登记内部补充发票。</span>
          </details>
          <section v-for="group in prDetail.source_groups" :key="group.id" class="source-lines">
            <div class="detail-sub">货款来源 · {{ group.reconcile_no }}</div>
            <p>{{ sourceVoucher(group) }}</p>
            <el-table :data="sourceRows(group)" border size="small">
              <el-table-column v-for="(title,index) in sourceHeaders" :key="title" :label="title" :min-width="index===3?140:88">
                <template #default="{row}">{{ row[index] }}</template>
              </el-table-column>
            </el-table>
          </section>
        </template>
        <!-- #157 明细行：非合同付款都显示（可逐行传发票、看追加与审批）；合同付款只有一行时不重复显示 -->
        <div v-if="prDetail && (showDetailLines || canAppendLine(prDetail))" class="dialog-section-bar">
          <h3>明细（{{ prDetail.lines?.length || 0 }} 行）</h3>
          <el-button v-if="canAppendLine(prDetail)" type="primary" size="small" @click="openAppendLine(prDetail)">追加一行</el-button>
        </div>
        <template v-if="showDetailLines">
          <el-table :data="prDetail.lines" size="small" border>
            <el-table-column prop="line_no" label="#" width="44" align="center" />
            <el-table-column label="费用 / 对账单" min-width="150">
              <template #default="{ row }">
                {{ lineTitle(row) }}
                <el-tag v-if="+row.added_after_approval" type="warning" size="small" class="sub-tag">追加</el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="period" label="月份" width="80" />
            <el-table-column prop="style_no" label="款号" width="104" show-overflow-tooltip />
            <el-table-column label="金额" width="104" align="right"><template #default="{ row }">{{ money(row.amount) }}</template></el-table-column>
            <el-table-column label="发票" min-width="130">
              <template #default="{ row }">
                <span class="mono">{{ row.invoice_no || '' }}</span>
                <el-link v-for="(u, i) in filesOf(row.invoice_url)" :key="u" type="primary" style="margin-left:6px"
                  @click="preview?.open(u, `发票 ${row.invoice_no || ''}`.trim())">{{ filesOf(row.invoice_url).length > 1 ? `第${i + 1}份` : '查看' }}</el-link>
                <span v-if="!row.invoice_no && !filesOf(row.invoice_url).length" class="muted">—</span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="92">
              <template #default="{ row }">
                <el-tooltip :disabled="!row.reject_reason" :content="row.reject_reason || ''" placement="top">
                  <el-tag size="small" :type="lineTagType(row.line_status)">{{ lineStatusLabel(row.line_status) }}</el-tag>
                </el-tooltip>
              </template>
            </el-table-column>
            <el-table-column label="操作" class-name="doc-action-cell" width="136">
              <template #default="{ row }">
                <RowActions :items="lineActions(row)" :context="'第 ' + row.line_no + ' 行'" :record-id="row.id" />
              </template>
            </el-table-column>
          </el-table>
        </template>
        <p v-if="prDetail?.source_groups?.length && !prDetail?.records?.length" class="muted">付款日期、实付金额待核实，尚无逐笔付款记录。</p>
        <template v-if="prDetail?.records?.length">
          <div class="detail-sub">付款记录</div>
          <el-table :data="prDetail.records" size="small" border>
            <el-table-column type="index" label="批次" width="56" align="center" />
            <el-table-column label="方式" width="90"><template #default="{ row }">{{ payMethodLabel(row.pay_method) }}</template></el-table-column>
            <el-table-column prop="pay_date" label="付款日期" width="104" />
            <el-table-column label="金额" width="110" align="right"><template #default="{ row }">{{ money(row.amount) }}</template></el-table-column>
            <el-table-column label="水单" width="70" align="center"><template #default="{ row }"><el-link v-if="row.slip_url" type="primary" @click="preview?.open(row.slip_url, '付款水单')">查看</el-link><span v-else>—</span></template></el-table-column>
            <el-table-column prop="bank_serial_no" label="水单流水号" width="150" show-overflow-tooltip />
            <el-table-column prop="remark" label="备注" min-width="90" />
          </el-table>
        </template>
      </div>
      <template #footer>
        <span v-if="prDetail && authStore.hasRole(UserRole.ADMIN) && ['APPROVED', 'PAID'].includes(prDetail.approval_status) && hasFunds(prDetail)" class="muted">已有付款凭证或预付冲抵，请由财务核对。</span>
        <el-button @click="prDetailVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <!-- #135 挑对账单：这家工厂已确认、还没申请满的 -->
    <el-dialog v-model="recPickerVisible" title="挑对账单" width="min(820px, 96vw)" append-to-body>
      <div class="rec-search">
        <el-input v-model="recSearch" :prefix-icon="Search" clearable placeholder="搜索对账单号、合同号或款号" aria-label="搜索对账单号、合同号或款号" />
        <el-checkbox v-model="recSelectedOnly">仅看本次勾选（{{ newRecSelection.length }}）</el-checkbox>
      </div>
      <div v-if="recLoadFailed" class="rec-retry" role="alert">对账单加载失败
        <el-button link type="primary" @click="loadRecPicker">重新加载</el-button>
      </div>
      <el-table v-else v-loading="recPickerLoading" :data="visibleRecRows" size="small" border max-height="360" :empty-text="recPickerLoading ? '正在加载对账单…' : recSearch.trim() || recSelectedOnly ? '没有符合当前筛选条件的对账单' : '这家工厂没有可申请付款的对账单（须已确认、还没申请满）'">
        <el-table-column width="44" align="center">
          <template #default="{ row }"><el-checkbox v-model="row._picked" :disabled="row._already" :aria-label="row.reconcile_no" :title="row._already ? '已加入本申请' : row.reconcile_no" /></template>
        </el-table-column>
        <el-table-column prop="reconcile_no" label="对账单号" min-width="130" />
        <el-table-column prop="contract_no" label="合同号" min-width="120" show-overflow-tooltip />
        <el-table-column prop="style_no" label="款号" min-width="100" show-overflow-tooltip />
        <el-table-column label="对账金额" width="100" align="right"><template #default="{ row }">{{ money(row.total_amount) }}</template></el-table-column>
        <el-table-column label="已申请" width="96" align="right"><template #default="{ row }">{{ money(row.requested) }}</template></el-table-column>
        <el-table-column label="可申请" width="96" align="right"><template #default="{ row }"><b>{{ money(row.remaining) }}</b></template></el-table-column>
      </el-table>
      <template #footer>
        <el-button @click="recPickerVisible = false">取消</el-button>
        <el-button type="primary" :disabled="recPickerLoading || recLoadFailed || !newRecSelection.length" @click="confirmRecPicker">加入（{{ newRecSelection.length }} 张）</el-button>
      </template>
    </el-dialog>

    <!-- #157 批准后追加一行 -->
    <el-dialog v-model="appendVisible" :title="`追加一行 ${appendTarget?.pr_no ?? ''}`" width="520px" append-to-body>
      <el-form label-width="84px">
        <el-form-item label="费用名称" required><el-input v-model="appendForm.expense_name" maxlength="200" placeholder="如 国际快递费" /></el-form-item>
        <el-form-item label="所属月份"><el-date-picker v-model="appendForm.period" type="month" value-format="YYYY-MM" placeholder="选填" style="width:100%" /></el-form-item>
        <el-form-item label="相关款号"><el-input v-model="appendForm.style_no" placeholder="选填" /></el-form-item>
        <el-form-item label="金额" required><el-input-number v-model="appendForm.amount" :min="0.01" :precision="2" style="width:100%" /></el-form-item>
        <el-form-item label="发票号"><el-input v-model="appendForm.invoice_no" maxlength="100" placeholder="选填" /></el-form-item>
        <el-form-item label="发票附件"><file-upload v-model="appendForm.invoice_url" :limit="3" multiple accept="image/*,.pdf" list-type="text" /></el-form-item>
        <el-form-item label="备注"><el-input v-model="appendForm.remark" maxlength="255" /></el-form-item>
      </el-form>
      <el-alert type="info" show-icon :closable="false" title="追加的费用行提交后立即生效并计入应付总额" />
      <template #footer>
        <el-button @click="appendVisible = false">取消</el-button>
        <el-button type="primary" :loading="appendSaving" @click="doAppendLine">追加</el-button>
      </template>
    </el-dialog>

    <!-- #157 给某一行传/换发票 -->
    <el-dialog v-model="lineInvoiceVisible" :title="`传发票 · 第 ${lineInvoiceTarget?.line_no ?? ''} 行`" width="520px" append-to-body>
      <el-form label-width="84px">
        <el-form-item label="发票号"><el-input v-model="lineInvoiceForm.invoice_no" maxlength="100" placeholder="选填" /></el-form-item>
        <el-form-item label="发票附件">
          <file-upload v-model="lineInvoiceForm.invoice_url" :limit="3" multiple accept="image/*,.pdf" tip="发票照片或 PDF，最多 3 份" />
        </el-form-item>
      </el-form>
      <el-alert type="info" show-icon :closable="false" title="只更新这一行的发票号和附件，不改金额与状态；同一张发票可以挂本单的多行" />
      <template #footer>
        <el-button @click="lineInvoiceVisible = false">取消</el-button>
        <el-button type="primary" :loading="lineInvoiceSaving" :disabled="!lineInvoiceForm.invoice_no.trim() && !lineInvoiceForm.invoice_url" @click="doAttachLineInvoice">保存</el-button>
      </template>
    </el-dialog>

    <!-- #155 批准后补传发票 -->
    <el-dialog v-model="prInvoiceVisible" :title="`传发票 ${prInvoiceTarget?.pr_no ?? ''}`" width="520px">
      <el-form label-width="84px">
        <el-form-item label="发票号"><el-input v-model="prInvoiceForm.invoice_no" maxlength="100" placeholder="选填" /></el-form-item>
        <el-form-item label="发票附件">
          <file-upload v-model="prInvoiceForm.invoice_url" :limit="3" multiple accept="image/*,.pdf" tip="发票照片或 PDF，最多 3 份" />
        </el-form-item>
      </el-form>
      <el-alert type="info" show-icon :closable="false" title="只更新发票号和附件，不改金额与付款状态" />
      <template #footer>
        <el-button @click="prInvoiceVisible = false">取消</el-button>
        <el-button type="primary" :loading="prInvoiceSaving" :disabled="!prInvoiceForm.invoice_no.trim() && !prInvoiceForm.invoice_url" @click="doAttachPRInvoice">保存</el-button>
      </template>
    </el-dialog>

    <!-- #230/#231 非合同付款补关联合同（保留原付款状态/已付金额/水单与发票） -->
    <el-dialog v-model="linkContractVisible" :title="`补关联合同 · ${linkContractTarget?.pr_no ?? ''}`" width="560px" destroy-on-close>
      <el-alert type="info" show-icon :closable="false" style="margin-bottom:12px"
        title="关联后保留当前单号、付款状态（待付款/已付款）、已付金额、水单与发票，单据转为「合同付款」并计入该合同付款余额追溯（关联后不可再追加无合同费用行）。" />
      <el-descriptions v-if="linkContractTarget" :column="2" border size="small" style="margin-bottom:12px">
        <el-descriptions-item label="工厂">{{ linkContractTarget.factory_name || ('工厂#' + linkContractTarget.factory_id) }}</el-descriptions-item>
        <el-descriptions-item label="当前状态">{{ prStatusLabel(linkContractTarget.approval_status) }}</el-descriptions-item>
        <el-descriptions-item label="申请金额">¥{{ money(linkContractTarget.amount) }}</el-descriptions-item>
        <el-descriptions-item label="已付金额">¥{{ money(linkContractTarget.paid_total) }}</el-descriptions-item>
      </el-descriptions>
      <el-form label-width="88px">
        <el-form-item label="筛选合同">
          <el-input v-model="linkContractKeyword" clearable placeholder="按合同号 / 款号 / 订单号 / PO 筛选（留空显示本厂近期合同）" @keyup.enter="searchLinkContracts">
            <template #append><el-button :loading="linkContractLoading" @click="searchLinkContracts">搜索</el-button></template>
          </el-input>
        </el-form-item>
        <el-form-item label="选择合同" required>
          <el-select v-model="linkContractId" filterable clearable :loading="linkContractLoading" placeholder="请选择同一工厂的合同" style="width:100%">
            <el-option
              v-for="c in linkContractOptions"
              :key="c.id"
              :value="c.id"
              :label="`${c.contract_no} · ${c.style_nos || '无款号'} · ¥${money(c.total_amount)}`"
            />
          </el-select>
          <div v-if="!linkContractLoading && !linkContractOptions.length" class="small-tip">该工厂当前公司下未找到可关联的合同</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="linkContractVisible = false">取消</el-button>
        <el-button type="primary" :loading="linkContractSaving" :disabled="!linkContractId" @click="doLinkContract">确认关联</el-button>
      </template>
    </el-dialog>

    <FilePreviewDialog ref="preview" />
</template>

<script setup lang="ts">
import DialogHeading from '@/components/DialogHeading.vue';
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import { sourceHeaders, sourceRows, sourceVoucher } from '@/utils/paymentSource';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import { errToast } from '@/api';
import { ref, reactive, computed, nextTick, onMounted, watch } from 'vue';
import { useListState, useColumnWidths } from '@/utils/listState';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { fmtDateTime, todayStr } from '@/utils/format';
import { Search, Refresh, Plus, UploadFilled, Download } from '@element-plus/icons-vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import { contractMoney, moneyUnits } from './contractMoney';
import PrepaymentAllocationDialog from './PrepaymentAllocationDialog.vue';
import type { ContractBalanceReport, PrepayBalanceBreakdown, SlipOcrResult } from '@/api/payment';
import PrepaymentSlipsDialog from './PrepaymentSlipsDialog.vue';
import SupplierPaymentInvoices from './SupplierPaymentInvoices.vue';
import FileUpload from '@/components/FileUpload.vue';
import type { FormInstance, FormRules } from 'element-plus';
import { prepaymentApi, paymentRequestApi, paymentSlipApi } from '@/api/payment';
import { contractApi } from '@/api/contract';
import FactorySelect from '@/components/FactorySelect.vue';
import ContractPicker from '@/components/ContractPicker.vue';
import ContractMultiPicker from '@/components/ContractMultiPicker.vue';
import { uploadApi, uploadErrMsg } from '@/api/upload';
import { signedUrl } from '@/utils/secureFile';
import { fileNameOf, kindOf } from '@/utils/filePreview';
import { txt } from '@/utils/clearable';
import { companyOptions, currentCompany } from '@/utils/companyScope';
import { printPaymentRequest, exportPaymentRequestExcel, exportPrepaymentExcel, payableOf } from '@/utils/paymentExcel';
import { exportFactoryStatementExcel } from '@/utils/factoryStatementExcel';
import { useAuthStore } from '@/stores/auth';
import { UserRole, PAYMENT_SLIP_ROLES } from '@i9/types';

const authStore = useAuthStore();
const prepayCols = useTableColumns(
  'payments.prepayments',
  [
    { key: 'id', label: 'ID' },
    { key: 'contracts', label: '关联合同' },
    { key: 'pay_status', label: '付款状态' },
    { key: 'bank_serial_no', label: '水单流水号' },
    { key: 'used_amount', label: '已冲抵' },
    { key: 'balance', label: '可冲抵余额' },
    { key: 'pay_date', label: '付款日期' },
    { key: 'applicant', label: '申请人' },
    { key: 'slips', label: '预付款水单' },
    { key: 'statement', label: '对账单' },
    { key: 'invoice', label: '发票' },
    { key: 'remark', label: '备注' },
    { key: 'created_at', label: '创建时间' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => prepayTableRef.value?.doLayout?.()); },
);
const prCols = useTableColumns(
  'payments.requests',
  [
    { key: 'payer', label: '我方抬头' },
    { key: 'type', label: '类型' },
    { key: 'contract_no', label: '关联合同', defaultHidden: true },
    { key: 'applicant', label: '申请人' },
    { key: 'related_business', label: '关联业务' },
    { key: 'amount', label: '申请金额' },
    { key: 'prepay_offset', label: '冲抵预付' },
    { key: 'account_period', label: '账期' },
    { key: 'due_date', label: '到期日' },
    { key: 'supplier_invoice', label: '供应商发票' },
    { key: 'internal_invoice', label: '内部补充发票' },
    { key: 'slip', label: '水单' },
    { key: 'status', label: '状态' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => prTableRef.value?.doLayout?.()); },
);
const preview = ref<any>(null);
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.FINANCE));
// 「新建付款申请」单独放行 BUSINESS：后端 POST /payments/requests 是
// @Roles(ADMIN, FINANCE, BUSINESS)，注释写明「业务可发起无合同付款」，
// 前端却按 canEdit 关了入口 → 业务能进页面、能看列表，就是建不了单。
// 【别把 BUSINESS 塞进 canEdit 本体】审批/登记实付/标记已付这几步后端仍是
// ADMIN/FINANCE，塞进去等于一次放出几条必 403 的路径。要放开就单开一个计算属性。
const canCreatePR = computed(() => canEdit.value || authStore.hasRole(UserRole.BUSINESS));
// #130（qiao，老板 9-09 拍板 A1）：业务/船务可以给已批准/已付款的申请挂水单，但不记账——
// 金额、状态、实际付款时间仍由财务「确认付款」那一步定。范围与后端 @Roles 共用 PAYMENT_SLIP_ROLES。
const canUploadSlip = computed(() => PAYMENT_SLIP_ROLES.some((r) => authStore.hasRole(r)));
const payMode = computed(() => canEdit.value && payTarget.value?.approval_status === 'APPROVED');
const slipOnlyMode = computed(() => !payMode.value && canUploadSlip.value
  && ['APPROVED', 'PAID'].includes(payTarget.value?.approval_status));
// 预付款的登记与余额查询（2026-08-22 放开到业务，后端同步改成 ADMIN/FINANCE/BUSINESS）：
// 登记一笔预付是发起动作，钱要真花出去仍得走付款申请、由管理员/财务审批时才冲抵
const canPrepay = canCreatePR;

const route = useRoute();
const router = useRouter();
const activeTab = ref(authStore.role === UserRole.FINANCE ? 'request' : 'prepayment');

function prStatusLabel(s: string) {
  return { DRAFT: '草稿', PENDING: '待审批', APPROVED: '待付款', REJECTED: '已驳回', PAID: '已付款', VOIDED: '已作废' }[s] ?? s;
}
function prTagType(s: string): any {
  return { DRAFT: 'info', PENDING: 'warning', APPROVED: 'primary', REJECTED: 'danger', PAID: 'success' }[s] ?? 'info';
}

// ===== #157 明细行（qiao：一张付款申请里每月加一行费用）=====
function lineStatusLabel(s: string) {
  return { DRAFT: '草稿', PENDING: '待审批', APPROVED: '已生效', REJECTED: '已驳回' }[s] ?? s;
}
function lineTagType(s: string): any {
  return { DRAFT: 'info', PENDING: 'warning', APPROVED: 'success', REJECTED: 'danger' }[s] ?? 'info';
}
function lineTitle(l: any): string {
  if (l.line_type === 'RECONCILE') return `对账单 ${l.reconcile_no || `#${l.reconcile_id}`}${l.contract_no ? ` · ${l.contract_no}` : ''}`;
  return l.expense_name || (l.line_type === 'CONTRACT' ? '合同货款' : '—');
}
// 已批准/已付款的单上有批准后追加、还没审的行
const hasPendingLines = (row: any) => ['APPROVED', 'PAID'].includes(row?.approval_status) && Number(row?.pending_line_count ?? 0) > 0;
const isMine = (createdBy: unknown) => authStore.userId != null && Number(createdBy) === authStore.userId;
// 追加：非合同付款、批准后、未结束；财务/管理员都行，业务只能在自己建的单上加（与后端同口径）
const canAppendLine = (row: any) => row?.type === 'NO_CONTRACT'
  && ['APPROVED', 'PAID'].includes(row?.approval_status) && !row?.closed_at
  && (canEdit.value || (authStore.hasRole(UserRole.BUSINESS) && isMine(row?.created_by)));
// #230/#231：非合同付款（未挂对账单、未作废/未驳回）可补关联合同并保留当前付款状态
const canLinkContract = (row: any) => row?.type === 'NO_CONTRACT'
  && !row?.reconcile_id
  && ['DRAFT', 'APPROVED', 'PAID'].includes(row?.approval_status)
  && (canEdit.value || (authStore.hasRole(UserRole.BUSINESS) && isMine(row?.created_by)));
const canCloseRequest = (row: any) => canEdit.value && row?.approval_status === 'PAID' && !row?.closed_at
  && !(Number(row?.pending_line_count ?? 0) > 0);

const linkContractVisible = ref(false);
const linkContractTarget = ref<any>(null);
const linkContractKeyword = ref('');
const linkContractId = ref<number | undefined>(undefined);
const linkContractOptions = ref<any[]>([]);
const linkContractLoading = ref(false);
const linkContractSaving = ref(false);
async function searchLinkContracts() {
  const fid = Number(linkContractTarget.value?.factory_id);
  if (!fid) return;
  linkContractLoading.value = true;
  try {
    const res: any = await contractApi.search(linkContractKeyword.value.trim(), fid);
    const rows = (res?.data ?? res ?? []) as any[];
    linkContractOptions.value = rows.map((c: any) => ({ ...c, id: Number(c.id), factory_id: Number(c.factory_id) }));
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '查询工厂合同失败');
  } finally {
    linkContractLoading.value = false;
  }
}
async function openLinkContract(row: any) {
  linkContractTarget.value = row;
  linkContractKeyword.value = '';
  linkContractId.value = undefined;
  linkContractOptions.value = [];
  linkContractVisible.value = true;
  await searchLinkContracts();
}
async function doLinkContract() {
  if (!linkContractTarget.value || !linkContractId.value || linkContractSaving.value) return;
  linkContractSaving.value = true;
  try {
    const res: any = await paymentRequestApi.linkContract(Number(linkContractTarget.value.id), Number(linkContractId.value));
    const d = res?.data ?? res;
    ElMessage.success(`已补关联合同 ${d?.contract_no ?? ''}`);
    linkContractVisible.value = false;
    await loadPR();
    if (prDetailVisible.value && Number(prDetail.value?.id) === Number(linkContractTarget.value.id)) {
      await openPRDetail({ id: linkContractTarget.value.id });
    }
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '补关联合同失败');
  } finally {
    linkContractSaving.value = false;
  }
}

// ====== Prepayment ======
const prepayLoading = ref(false);
const saving = ref(false);
const prepayList = ref<any[]>([]);
const prepayTotal = ref(0);
const prepayBalance = ref(0);
const prepayQuery = reactive({ page: 1, size: 20, factory_id: undefined as number | undefined });

async function loadPrepay() {
  prepayLoading.value = true;
  try {
    const res = await prepaymentApi.list(prepayQuery);
    prepayList.value = res?.data ?? [];
    prepayTotal.value = res?.data?.total ?? res?.total ?? 0;
  } finally { prepayLoading.value = false; }
}

async function loadBalance() {
  if (!canPrepay.value) return;        // 无权限的角色根本不发这个请求
  if (!prepayQuery.factory_id) return;
  const res = await prepaymentApi.getBalance(prepayQuery.factory_id);
  prepayBalance.value = res?.data ?? res ?? 0;
}

watch(() => prepayQuery.factory_id, (v) => { if (v) loadBalance(); else prepayBalance.value = 0; });

// 点「搜索」/改筛选条件时页码归 1（B107）：翻到第 3 页再搜，结果不足 3 页会得到一张空表
function searchPrepay() { prepayQuery.page = 1; loadPrepay(); }
function resetPrepay() {
  prepayQuery.factory_id = undefined;
  prepayQuery.page = 1;
  prepayBalance.value = 0;
  loadPrepay();
}

const createPrepayVisible = ref(false);
const editingPrepayId = ref<number | null>(null);
const editingPrepayUsedAmount = ref(0);
const editingPrepayHasSlips = ref(false);
const editingPrepayInitialContracts = ref<Array<{ id: number; contract_no: string; factory_id?: number }>>([]);
const editingPrepayLockedFactory = computed(() => editingPrepayId.value != null && (editingPrepayUsedAmount.value > 0 || editingPrepayHasSlips.value));
const editingPrepayMinAmount = computed(() => (editingPrepayUsedAmount.value > 0 ? editingPrepayUsedAmount.value : 0.01));
const canManagePrepay = (row: any) => canEdit.value || (authStore.hasRole(UserRole.BUSINESS) && isMine(row?.created_by));
const canDeletePrepay = (row: any) => canManagePrepay(row) && (+row.used_amount || 0) <= 0 && !row.slip_count && !row.slip_url;
const prepayFormRef = ref<FormInstance>();
const prepayForm = reactive({
  factory_id: undefined as number | undefined,
  contract_ids: [] as number[],   // #135 一笔预付挂多张合同
  amount: undefined as number | undefined,
  pay_date: '',
  style_no: '',
  remark: '',
  slip_url: '', // #134
  bank_serial_no: '', // #214 水单流水号（OCR 预填/人工填写）
  statement_url: '', // #145 对账单附件（可多份）
  invoice_no: '', // #170 发票
  invoice_url: '',
});
const prepayRules: FormRules = {
  factory_id: [{ required: true, message: '请选择工厂', trigger: 'change' }],
  amount: [{ required: true, message: '请输入预付金额', trigger: 'blur' }],
  pay_date: [{ required: true, message: '请选择付款日期', trigger: 'change' }],
};
const prepayPickerKey = ref(0);
const prepayReport = ref<ContractBalanceReport | null>(null);
const prepayAllocations = ref<Record<number, number | undefined>>({});
const editedAllocations = new Map<number, number | undefined>();
const balanceLoading = ref(false);
const balanceError = ref('');
let contractBalanceSequence = 0;
const prepayProblem = computed(() => {
  if (editingPrepayUsedAmount.value > 0 && prepayForm.amount != null && moneyUnits(prepayForm.amount) < moneyUnits(editingPrepayUsedAmount.value)) {
    return `调整后的预付金额不能小于已冲抵金额 ¥${contractMoney(editingPrepayUsedAmount.value)}。`;
  }
  if (!prepayForm.contract_ids.length) return '';
  if (balanceLoading.value) return '正在查询合同余额';
  if (!prepayReport.value) return balanceError.value || '请查询合同余额';
  if (prepayReport.value.group_remaining === 0) return '所选合同已付清。';
  for (const row of prepayReport.value.contracts) {
    if (row.remaining == null) return '部分合同的可付金额尚未确定，请核实后登记。';
    const value = prepayAllocations.value[row.contract_id];
    if (value == null || !Number.isFinite(value) || value < 0 || moneyUnits(value) > moneyUnits(row.remaining)) {
      return `${row.contract_no} 的本次预付金额须在 0 至 ${contractMoney(row.remaining)} 元之间。`;
    }
  }
  if ((prepayForm.amount ?? 0) > 99999999999.9999) return '本次预付总额超过单笔金额上限。';
  return (prepayForm.amount ?? 0) > 0 ? '' : '本次预付金额须大于零。';
});
function updatePrepayTotal() {
  const rows = prepayReport.value?.contracts;
  if (prepayReport.value?.group_remaining === 0) {
    prepayForm.amount = 0;
    return;
  }
  if (!rows?.length || rows.some(r => r.remaining == null || prepayAllocations.value[r.contract_id] == null)) {
    prepayForm.amount = undefined;
    return;
  }
  prepayForm.amount = rows.reduce((sum, row) => sum + moneyUnits(prepayAllocations.value[row.contract_id]!), 0) / 10000;
}
function setPrepayAllocation(id: number, value: number | undefined) {
  prepayAllocations.value[id] = value;
  editedAllocations.set(id, value);
  updatePrepayTotal();
}
// ===== 需求 3（2026-12-09）：创建预付款「按比例一键填入定金」 =====
// 背景：多合同默认按 100% 未付填满，底部「预付金额」变成只读汇总后，业务不知道怎么改成 30% 定金。
// 规则（方案 §3.3）：target = min(remaining, round2(contract_amount × pct / 100))；
// 逐行写入「本次预付」并记进 editedAllocations（沿用原逻辑），最后统一 updatePrepayTotal()；
// 不允许超过每行 remaining（不超未付）。金额精度与 moneyUnits/updatePrepayTotal 一致（分位取整）。
const prepayCustomRatio = ref<number>(30);
const round2 = (v: number) => Math.round((Number(v) || 0) * 100) / 100;
/** 只对「合同未付 known（remaining != null）」的行生效；待核行没有上限，不参与自动填 */
const prepayFillableRows = computed(() => (prepayReport.value?.contracts ?? []).filter((row) => row.remaining != null));
// 「存在可编辑行」：合同未付已知且 > 0；整组已付清（group_remaining=0）时工具栏没有意义，不显示
const prepayRatioBarVisible = computed(() => !!prepayReport.value
  && prepayReport.value.group_remaining !== 0
  && prepayFillableRows.value.some((row) => (Number(row.remaining) || 0) > 0));
function writePrepayAllocations(entries: Array<[number, number]>) {
  for (const [id, target] of entries) {
    prepayAllocations.value[id] = target;
    editedAllocations.set(id, target);
  }
  updatePrepayTotal();
}
/** 按百分比填：逐行 min(未付, 合同原额×pct%)，不超 remaining */
function applyPrepayRatio(pct: number) {
  const ratio = Number(pct);
  if (!Number.isFinite(ratio) || ratio <= 0) return;
  const entries = prepayFillableRows.value.map((row) => {
    const remaining = Math.max(0, Number(row.remaining) || 0);
    const target = Math.min(remaining, round2((Number(row.contract_amount) || 0) * ratio / 100));
    return [Number(row.contract_id), target] as [number, number];
  });
  writePrepayAllocations(entries);
}
/** 按各合同自己的定金比例填；全为 0 时只提示、不清空用户已填的金额 */
function applyPrepayContractDepositRatio() {
  const rows = prepayFillableRows.value;
  if (!rows.length) return;
  const ratios = rows.map((row) => Number(row.deposit_ratio) || 0);
  if (!ratios.some((r) => r > 0)) {
    ElMessage.info('所选合同定金比例均为 0%，请使用快捷比例或手工填写');
    return;
  }
  const entries = rows.map((row) => {
    const pct = Number(row.deposit_ratio) || 0;
    const remaining = Math.max(0, Number(row.remaining) || 0);
    const target = pct > 0 ? Math.min(remaining, round2((Number(row.contract_amount) || 0) * pct / 100)) : 0;
    return [Number(row.contract_id), target] as [number, number];
  });
  writePrepayAllocations(entries);
}
/** 全额未付：恢复为每行 remaining */
function applyPrepayFullRemaining() {
  const entries = prepayFillableRows.value.map((row) => [
    Number(row.contract_id), round2(Math.max(0, Number(row.remaining) || 0)),
  ] as [number, number]);
  writePrepayAllocations(entries);
}
/** 自定义比例（1~100，两位小数） */
function applyPrepayCustomRatio() {
  const pct = Number(prepayCustomRatio.value);
  if (!Number.isFinite(pct) || pct < 1 || pct > 100) {
    ElMessage.warning('自定义比例须在 1~100 之间');
    return;
  }
  applyPrepayRatio(round2(pct));
}
async function loadContractBalances() {
  const sequence = ++contractBalanceSequence;
  const ids = [...prepayForm.contract_ids];
  prepayReport.value = null;
  prepayAllocations.value = {};
  prepayForm.amount = undefined;
  balanceLoading.value = false;
  balanceError.value = '';
  if (!ids.length || !prepayForm.factory_id) return;
  balanceLoading.value = true;
  try {
    const { data } = editingPrepayId.value != null
      ? await prepaymentApi.contractBalances(prepayForm.factory_id, ids, editingPrepayId.value)
      : await prepaymentApi.contractBalances(prepayForm.factory_id, ids);
    if (sequence !== contractBalanceSequence) return;
    const byId = new Map(data.contracts.map(row => [Number(row.contract_id), row]));
    if (byId.size !== ids.length || ids.some(id => !byId.has(id))) throw Error('合同余额数据不完整');
    prepayReport.value = { ...data, contracts: ids.map(id => byId.get(id)!) };
    for (const row of prepayReport.value.contracts) {
      if (row.remaining == null) continue;
      prepayAllocations.value[row.contract_id] = editedAllocations.has(row.contract_id)
        ? editedAllocations.get(row.contract_id) : row.remaining;
    }
    updatePrepayTotal();
  } catch (e: any) {
    if (sequence === contractBalanceSequence) {
      prepayReport.value = null;
      balanceError.value = e?.response?.data?.msg || '合同余额查询失败，请重新查询。';
    }
  } finally {
    if (sequence === contractBalanceSequence) balanceLoading.value = false;
  }
}
function onPrepayPickContracts(rows: { id: number; factory_id: number }[]) {
  if (rows.length && !prepayForm.factory_id) prepayForm.factory_id = Number(rows[0].factory_id);
  prepayForm.contract_ids = rows.map(row => Number(row.id));
  for (const id of editedAllocations.keys()) if (!prepayForm.contract_ids.includes(id)) editedAllocations.delete(id);
  return loadContractBalances();
}
function changePrepayFactory(factoryId: number | undefined) {
  if (factoryId === prepayForm.factory_id) return;
  prepayForm.factory_id = factoryId;
  prepayPickerKey.value++;
  if (prepayForm.contract_ids.length) onPrepayPickContracts([]);
}
function openCreatePrepay() {
  editingPrepayId.value = null;
  editingPrepayUsedAmount.value = 0;
  editingPrepayHasSlips.value = false;
  editingPrepayInitialContracts.value = [];
  prepayPickerKey.value++;
  createPrepayVisible.value = true;
}
function openEditPrepay(row: any) {
  editingPrepayId.value = Number(row.id);
  editingPrepayUsedAmount.value = Number(row.used_amount) || 0;
  editingPrepayHasSlips.value = !!(row.slip_count || row.slip_url);
  const allocs: Array<{ contract_id: number; contract_no?: string; amount?: number | null }> = row.contract_allocations?.length
    ? row.contract_allocations
    : (row.contract_ids?.length
      ? row.contract_ids.map((cid: number, idx: number) => ({
        contract_id: Number(cid),
        contract_no: row.contract_nos?.[idx] || `合同#${cid}`,
        amount: row.contract_ids.length === 1 ? Number(row.amount) : null,
      }))
      : row.contract_id
        ? [{ contract_id: Number(row.contract_id), contract_no: row.contract_no || `合同#${row.contract_id}`, amount: Number(row.amount) }]
        : []);
  const cids = allocs.map((a) => Number(a.contract_id));
  editingPrepayInitialContracts.value = allocs.map((a) => ({
    id: Number(a.contract_id),
    contract_no: a.contract_no || `合同#${a.contract_id}`,
    factory_id: Number(row.factory_id),
  }));
  editedAllocations.clear();
  for (const a of allocs) {
    if (a.amount != null) editedAllocations.set(Number(a.contract_id), Number(a.amount));
  }
  Object.assign(prepayForm, {
    factory_id: Number(row.factory_id),
    contract_ids: cids,
    amount: Number(row.amount),
    pay_date: String(row.pay_date ?? '').slice(0, 10),
    style_no: row.style_no ?? '',
    remark: row.remark ?? '',
    slip_url: row.slip_url ?? '',
    bank_serial_no: row.bank_serial_no ?? '',
    statement_url: row.statement_url ?? '',
    invoice_no: row.invoice_no ?? '',
    invoice_url: row.invoice_url ?? '',
  });
  resetOcrFlags(prepayOcrFilled); prepayOcrNote.value = '';
  prepayPickerKey.value++;
  createPrepayVisible.value = true;
  if (cids.length) loadContractBalances();
}
function resetPrepayForm() {
  editingPrepayId.value = null;
  editingPrepayUsedAmount.value = 0;
  editingPrepayHasSlips.value = false;
  editingPrepayInitialContracts.value = [];
  Object.assign(prepayForm, { factory_id: undefined, contract_ids: [], amount: undefined, pay_date: '', style_no: '', remark: '', slip_url: '', bank_serial_no: '', statement_url: '', invoice_no: '', invoice_url: '' });
  resetOcrFlags(prepayOcrFilled); prepayOcrNote.value = '';
  editedAllocations.clear();
  loadContractBalances();
}
async function doDeletePrepay(id: number) {
  try {
    await prepaymentApi.remove(id);
    ElMessage.success('已删除预付款');
    loadPrepay();
    if (prepayQuery.factory_id) loadBalance();
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '删除预付款失败'); }
}
const allocationDialog = ref<InstanceType<typeof PrepaymentAllocationDialog>>();
const slipsDialog = ref<InstanceType<typeof PrepaymentSlipsDialog>>();
// #145：对账单附件（多份逗号分隔）
const filesOf = (v: unknown): string[] => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const prepayStatementVisible = ref(false);
const prepayStatementTarget = ref<any>(null);
const prepayStatementUrl = ref('');
function openPrepayStatement(row: any) {
  prepayStatementTarget.value = row;
  prepayStatementUrl.value = row.statement_url ?? '';
  prepayStatementVisible.value = true;
}
async function doAttachPrepayStatement() {
  saving.value = true;
  try {
    await prepaymentApi.attachStatement(prepayStatementTarget.value.id, prepayStatementUrl.value);
    ElMessage.success(prepayStatementUrl.value ? '对账单已保存' : '已清除对账单');
    prepayStatementVisible.value = false;
    loadPrepay();
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '保存对账单失败'); }
  finally { saving.value = false; }
}
// #170：给已登记的预付款挂/换发票（发票号 + 附件）
const prepayInvoiceVisible = ref(false);
const prepayInvoiceTarget = ref<any>(null);
const prepayInvoiceForm = reactive({ invoice_no: '', invoice_url: '' });
function openPrepayInvoice(row: any) {
  prepayInvoiceTarget.value = row;
  Object.assign(prepayInvoiceForm, { invoice_no: row.invoice_no ?? '', invoice_url: row.invoice_url ?? '' });
  prepayInvoiceVisible.value = true;
}
async function doAttachPrepayInvoice() {
  const dto = { invoice_no: prepayInvoiceForm.invoice_no.trim(), invoice_url: prepayInvoiceForm.invoice_url };
  saving.value = true;
  try {
    await prepaymentApi.attachInvoice(prepayInvoiceTarget.value.id, dto);
    ElMessage.success(dto.invoice_no || dto.invoice_url ? '发票已保存' : '已清除发票');
    prepayInvoiceVisible.value = false;
    loadPrepay();
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '保存发票失败'); }
  finally { saving.value = false; }
}
async function doCreatePrepay() {
  if (saving.value || prepayProblem.value) return;
  saving.value = true;
  try {
    await prepayFormRef.value?.validate();
    if (prepayProblem.value) return;
    const ids = [...prepayForm.contract_ids];
    const isEdit = editingPrepayId.value != null;
    // 流水号：新建时为空不发；编辑时发空串允许清空（后端 serialNo 转 null）
    const dto: Record<string, unknown> = {
      ...prepayForm,
      bank_serial_no: isEdit ? prepayForm.bank_serial_no.trim() : (prepayForm.bank_serial_no.trim() || undefined),
      contract_ids: ids,
      ...(ids.length ? {
        contract_allocations: ids.map(contract_id => ({ contract_id, amount: prepayAllocations.value[contract_id] })),
      } : {}),
    };
    if (isEdit && editingPrepayHasSlips.value) delete dto.slip_url;
    try {
      if (isEdit) await prepaymentApi.update(editingPrepayId.value!, dto);
      else await prepaymentApi.create(dto);
    } catch (e: any) {
      if (ids.length && [400, 409].includes(e?.response?.status)) await loadContractBalances();
      return; // 请求拦截器已显示服务端错误
    }
    ElMessage.success(isEdit ? '预付款已更新' : '创建成功');
    createPrepayVisible.value = false;
    loadPrepay();
    if (prepayQuery.factory_id) loadBalance();
  } finally { saving.value = false; }
}

// 导出 Excel(付款模块无详情接口,直接用列表行;.xls)
function payerName(doc: any) {
  return companyOptions.value.find(company => company.id === Number(doc?.company_id))?.name || '';
}
function printRequest() {
  try { printPaymentRequest({ ...prDetail.value, company_name: payerName(prDetail.value) }); }
  catch (err: any) { errToast(err.message); }
}
function exportPrepayRow(row: any) {
  try { exportPrepaymentExcel({ ...row, company_name: payerName(row) }); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}

// ====== 工厂账单导出（2026-08-11 qiao：「按工厂名称下载 EXCEL，拉出这个公司的所有账单」）======
// 一次请求取齐四类单据（后端 /payments/factory-statement），前端只负责排版落盘。
const stmtVisible = ref(false);
const stmtLoading = ref(false);
const stmtForm = reactive({ factory_id: undefined as number | undefined });
const stmtStart = ref('');
const stmtEnd = ref('');
function statementPeriod(period: 'quarter' | 'year' | 'all') {
  const today = new Date();
  const format = (date: Date) => [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
  stmtStart.value = period === 'all' ? '' : format(period === 'year' ? new Date(today.getFullYear(),0,1) : new Date(today.getFullYear(),today.getMonth()-2,1));
  stmtEnd.value = period === 'all' ? '' : format(today);
}

function openStatement() {
  // 带上当前 Tab 已经筛好的工厂，省得再选一次
  stmtForm.factory_id = (activeTab.value === 'prepayment' ? prepayQuery.factory_id : prQuery.factory_id) ?? undefined;
  statementPeriod('all');
  stmtVisible.value = true;
}

async function doExportStatement() {
  if (!stmtForm.factory_id) { ElMessage.warning('请先选择工厂'); return; }
  if (stmtStart.value && stmtEnd.value && stmtStart.value > stmtEnd.value) { ElMessage.warning('开始日期不能晚于结束日期'); return; }
  stmtLoading.value = true;
  try {
    const params: { factory_id: number; start_date?: string; end_date?: string } = { factory_id: stmtForm.factory_id };
    if (stmtStart.value) params.start_date = stmtStart.value;
    if (stmtEnd.value) params.end_date = stmtEnd.value;
    const res: any = await paymentRequestApi.factoryStatement(params);
    const st = res?.data ?? res;
    // 四类单据全空就别下发一张空表——用户看到一份什么都没有的 Excel 会以为是导出坏了，
    // 明确告诉他"这家在这个区间内没有往来"更有用
    const n = (st?.requests?.length ?? 0) + (st?.prepayments?.length ?? 0) + (st?.reconciliations?.length ?? 0);
    if (!n) { ElMessage.warning('该工厂在所选区间内没有任何往来记录，未生成文件'); return; }
    await exportFactoryStatementExcel({ ...st, company_name: currentCompany.value?.name }, fmtDateTime(new Date()));
    stmtVisible.value = false;
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败');
  } finally { stmtLoading.value = false; }
}

// ====== Payment Request ======
const prLoading = ref(false);
const prList = ref<any[]>([]);
const prTotal = ref(0);
const prQuery = reactive({
  page: 1, size: 20,
  factory_id: undefined as number | undefined,
  // reconcile_id 只由「对账单详情 → 付款申请」的跳转带入，检索区没有对应输入框
  reconcile_id: undefined as number | undefined,
  approval_status: undefined as string | undefined, due_start: '', due_end: '', paid_start: '', paid_end: '',
  created_by: undefined as number | undefined, // #167 申请人
});
// #167 申请人下拉选项（提过付款申请的人）；拿不到就空着，不挡列表
const applicants = ref<Array<{ id: number; name: string }>>([]);
async function loadApplicants() {
  try { applicants.value = ((await paymentRequestApi.applicants()) as any)?.data ?? []; } catch { applicants.value = []; }
}
// 申请日期范围（工厂+日期组合检索，付款申请设计稿 检索区）
const prDateRange = ref<[string, string] | null>(null);
// 返回列表时筛选条件、页码、调过的列宽保持原样（#139/#140，见 utils/listState.ts）
// reconcile_id 只由对账单跳转带入、检索区没有输入框：不记，免得下次被一个看不见的条件过滤
useListState('payments', { activeTab, prepayQuery, prQuery, prDateRange }, { omit: ['reconcile_id'] });
const { tableRef: prepayTableRef, onHeaderDragend: onPrepayHeaderDragend } = useColumnWidths('payments.prepay');
const { tableRef: prTableRef, onHeaderDragend: onPrHeaderDragend } = useColumnWidths('payments.request');

async function loadPR() {
  prLoading.value = true;
  try {
    const params: Record<string, unknown> = { ...prQuery };
    if (prDateRange.value?.length === 2) {
      params.start_date = prDateRange.value[0];
      params.end_date = prDateRange.value[1];
    }
    const res = await paymentRequestApi.list(params);
    prList.value = res?.data ?? [];
    prTotal.value = res?.data?.total ?? res?.total ?? 0;
  } finally { prLoading.value = false; }
}

function searchPR() { prQuery.page = 1; loadPR(); }
function resetPR() {
  // 四个日期筛选也要清（B154）：不清的话点了重置列表还是筛过的
  Object.assign(prQuery, {
    factory_id: undefined, approval_status: undefined, page: 1,
    due_start: '', due_end: '', paid_start: '', paid_end: '', created_by: undefined,
  });
  prDateRange.value = null;
  loadPR();
}

// 导出 Excel(无详情接口,用列表行;先拉分批付款记录)
// 记录拉不到就不出文件（B155）：以前降级成不带记录的表，财务拿到一份缺付款记录的 Excel 还以为没付过
async function exportPRRow(row: any) {
  // 详情接口一次带回付款记录和明细行（#157），导出里两样都要
  let detail: any = null;
  try { detail = ((await paymentRequestApi.getDetail(row.id)) as any).data ?? null; }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '付款申请详情获取失败，未生成文件，请稍后重试'); return; }
  try { exportPaymentRequestExcel({ ...row, ...(detail ?? {}), company_name: payerName(detail ?? row), records: detail?.records ?? [] }); }
  catch (e: any) { errToast(e?.message ?? '导出失败'); }
}

// 状态流转按钮的进行中标志（B110）：双击会发两次请求
const busyKey = ref<string | null>(null);
type OffsetMode = 'submit' | 'approve' | 'pay';
const offsetTarget = ref<any>(null);
const offsetMode = ref<OffsetMode>('submit');
const offsetVisible = ref(false);
const offsetRows = ref<Array<PrepayBalanceBreakdown['items'][number] & {take?:number; suggested:number}>>([]);
const offsetPlan = ref<string>();
const offsetTitle = computed(()=>({submit:'提交申请',approve:'批准申请',pay:'用预付冲抵'}[offsetMode.value]));
const offsetDue = computed(()=>!offsetTarget.value ? 0 : offsetMode.value === 'pay'
  ? +(payableOf(offsetTarget.value) - Number(offsetTarget.value.paid_total || 0)).toFixed(4) : Number(offsetTarget.value.amount));
const offsetSum = computed(()=>offsetRows.value.reduce((n,r)=>n + Math.round((r.take||0)*10000),0)/10000);
const offsetProblem = computed(()=>{
  if (offsetRows.value.some(r=>Number(r.take)>Number(r.balance))) return '单笔冲抵金额不能超过该笔预付款的余额。';
  if (offsetSum.value>offsetDue.value) return '冲抵合计不能超过本次待付金额。';
  return '';
});
function fillSource(r:typeof offsetRows.value[number]) {
  r.take = r.take ? undefined : Math.max(0,Math.min(+r.balance,+(offsetDue.value-offsetSum.value).toFixed(4)));
}
async function selectSources(row:any, mode:OffsetMode) {
  if (busyKey.value) return;
  busyKey.value = mode+':'+row.id;
  try {
    const {data} = await paymentRequestApi.offsetOptions(row.id);
    offsetTarget.value=row;
    offsetMode.value=mode;
    offsetPlan.value=data.plan;
    offsetRows.value=data.items.map((p:any)=>({...p,take:+p.suggested||undefined}));
    if (offsetRows.value.length || Number(row.prepay_offset)>0 || mode==='pay') {
      offsetVisible.value=true;
      return;
    }
  } catch(e:any) {
    errToast(e?.response?.data?.msg ?? '未能核实预付款来源，请刷新后重试');
    return;
  } finally { busyKey.value=null; }
  await confirmSources();
}
async function doSubmit(row:any) { return selectSources(row,'submit'); }
async function doApprove(row:any) {
  if(row.approval_status==='PENDING') return selectSources(row,'approve');
  return runApprove(row);
}
async function openOffset() { return selectSources(payTarget.value,'pay'); }
async function confirmSources(){
  if(busyKey.value || !offsetTarget.value || offsetProblem.value) return;
  const mode=offsetMode.value;
  const row=offsetTarget.value;
  const amount=offsetSum.value;
  const selection={
    sources:offsetRows.value.filter(r=>Number(r.take)>0).map(r=>({prepayment_id:+r.id,amount:Number(r.take)})),
    expected_unpaid:offsetDue.value,
    plan:offsetPlan.value,
  };
  if(mode==='pay' && !amount) return;
  if(mode==='approve'){
    if(!await runApprove(row,offsetRows.value.length || +row.prepay_offset>0 ? {...selection,prepay_offset:amount}:undefined)) return;
    offsetVisible.value=false;
    loadPrepay();
    return;
  }
  busyKey.value=mode+':'+row.id;
  try {
    const res = mode==='pay' ? await paymentRequestApi.offsetPrepay(row.id,amount,selection)
      : await paymentRequestApi.submit(row.id,selection);
    const d=res?.data ?? res;
    const pr=d?.request ?? d;
    const paid=pr?.approval_status==='PAID';
    ElMessage.success(paid ? '已冲抵结清，无需再付款' : amount ? '已冲抵 ¥'+money(amount)+'，仍需付款 ¥'+money(offsetDue.value-amount) : '已提交，进入待付款');
    offsetVisible.value=false;
    if(mode==='pay') markPaidVisible.value=false;
    loadPR();
    loadPrepay();
  } catch(e:any){errToast(e?.response?.data?.msg ?? '付款申请操作失败，请刷新后重新核对');}
  finally{busyKey.value=null;}
}
const unknownOffset=computed(()=>{
  const pr=prDetail.value;
  if(!pr || !['APPROVED','PAID'].includes(pr.approval_status)) return 0;
  return +(+pr.prepay_offset-(pr.offsets??[]).reduce((n:number,e:any)=>n+(e.reversed_at?0:+e.amount),0)).toFixed(4);
});
async function reverseOffset(entry:any){
  const pr=prDetail.value;
  if(!pr || busyKey.value || !canManageDraft(pr)) return;
  let text;
  try {
    text=await ElMessageBox.prompt(
      '撤销后，预付款 #'+entry.prepayment_id+' 将恢复 ¥'+money(entry.amount)+'，本单待付金额变为 ¥'+money(prBalance(pr)+Number(entry.amount))+'。已登记的实际付款保持不变。',
      '撤销冲抵 · '+pr.pr_no,
      {inputPlaceholder:'请填写撤销原因',inputValidator:v=>!!v?.trim() && v.trim().length<=300 || '请填写撤销原因，最多 300 字',
       confirmButtonText:'确认撤销',cancelButtonText:'取消',type:'warning'});
  } catch { return; }
  if(busyKey.value || prDetail.value?.id!==pr.id) return;
  busyKey.value='reverse:'+entry.id;
  try{
    const res=await paymentRequestApi.reverseOffset(pr.id,entry.id,text.value.trim());
    ElMessage.success('已撤销冲抵，待付金额 ¥'+money(res.data.unpaid));
    await Promise.all([loadPR(),loadPrepay(),reloadPRDetail()]);
  }catch(e:any){errToast(e?.response?.data?.msg ?? '撤销失败，请重新核对');}
  finally{busyKey.value=null;}
}

async function runApprove(row: any, dto?: import('@/api/payment').OffsetSelection & { prepay_offset: number }): Promise<boolean> {
  if (busyKey.value) return false;
  busyKey.value = `approve:${row.id}`;
  try {
    const res: any = dto ? await paymentRequestApi.approve(row.id, dto) : await paymentRequestApi.approve(row.id);
    // 10-01：全额冲抵预付款、实付 0 的申请批准即已付，说一声，免得找不到「付款」按钮
    const d = res?.data ?? res;
    const st = d?.approval_status;
    if (d?.approved_line_count) ElMessage.success(`已批准追加的 ${d.approved_line_count} 行，计入应付`);
    else ElMessage.success(st === 'PAID' ? '审批通过；实付为 0（全额冲抵预付款），已直接转为「已付款」' : '审批通过');
    loadPR();
    return true;
  } catch { return false; } // 失败原因拦截器已提示
  finally { busyKey.value = null; }
}

const rejectVisible = ref(false);
const rejectReason = ref('');
const rejectTitle = ref('驳回原因');
let rejectTarget: any = null;
function openReject(row: any) {
  rejectTarget = row;
  rejectReason.value = '';
  // #157：已批准的单上只驳回追加的行，标题说清楚，免得以为整张单被驳回
  rejectTitle.value = hasPendingLines(row) ? `驳回追加的 ${row.pending_line_count} 行` : '驳回原因';
  rejectVisible.value = true;
}
async function doReject() {
  if (!rejectReason.value.trim()) { ElMessage.warning('请填写驳回原因'); return; }
  saving.value = true;
  try {
    const res: any = await paymentRequestApi.reject(rejectTarget.id, rejectReason.value);
    const n = (res?.data ?? res)?.rejected_line_count;
    ElMessage.success(n ? `已驳回追加的 ${n} 行，已批准的部分不受影响` : '已驳回');
    rejectVisible.value = false;
    loadPR();
  } finally { saving.value = false; }
}

const markPaidVisible = ref(false);
const slipUrl = ref('');
const slipUploading = ref(false);
const payTarget = ref<any>(null);
const payRecords = ref<any[]>([]);
const payForm = reactive<any>({ pay_method: 'BANK', pay_date: todayStr(), amount: undefined, remark: '' });
const slipBankSerialNo = ref('');

// ─── #214 付款/预付款水单 OCR 预填（POST /payments/ocr-slip，multipart file）───
// 只做「预填 + 高亮提醒核对」，不替用户保存；识别失败/超时一律不阻断人工填写。
type SlipOcrFlags = { bankSerialNo: boolean; txDate: boolean; amount: boolean };
const blankOcrFlags = (): SlipOcrFlags => ({ bankSerialNo: false, txDate: false, amount: false });
const payOcrFilled = reactive<SlipOcrFlags>(blankOcrFlags());
const prepayOcrFilled = reactive<SlipOcrFlags>(blankOcrFlags());
const slipOcrNote = ref('');
const prepayOcrNote = ref('');
function resetOcrFlags(flags: SlipOcrFlags) {
  flags.bankSerialNo = false; flags.txDate = false; flags.amount = false;
}
async function readSlipOcr(file: File): Promise<SlipOcrResult | null> {
  try {
    const res: any = await paymentSlipApi.ocr(file);
    const data = res?.data ?? res;
    return data && typeof data === 'object' ? (data as SlipOcrResult) : null;
  } catch { return null; } // 识别失败不上红字：水单本身已上传成功，人工照常填
}
function ocrAmount(v: string | null | undefined): number | undefined {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : undefined;
}
function ocrNoteOf(filled: string[], ocr: SlipOcrResult | null): string {
  if (!ocr) return '水单已上传，OCR 识别失败，请手工填写流水号 / 日期 / 金额。';
  return filled.length
    ? 'OCR 已预填：' + filled.join('、') + '，请核对后保存。'
    : '水单已上传，OCR 未识别出流水号 / 日期 / 金额，请手工填写。';
}
/** 财务付款/传水单弹窗：识别结果预填流水号（付款模式下同时预填日期与金额） */
function applyPaySlipOcr(ocr: SlipOcrResult | null) {
  resetOcrFlags(payOcrFilled);
  const filled: string[] = [];
  if (ocr?.bankSerialNo) { slipBankSerialNo.value = ocr.bankSerialNo; payOcrFilled.bankSerialNo = true; filled.push('水单流水号'); }
  if (ocr?.txDate && payMode.value) { payForm.pay_date = ocr.txDate; payOcrFilled.txDate = true; filled.push('付款日期'); }
  const amount = ocrAmount(ocr?.amount);
  if (amount != null && payMode.value) { payForm.amount = amount; payOcrFilled.amount = true; filled.push('本次付款金额'); }
  slipOcrNote.value = ocrNoteOf(filled, ocr);
}
/** 创建预付款：识别结果预填流水号；日期只在空着时补；金额只在没挂合同时补（挂了合同按分摊算） */
async function onPrepaySlipUploaded({ file }: { file: File }) {
  if (!file) return;
  const ocr = await readSlipOcr(file);
  resetOcrFlags(prepayOcrFilled);
  const filled: string[] = [];
  if (ocr?.bankSerialNo) { prepayForm.bank_serial_no = ocr.bankSerialNo; prepayOcrFilled.bankSerialNo = true; filled.push('水单流水号'); }
  if (ocr?.txDate && !prepayForm.pay_date) { prepayForm.pay_date = ocr.txDate; prepayOcrFilled.txDate = true; filled.push('付款日期'); }
  const amount = ocrAmount(ocr?.amount);
  if (amount != null && !prepayForm.contract_ids.length) { prepayForm.amount = amount; prepayOcrFilled.amount = true; filled.push('预付金额'); }
  prepayOcrNote.value = ocrNoteOf(filled, ocr);
}
// 行着色（2026-08-10 qiao：已付清的要标一个颜色，付了一部分的标另一个颜色）。
// 判定按**金额**而不是状态：状态可能因为审批流还没流转到 PAID，但钱确实已经付清了，
// 财务看的是钱。余额<=0.01 视为付清（分批付款的小数尾差）。
function prRowClass({ row }: { row: any }): string {
  const paid = +(row?.paid_total ?? 0);
  if (paid <= 0) return '';
  return prBalance(row) <= 0.01 ? 'pr-paid' : 'pr-partial';
}
// 应付总额回退口径与后端汇总/工厂账单一致：amount − prepay_offset（B146，见 paymentExcel.payableOf）
const prBalance = (row: any) => +(payableOf(row) - (+(row.paid_total ?? 0))).toFixed(2);
// 逾期 = 到期日早于今天（按本地日期字符串比较）。别 new Date('YYYY-MM-DD')：那是 UTC 零点，
// 当天到期从早上 8:01 起就会被标成逾期（B099）
const isOverdue = (row: any) => {
  if (!row?.due_date || ['PAID','VOIDED'].includes(row.approval_status)) return false;
  const due = String(row.due_date).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(due) && due < todayStr();
};
const payMethodLabel = (m: string) => ({ BANK: '银行转账', ACCEPTANCE: '承兑汇票', OTHER: '其他' } as any)[m] ?? m;
// #160：付款弹窗里显示该厂预付余额（只给能付款的财务/管理员、已批准的单）；请求序号防连点两张单时余额串号（同 B108）
const payPrepayBalance = ref(0);
let payBalanceSeq = 0;
async function loadPayPrepayBalance(row: any) {
  const mine = ++payBalanceSeq;
  payPrepayBalance.value = 0;
  if (!canEdit.value || row?.approval_status !== 'APPROVED' || !row?.factory_id) return;
  try {
    const res: any = await prepaymentApi.getBalance(row.factory_id);
    if (mine === payBalanceSeq) payPrepayBalance.value = +(res?.data ?? res ?? 0) || 0;
  } catch { if (mine === payBalanceSeq) payPrepayBalance.value = 0; }
}
async function openMarkPaid(row: any) {
  payTarget.value = row;
  loadPayPrepayBalance(row);
  slipUrl.value = row.slip_url ?? ''; // 申请上已挂的水单（业务先传的）带入，财务确认付款不用再传一遍
  slipBankSerialNo.value = row.bank_serial_no ?? '';
  resetOcrFlags(payOcrFilled); slipOcrNote.value = '';

  Object.assign(payForm, { pay_method: 'BANK', pay_date: todayStr(), amount: prBalance(row) > 0 ? prBalance(row) : undefined, remark: '' });
  try { payRecords.value = ((await paymentRequestApi.getRecords(row.id)) as any).data ?? []; } catch { payRecords.value = []; }
  markPaidVisible.value = true;
}
// 分批付款登记（设计稿 06 v1.1）：余额=0 后端自动整单转已付清并联动对账单
async function doAddRecord() {
  if (!payForm.pay_date) { ElMessage.warning('请选择付款日期'); return; }
  if (!(+payForm.amount > 0)) { ElMessage.warning('请填写本次付款金额'); return; }
  saving.value = true;
  try {
    const serial = slipBankSerialNo.value.trim();
    const res: any = await paymentRequestApi.addRecord(payTarget.value.id, {
      pay_method: payForm.pay_method, pay_date: payForm.pay_date,
      amount: +payForm.amount, slip_url: slipUrl.value || undefined,
      ...(serial ? { bank_serial_no: serial } : {}), remark: payForm.remark || undefined,
    });
    const d = res.data ?? res;
    ElMessage.success(d.balance <= 0.01 ? '已付清，整单转「已付款」' : `已登记本次付款，剩余未付 ${(+d.balance).toFixed(2)}`);
    markPaidVisible.value = false;
    loadPR();
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '付款登记失败'); }
  finally { saving.value = false; }
}
// 业务/船务传水单（#130）。10-12 #166 老板拍板「乙」：已批准的单传水单即按未付余额付清、整单转已付款；
// 已付款的只换水单。会改付款状态，传之前先把金额说清楚、让人确认一次
const slipPayOffText = computed(() =>
  `上传后按未付余额 ¥${payTarget.value ? prBalance(payTarget.value).toFixed(2) : '0.00'} 记为已付清（付款日期记今天），整单转「已付款」`);
async function doAttachSlip() {
  if (!slipUrl.value) { ElMessage.warning('请先上传水单'); return; }
  const wasPaid = payTarget.value?.approval_status === 'PAID';
  if (!wasPaid) {
    try {
      await ElMessageBox.confirm(
        `确认这张水单已付清未付余额 ¥${prBalance(payTarget.value).toFixed(2)}？确认后整单转「已付款」，付款日期记今天。`,
        '传水单', { type: 'warning', confirmButtonText: '确认付清', cancelButtonText: '取消' },
      );
    } catch { return; }
  }
  saving.value = true;
  try {
    const serial = slipBankSerialNo.value.trim();
    const res: any = serial
      ? await paymentRequestApi.attachSlip(payTarget.value.id, slipUrl.value, serial)
      : await paymentRequestApi.attachSlip(payTarget.value.id, slipUrl.value);
    const d = res?.data ?? res;
    if (wasPaid) ElMessage.success('水单已更换');
    else ElMessage.success(+(d?.auto_paid ?? 0) > 0 ? `已付清 ¥${(+d.auto_paid).toFixed(2)}，整单转「已付款」` : '已转「已付款」');
    markPaidVisible.value = false;
    loadPR();
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '保存水单失败'); }
  finally { saving.value = false; }
}
function resetSlip() {
  slipUrl.value = ''; slipUploading.value = false;
  slipBankSerialNo.value = ''; slipOcrNote.value = ''; resetOcrFlags(payOcrFilled);
}
// 水单预览：private/ 目录的附件要换签名链接才显示得出来（B027）；PDF 走占位 + 查看
const slipPreviewUrl = ref('');
const slipPreviewKind = computed(() => kindOf(slipUrl.value));
let slipPreviewSeq = 0;
watch(slipUrl, async (u) => {
  const mine = ++slipPreviewSeq;
  slipPreviewUrl.value = '';
  if (!u || slipPreviewKind.value !== 'image') return;
  try {
    const signed = await signedUrl(u);
    if (mine === slipPreviewSeq) slipPreviewUrl.value = signed;
  } catch { /* 拿不到签名就不显示缩略图，链接仍在输入框里 */ }
}, { immediate: true });

// 上传水单文件（点击/拖拽/粘贴共用）：走后端 /uploads，成功后写入 slip_url
async function uploadSlipFile(file: File) {
  slipUploading.value = true;
  slipOcrNote.value = '';
  try {
    const res: any = await uploadApi.upload(file, { sensitive: true }); // 水单属敏感附件
    slipUrl.value = (res?.data ?? res)?.url ?? '';
    if (slipUrl.value) ElMessage.success('水单上传成功');
    // #214：上传成功后调 OCR 预填流水号/日期/金额（识别失败保持人工填写，不阻断保存）
    if (slipUrl.value) applyPaySlipOcr(await readSlipOcr(file));
  } catch (e) {
    errToast(uploadErrMsg(e, '水单上传失败')); // #164：超限说清多大
  } finally { slipUploading.value = false; }
}
// el-upload 拦截默认上传，改走自定义上传
function onSlipBeforeUpload(file: File) {
  uploadSlipFile(file);
  return false;
}
// 截图 Ctrl+V 粘贴：从剪贴板取图片直接上传
function onSlipPaste(e: ClipboardEvent) {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const it of items) {
    if (it.kind === 'file' && it.type.startsWith('image/')) {
      const f = it.getAsFile();
      if (f) { e.preventDefault(); uploadSlipFile(f); return; }
    }
  }
}

// #152：业务只能删自己建的草稿（与后端 removePaymentRequest 同一口径）；管理员/主管/财务可删任何草稿
const canManageDraft = (row: any) => canEdit.value
  || (authStore.hasRole(UserRole.BUSINESS) && authStore.userId != null && Number(row.created_by) === authStore.userId);

// #151：付款申请只读详情
const prDetailVisible = ref(false);
const prDetailLoading = ref(false);
const prDetail = ref<any>(null);
const money = (v: unknown) => (v == null || v === '' ? '—' : (+(v as any)).toFixed(2));
let detailSeq = 0;
function afterTransfer() {
  prDetailVisible.value = false;
  prDetail.value = null;
  loadPR();
  if (canPrepay.value) { loadPrepay(); loadBalance(); }
}
async function openPRDetail(row: any) {
  const seq = ++detailSeq;
  prDetail.value = null;
  prDetailVisible.value = true;
  prDetailLoading.value = true;
  try {
    const result = (await paymentRequestApi.getDetail(row.id)) as any;
    if (seq === detailSeq) prDetail.value = result.data;
  } catch {
    if (seq === detailSeq) prDetailVisible.value = false;
  } finally { if (seq === detailSeq) prDetailLoading.value = false; }
}

function hasFunds(row: any) {
  return !!(Number(row.paid_total) || Number(row.prepay_offset) || row.slip_url || row.paid_by || row.slip_uploaded_at || row.records?.length);
}
function canVoid(row: any) {
  return canEdit.value && authStore.canMenu('payments') && row.approval_status === 'APPROVED' && !hasFunds(row);
}
async function voidDuplicate(row: any) {
  if (busyKey.value || !canVoid(row)) return;
  const confirmation = await ElMessageBox.prompt(
    `请核对付款申请 ${row.pr_no}（${money(row.amount)} 元）。确认重复后填写作废原因。`,
    '作废重复申请', {
      inputType: 'textarea', inputPlaceholder: '填写原因，可注明保留的付款申请单号',
      inputValidator: value => !!value?.trim() && value.trim().length <= 300 || '请填写作废原因，最多 300 字',
      confirmButtonText: '确认作废', cancelButtonText: '取消', type: 'warning',
    },
  ).catch(() => null);
  if (!confirmation) return;
  busyKey.value = `void:${row.id}`;
  try {
    await paymentRequestApi.voidRequest(row.id, confirmation.value.trim());
    ElMessage.success('付款申请已作废');
    await Promise.all([loadPR(), reloadPRDetail()]);
  } finally { busyKey.value = null; }
}

async function reloadPRDetail() {
  if (!prDetailVisible.value || !prDetail.value?.id) return;
  try { prDetail.value = ((await paymentRequestApi.getDetail(prDetail.value.id)) as any).data ?? prDetail.value; } catch { /* 刷不出来就保持原样 */ }
}

// #157 追加一行
const appendVisible = ref(false);
const appendSaving = ref(false);
const appendTarget = ref<any>(null);
const emptyAppend = () => ({ expense_name: '', period: '', style_no: '', amount: undefined as number | undefined, invoice_no: '', invoice_url: '', remark: '' });
const appendForm = reactive(emptyAppend());
function openAppendLine(row: any) {
  appendTarget.value = row;
  Object.assign(appendForm, emptyAppend());
  appendVisible.value = true;
}
async function doAppendLine() {
  if (appendSaving.value) return;
  if (!appendForm.expense_name.trim()) { ElMessage.warning('请填写费用名称'); return; }
  if (!(Number(appendForm.amount) > 0)) { ElMessage.warning('请填写金额'); return; }
  appendSaving.value = true;
  try {
    const t = (v: string) => v.trim() || undefined;
    await paymentRequestApi.appendLine(appendTarget.value.id, {
      expense_name: appendForm.expense_name.trim(), period: t(appendForm.period || ''), style_no: t(appendForm.style_no),
      amount: Number(appendForm.amount), invoice_no: t(appendForm.invoice_no), invoice_url: t(appendForm.invoice_url),
      remark: t(appendForm.remark),
    });
    ElMessage.success('已追加，等审批；批准后计入应付');
    appendVisible.value = false;
    loadPR();
    reloadPRDetail();
  } finally { appendSaving.value = false; }
}

// #157 撤回追加的行 / 行发票 / 结束本单
const canWithdrawLine = (line: any) => prDetail.value?.approval_status !== 'VOIDED' && line.line_status === 'PENDING' && !!Number(line.added_after_approval)
  && (canEdit.value || isMine(line.created_by));
const canLineInvoice = (line: any) => canUploadSlip.value && line.line_status !== 'REJECTED'
  && !['REJECTED', 'VOIDED'].includes(prDetail.value?.approval_status);
async function doWithdrawLine(line: any) {
  await paymentRequestApi.withdrawLine(prDetail.value.id, line.id);
  ElMessage.success('已撤回这一行');
  loadPR();
  reloadPRDetail();
}
const lineInvoiceVisible = ref(false);
const lineInvoiceSaving = ref(false);
const lineInvoiceTarget = ref<any>(null);
const lineInvoiceForm = reactive({ invoice_no: '', invoice_url: '' });
function openLineInvoice(line: any) {
  lineInvoiceTarget.value = line;
  Object.assign(lineInvoiceForm, { invoice_no: line.invoice_no ?? '', invoice_url: line.invoice_url ?? '' });
  lineInvoiceVisible.value = true;
}
async function doAttachLineInvoice() {
  if (lineInvoiceSaving.value) return;
  lineInvoiceSaving.value = true;
  try {
    await paymentRequestApi.attachLineInvoice(prDetail.value.id, lineInvoiceTarget.value.id,
      { invoice_no: lineInvoiceForm.invoice_no.trim(), invoice_url: lineInvoiceForm.invoice_url || '' });
    ElMessage.success('发票已保存');
    lineInvoiceVisible.value = false;
    reloadPRDetail();
  } finally { lineInvoiceSaving.value = false; }
}
async function doCloseRequest() {
  await paymentRequestApi.close(prDetail.value.id);
  ElMessage.success('已结束本单，之后不能再追加');
  loadPR();
  reloadPRDetail();
}

// #155：批准后补传发票
const prInvoiceVisible = ref(false);
const prInvoiceSaving = ref(false);
const prInvoiceTarget = ref<any>(null);
const prInvoiceForm = reactive({ invoice_no: '', invoice_url: '' });
function openPRInvoice(row: any) {
  prInvoiceTarget.value = row;
  Object.assign(prInvoiceForm, { invoice_no: row.invoice_no ?? '', invoice_url: row.invoice_url ?? '' });
  prInvoiceVisible.value = true;
}
async function doAttachPRInvoice() {
  if (prInvoiceSaving.value) return;
  prInvoiceSaving.value = true;
  try {
    await paymentRequestApi.attachInvoice(prInvoiceTarget.value.id, { invoice_no: prInvoiceForm.invoice_no.trim(), invoice_url: prInvoiceForm.invoice_url || '' });
    ElMessage.success('发票已保存');
    prInvoiceVisible.value = false;
    loadPR();
  } finally { prInvoiceSaving.value = false; }
}

async function doPRRemove(id: number) {
  await paymentRequestApi.remove(id);
  ElMessage.success('删除成功');
  loadPR();
}

const createPRVisible = ref(false);
const prFormRef = ref<FormInstance>();
const prPrepayBalance = ref(0);
// 需求 2（2026-12-09）：预付款余额拆解。原 /prepayments/balance 只回纯数字（跨合同合计），
// 业务拿 ¥124,520 跟单张合同对不上；横幅文案与「查看明细」浮层用这份拆解数据。
// 拆解接口失败/无数据时置空 → 横幅退化为原纯数字口径，绝不因此卡住表单。
const prBalanceBreakdown = ref<PrepayBalanceBreakdown | null>(null);
const prBalanceDetailVisible = ref(false);
const prForm = reactive({
  type: 'CONTRACT',
  factory_id: undefined as number | undefined,
  reconcile_id: undefined as number | undefined,
  amount: undefined as number | undefined,
  prepay_offset: 0,
  description: '',
  bank_name: '', bank_account: '', related_style_no: '',
  invoice_no: '', invoice_url: '',   // #92：非合同付款自行登记/上传发票
  lines: [] as any[],                // #157：非合同付款按行填费用
  recLines: [] as any[],             // #135：合同付款挑的多张对账单（每张一行）
});
const prDirectContract = ref<{ id: number; no: string } | null>(null);
const originalPrContractId = ref<number>();
const prPickerKey = ref(0);
function clearPrContract() {
  prDirectContract.value = null;
  prPickerKey.value++;
}
watch(() => prForm.reconcile_id, id => { if (id) clearPrContract(); }, { flush: 'sync' });
const prRecTotal = computed(() => prForm.recLines.reduce((s: number, l: any) => s + Math.round((Number(l.amount) || 0) * 100), 0) / 100);
// #135 挑对账单
const recPickerVisible = ref(false);
const recPickerLoading = ref(false);
const recPickerRows = ref<any[]>([]);
const recSearch = ref('');
const recSelectedOnly = ref(false);
const recLoadFailed = ref(false);
const newRecSelection = computed(() => recPickerRows.value.filter(row => row._picked && !row._already));
const visibleRecRows = computed(() => {
  const query = recSearch.value.trim().toLowerCase();
  return (recSelectedOnly.value ? newRecSelection.value : recPickerRows.value).filter(row =>
    [row.reconcile_no, row.contract_no, row.style_no].some(value => String(value ?? '').toLowerCase().includes(query)));
});
let recLoadSequence = 0;
function openRecPicker() {
  if (!prForm.factory_id) { ElMessage.warning('请先选工厂'); return; }
  recSearch.value = '';
  recSelectedOnly.value = false;
  recPickerVisible.value = true;
  return loadRecPicker();
}
async function loadRecPicker() {
  const factoryId = prForm.factory_id;
  if (!factoryId) return;
  const sequence = ++recLoadSequence;
  recPickerLoading.value = true;
  recLoadFailed.value = false;
  recPickerRows.value = [];
  try {
    const res: any = await paymentRequestApi.payableReconciliations(factoryId);
    if (!recPickerVisible.value || sequence !== recLoadSequence || prForm.factory_id !== factoryId) return;
    const have = new Set(prForm.recLines.map((l: any) => Number(l.reconcile_id)));
    recPickerRows.value = ((res?.data ?? res) ?? []).map((r: any) => ({
      ...r, id: Number(r.id), _already: have.has(Number(r.id)), _picked: have.has(Number(r.id)),
    }));
  } catch {
    if (sequence === recLoadSequence && recPickerVisible.value && prForm.factory_id === factoryId) recLoadFailed.value = true;
  } finally {
    if (sequence === recLoadSequence) recPickerLoading.value = false;
  }
}
function confirmRecPicker() {
  if (recPickerLoading.value || recLoadFailed.value || !newRecSelection.value.length) return;
  for (const r of newRecSelection.value) {
    prForm.recLines.push({
      reconcile_id: r.id, reconcile_no: r.reconcile_no, contract_no: r.contract_no, style_no: r.style_no,
      total_amount: r.total_amount, remaining: Number(r.remaining), amount: Number(r.remaining),
    });
  }
  if (prForm.recLines.length) clearPrContract();
  recPickerRows.value = [];
  recPickerVisible.value = false;
}
// 换工厂：已挑的对账单不是这家的了，清掉（后端也会拦，这里别让人白填）
watch(() => prForm.factory_id, (n, o) => {
  if (o && n !== o) {
    clearPrContract();
    prForm.recLines = [];
    recPickerRows.value = [];
    recPickerVisible.value = false;
  }
}, { flush: 'sync' });
const emptyPrLine = () => ({ expense_name: '', period: '', style_no: '', amount: undefined as number | undefined, invoice_no: '', invoice_url: '', remark: '' });
function addPrLine() { prForm.lines.push(emptyPrLine()); }
// 合计按分累加，免得 0.1+0.2 尾差
const prLinesTotal = computed(() => prForm.lines.reduce((s: number, l: any) => s + Math.round((Number(l.amount) || 0) * 100), 0) / 100);
// 切到非合同付款时给一行空白，切回合同付款不清（切错了再切回来，填过的还在）
watch(() => prForm.type, (t) => {
  if (t === 'NO_CONTRACT') {
    clearPrContract();
    if (!prForm.lines.length) addPrLine();
  }
});
const prRules: FormRules = {
  type: [{ required: true, message: '请选择类型', trigger: 'change' }],
  factory_id: [{ required: true, message: '请选择工厂', trigger: 'change' }],
  amount: [{ required: true, message: '请输入申请金额', trigger: 'blur' }],
};
// 有合同付款:按款号选合同带出工厂;无合同付款:直接用上方工厂选择器(两者都要)
function onPrPickContract(c?: { id: number; factory_id: number; contract_no: string }) {
  if (!c?.id || !c.factory_id || prForm.type !== 'CONTRACT' || prForm.reconcile_id || prForm.recLines.length) {
    prDirectContract.value = null;
    return;
  }
  prForm.factory_id = Number(c.factory_id);
  prDirectContract.value = { id: Number(c.id), no: c.contract_no };
}
const editingPRId = ref<number | null>(null);
// 谁能改草稿：财务/管理员不限；业务能改**自己建的**——但前端拿不到当前用户 id
// （auth store 只存 role/realName），所以这里不假装判断归属，统一放出入口，
// 由后端 updatePaymentRequest 把关；越权时它返回的「只能修改自己创建的付款申请草稿」本身就是说明。
const canEditDraft = (_row: any) => canEdit.value || authStore.hasRole(UserRole.BUSINESS);

function openCreatePR() { activeTab.value = 'request'; editingPRId.value = null; createPRVisible.value = true; }
async function openEditPR(row: any) {
  editingPRId.value = row.id;
  Object.assign(prForm, {
    type: row.type ?? 'CONTRACT',
    // bigint 主键接口里是字符串 "5"，工厂下拉的选项值是数字（FactorySelect 统一转了），不转就对不上、框里显示成工厂 ID
    factory_id: row.factory_id != null ? Number(row.factory_id) : undefined,
    reconcile_id: row.reconcile_id ?? undefined,
    amount: +row.amount || undefined,
    prepay_offset: +row.prepay_offset || 0,
    description: row.description ?? '',
    bank_name: row.bank_name ?? '',
    invoice_no: row.invoice_no ?? '', invoice_url: row.invoice_url ?? '',   // #92：编辑草稿时带出已填的发票
    bank_account: row.bank_account ?? '',
    related_style_no: row.related_style_no ?? '',
  });
  originalPrContractId.value = row.contract_id ? Number(row.contract_id) : undefined;
  prDirectContract.value = originalPrContractId.value && !prForm.reconcile_id ? {
    id: originalPrContractId.value, no: row.contract_no || ('合同#' + originalPrContractId.value),
  } : null;
  // #157：非合同付款按行编辑。发票附件也带上——保存时整批替换行，不带就把已传的附件冲掉了
  prForm.lines = [];
  prForm.recLines = [];
  // #135：合并付款的草稿（单头不挂对账单）按挑的对账单编辑
  if (row.type === 'CONTRACT' && !row.reconcile_id) {
    try {
      const d = ((await paymentRequestApi.getDetail(row.id)) as any).data;
      prForm.recLines = (d?.lines ?? []).filter((l: any) => l.reconcile_id).map((l: any) => ({
        reconcile_id: Number(l.reconcile_id), reconcile_no: l.reconcile_no, contract_no: l.contract_no, style_no: l.style_no,
        total_amount: null, remaining: null, amount: +l.amount,
      }));
    } catch { /* 取不到就按单金额编辑 */ }
  }
  if (row.type === 'NO_CONTRACT') {
    try {
      const d = ((await paymentRequestApi.getDetail(row.id)) as any).data;
      prForm.lines = (d?.lines ?? []).map((l: any) => ({
        expense_name: l.expense_name ?? '', period: l.period ?? '', style_no: l.style_no ?? '', amount: +l.amount,
        invoice_no: l.invoice_no ?? '', invoice_url: l.invoice_url ?? '', remark: l.remark ?? '',
      }));
    } catch { /* 取不到明细就按单头金额给一行 */ }
    if (!prForm.lines.length) {
      prForm.lines = [{ ...emptyPrLine(), expense_name: String(row.description ?? '').slice(0, 200), amount: +row.amount || undefined }];
    }
  }
  createPRVisible.value = true;
}
function resetPRForm() {
  editingPRId.value = null; // 不清会让下次「新建」变成改上一条
  originalPrContractId.value = undefined;
  clearPrContract();
  Object.assign(prForm, { type: 'CONTRACT', factory_id: undefined, reconcile_id: undefined, amount: undefined, prepay_offset: 0, description: '', bank_name: '', bank_account: '', related_style_no: '', invoice_no: '', invoice_url: '', lines: [], recLines: [] });
  prPrepayBalance.value = 0;
  prBalanceBreakdown.value = null;
  prBalanceDetailVisible.value = false;
}
// 选择工厂后自动提示是否存在可用预付款余额（付款申请设计稿：存在预付时提示冲抵）
// 【请求序号】连续切两个工厂，第一个响应更慢会把第二个工厂的余额盖掉，「一键冲抵」填的就是别家的钱（B108）
let balanceSeq = 0;
// 也盯弹窗开关：编辑无合同草稿时 openEditPR 先改工厂、等明细接口回来才开弹窗，只盯工厂会因弹窗未开早退、余额一直是 0。
// 需求 2（2026-12-09）：同时盯「按款号选中的合同」——横幅要能区分「工厂合计」与「关联本合同约多少」。
watch([() => prForm.factory_id, () => prDirectContract.value?.id, createPRVisible], async ([fid]) => {
  const mine = ++balanceSeq;
  prPrepayBalance.value = 0;
  prBalanceBreakdown.value = null;
  // 两个余额接口都是 @Roles(ADMIN, FINANCE, BUSINESS)；版师等角色仍会被拦截器弹红字、
  // 本地 catch 拦不住，所以这里按同一份权限早退
  if (!createPRVisible.value || !fid || !canPrepay.value) return;
  const contractId = prDirectContract.value?.id;
  // 先取拆解（带 contract_id 才回「关联本合同」估算额）
  try {
    const res: any = await prepaymentApi.getBalanceBreakdown(fid, contractId);
    if (mine !== balanceSeq) return;
    const d = res?.data ?? res;
    if (d && typeof d === 'object' && Number.isFinite(+(d as any).factory_balance)) {
      const b = d as PrepayBalanceBreakdown;
      prBalanceBreakdown.value = {
        factory_balance: +b.factory_balance || 0,
        open_count: +b.open_count || 0,
        contract_balance: b.contract_balance == null ? null : (+b.contract_balance || 0),
        items: Array.isArray(b.items) ? b.items : [],
      };
      // 一键冲抵仍按「该工厂可用预付总额」，与 /balance 口径一致
      prPrepayBalance.value = prBalanceBreakdown.value.factory_balance;
      return;
    }
  } catch { /* 拆解接口失败 → 降级走原余额接口，不能让横幅把表单卡住 */ }
  if (mine !== balanceSeq) return;
  // 降级：原 GET /payments/prepayments/balance 保持纯数字（向后兼容），横幅只显示工厂合计
  try {
    const res: any = await prepaymentApi.getBalance(fid);
    if (mine === balanceSeq) prPrepayBalance.value = +(res?.data ?? res ?? 0) || 0;
  } catch { if (mine === balanceSeq) prPrepayBalance.value = 0; }
});
/** 需求 2：横幅文案（未选合同=工厂跨合同合计；已选合同=再点出其中关联本合同约多少） */
const prBalanceBannerText = computed(() => {
  const b = prBalanceBreakdown.value;
  if (!b) return `该工厂全部未冲抵预付款余额 ¥${(prPrepayBalance.value || 0).toFixed(2)}`;
  const factory = `该工厂全部未冲抵预付款余额 ¥${b.factory_balance.toFixed(2)}`;
  if (prDirectContract.value?.id) {
    return `${factory}（跨合同共 ${b.open_count} 笔；其中关联本合同约 ¥${(b.contract_balance ?? 0).toFixed(2)}）`;
  }
  return `${factory}（跨合同合计，共 ${b.open_count} 笔）`;
});
async function doCreatePR() {
  // #157：非合同付款金额 = 各行合计；逐行检查，报出是第几行
  if (prForm.type === 'NO_CONTRACT') {
    const bad = prForm.lines.findIndex((l: any) => !String(l.expense_name ?? '').trim() || !(Number(l.amount) > 0));
    if (!prForm.lines.length) { ElMessage.warning('请至少填一行费用'); return; }
    if (bad >= 0) { ElMessage.warning(`第 ${bad + 1} 行：请填写费用名称和金额`); return; }
    prForm.amount = prLinesTotal.value;
  }
  if (prForm.type === 'CONTRACT' && prForm.recLines.length) {
    const bad = prForm.recLines.findIndex((l: any) => !(Number(l.amount) > 0));
    if (bad >= 0) { ElMessage.warning(`第 ${bad + 1} 张对账单：请填写本次申请金额`); return; }
    prForm.amount = prRecTotal.value;
  }
  await prFormRef.value?.validate();
  saving.value = true;
  try {
    const dto: any = { ...prForm };
    if (prForm.type === 'NO_CONTRACT') {
      const t = (v: unknown) => String(v ?? '').trim() || undefined;
      dto.lines = prForm.lines.map((l: any) => ({
        expense_name: String(l.expense_name).trim(), period: t(l.period), style_no: t(l.style_no), amount: Number(l.amount),
        invoice_no: t(l.invoice_no), invoice_url: t(l.invoice_url), remark: t(l.remark),
      }));
    } else {
      delete dto.lines;
    }
    delete dto.recLines;
    if (prForm.type === 'CONTRACT' && !prForm.reconcile_id && !prForm.recLines.length && prDirectContract.value) {
      dto.contract_id = prDirectContract.value.id;
    } else if (editingPRId.value && originalPrContractId.value) {
      dto.contract_id = null;
    }
    if (prForm.type === 'CONTRACT' && prForm.recLines.length) {
      dto.reconcile_lines = prForm.recLines.map((l: any) => ({ reconcile_id: Number(l.reconcile_id), amount: Number(l.amount) }));
      delete dto.reconcile_id;
    }
    // 新建：空的收款信息不发（保持后端建单时的空值口径）；
    // 改草稿：清空要发 ''（后端 dto.x ?? pr.x，delete 掉等于「不改」，清空永远存不进去，B109）
    for (const k of ['bank_name', 'bank_account', 'related_style_no']) {
      if (editingPRId.value) dto[k] = txt(dto[k]);
      else if (!dto[k]) delete dto[k];
    }
    if (editingPRId.value) {
      await paymentRequestApi.update(editingPRId.value, dto);
      ElMessage.success('已保存修改');
    } else {
      await paymentRequestApi.create(dto);
      ElMessage.success('创建成功');
    }
    createPRVisible.value = false;
    loadPR();
  } finally { saving.value = false; }
}

// 从对账单详情跳过来(/payments?tab=request&reconcile_id=N):切到付款申请页签并按该对账单过滤。
// 付款没有详情页，故落点是「过滤后的列表」而不是某一张单。
const filteredByReconcile = ref<number | null>(null);
onMounted(() => {
  loadApplicants();
  const rid = Number(route.query.reconcile_id);
  if (rid) {
    prQuery.reconcile_id = rid;
    filteredByReconcile.value = rid;
  }
  if (route.query.tab === 'request' || rid) activeTab.value = 'request';
  // 从对账单「生成付款申请」跳过来：直接开弹窗并预填，省得再手工挑一遍对账单/工厂/金额
  // （2026-08-08 King：「是否能自动按发票生成付款申请单，直接带入款号相应对账单」）
  if (route.query.create === '1') {
    const q = route.query as Record<string, string>;
    Object.assign(prForm, {
      type: q.type || 'CONTRACT',
      reconcile_id: rid || undefined,
      factory_id: Number(q.factory_id) || undefined,
      amount: Number(q.amount) || undefined,
      related_style_no: q.related_style_no || '',
    });
    createPRVisible.value = true;
  }
  loadPrepay();
  loadPR();
});
// 清掉来源过滤：不清的话用户在本页做的其它检索都会被这个隐藏条件夹着，很难排查
function clearReconcileFilter() {
  prQuery.reconcile_id = undefined;
  filteredByReconcile.value = null;
  prQuery.page = 1;
  router.replace({ name: 'Payments' });
  loadPR();
}

function prepaymentActions(row: any): RowAction[] {
  return [
    { label: '编辑', hidden: !canManagePrepay(row), run: () => openEditPrepay(row) },
    { label: '维护水单', hidden: !canUploadSlip.value, run: () => slipsDialog.value?.open(row) },
    { label: row.statement_url ? '换对账单' : '传对账单', hidden: !canUploadSlip.value, run: () => openPrepayStatement(row) },
    { label: row.invoice_no || row.invoice_url ? '换发票' : '传发票', hidden: !canUploadSlip.value, run: () => openPrepayInvoice(row) },
    { label: '导出Excel', run: () => exportPrepayRow(row) },
    { label: '删除', hidden: !canDeletePrepay(row), danger: true, confirm: '确认删除这笔未冲抵且未传水单的预付款？', run: () => doDeletePrepay(row.id) },
  ];
}

const showDetailLines = computed(() => prDetail.value?.lines?.length &&
  (prDetail.value.type === 'NO_CONTRACT' || prDetail.value.lines.length > 1
    || prDetail.value.lines.some((l: any) => l.invoice_no || l.expense_name)));
function paymentDetailActions(row: any): RowAction[] {
  return [
    { label: '打印 / 保存为 PDF', disabled: prDetailLoading.value || !payerName(row), run: printRequest },
    { label: '补关联合同', hidden: !canLinkContract(row), run: () => openLinkContract(row) },
    { label: '结束本单', hidden: !canCloseRequest(row), confirm: '结束后不能再追加行，确认结束这张申请？', run: doCloseRequest },
    { label: '作废重复申请', hidden: !canVoid(row), danger: true, disabled: !!busyKey.value, run: () => voidDuplicate(row) },
  ];
}
function paymentActions(row: any): RowAction[] {
  const draft = row.approval_status === 'DRAFT';
  const approved = row.approval_status === 'APPROVED';
  const review = canEdit.value && (row.approval_status === 'PENDING' || hasPendingLines(row));
  return [
    { label: '详情', run: () => openPRDetail(row) },
    { label: '编辑', hidden: !draft || !canEditDraft(row), run: () => openEditPR(row) },
    { label: '提交', hidden: !draft || !canManageDraft(row), loading: busyKey.value === `submit:${row.id}`, disabled: !!busyKey.value, run: () => doSubmit(row) },
    { label: '提交（限经办人）', hidden: !draft || canManageDraft(row), disabled: true, hint: '该草稿可由申请人、财务、主管或管理员提交' },
    { label: '批准', hidden: !review, loading: busyKey.value === `approve:${row.id}`, disabled: !!busyKey.value, run: () => doApprove(row) },
    { label: '驳回', hidden: !review, run: () => openReject(row) },
    { label: '付款', hidden: !approved || !canEdit.value, run: () => openMarkPaid(row) },
    { label: row.slip_url ? '换水单' : '传水单', hidden: !approved || canEdit.value || !canUploadSlip.value, run: () => openMarkPaid(row) },
    { label: row.invoice_no || row.invoice_url ? '换发票' : '传发票', hidden: !canUploadSlip.value || !['PENDING', 'APPROVED', 'PAID'].includes(row.approval_status), run: () => openPRInvoice(row) },
    { label: '追加一行', hidden: !canAppendLine(row), run: () => openAppendLine(row) },
    { label: '补关联合同', hidden: !canLinkContract(row), run: () => openLinkContract(row) },
    { label: '付款记录', hidden: !(row.approval_status === 'PAID' || +(row.paid_total ?? 0) > 0), run: () => openMarkPaid(row) },
    { label: '导出Excel', run: () => exportPRRow(row) },
    { label: '作废重复申请', hidden: !canVoid(row), danger: true, disabled: !!busyKey.value, run: () => voidDuplicate(row) },
    { label: '删除', hidden: !draft || !canManageDraft(row), danger: true, confirm: '确认删除这张草稿？', run: () => doPRRemove(row.id) },
  ];
}

function lineActions(row: any): RowAction[] {
  return [
    { label: row.invoice_no || row.invoice_url ? '换发票' : '传发票', hidden: !canLineInvoice(row), run: () => openLineInvoice(row) },
    { label: '撤回', hidden: !canWithdrawLine(row), danger: true, confirm: '撤回这一行？', run: () => doWithdrawLine(row) },
  ];
}
</script>

<style scoped>
.offset-intro,.offset-summary,.offset-fill{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.offset-intro,.offset-summary{padding:12px;background:#f5f7fa;border-radius:6px;margin:10px 0;color:#1e3a5f}
.offset-summary{justify-content:flex-end;gap:28px}
.offset-summary b{font-size:16px;font-variant-numeric:tabular-nums}
.offset-fill{flex-wrap:nowrap;gap:6px}
.offset-fill .el-input-number{flex:1;min-width:0}

/* #214 水单 OCR 预填高亮：浅绿描边提示「这些是识别出来的，请核对」 */
.ocr-filled :deep(.el-input__wrapper),
.ocr-filled :deep(.el-textarea__inner) {
  background: var(--el-color-success-light-9, #f0f9eb);
  box-shadow: 0 0 0 1px var(--el-color-success, #67c23a) inset;
}
.ocr-note { margin: 0 0 6px; color: var(--el-color-success, #529b2e); font-size: 13px; line-height: 1.5; }
.rec-search, .rec-retry { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; margin-bottom: 10px; }
.rec-search .el-input { flex: 1 1 220px; }
.contract-balances { display:grid; gap:6px; width:100%; min-width:0; line-height:1.6; }
/* 需求 3：合同余额表上方的比例快捷填入工具栏 */
.prepay-ratio-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; font-size: 13px; }
.prepay-ratio-label { color: var(--el-text-color-secondary); }
.prepay-ratio-custom { display: inline-flex; align-items: center; gap: 4px; margin-left: 4px; }
.prepay-ratio-unit { color: var(--el-text-color-secondary); }
/* 需求 2/3：入口提示与只读预付金额旁的灰字说明 */
.pr-contract-hint, .prepay-total-hint { flex-basis: 100%; margin-top: 4px; line-height: 1.5; }
.detail-sub { margin: 14px 0 6px; font-weight: 600; color: var(--el-text-color-primary); }
/* #157 明细行 */
.sub-tag { margin-left: 4px; }
.pr-lines { width: 100%; }
.pr-lines-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 6px; }
.pr-lines-foot b { font-variant-numeric: tabular-nums; }
.page-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 10px 0; flex-wrap: wrap; }
.page-toolbar .toolbar-tip { font-size: 13px; color: var(--el-text-color-secondary); }
.page-toolbar .toolbar-actions { display: flex; align-items: center; gap: 8px; }
/* 已付清 / 部分付款 行底色（2026-08-10 qiao）。用浅色底而非文字色：
   财务是扫一列看状态的，整行着色一眼能分堆 */
:deep(.el-table .pr-paid) > td { background: #f0f9eb !important; }
:deep(.el-table .pr-partial) > td { background: #fdf6ec !important; }
.pr-legend { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--el-text-color-secondary); }
.lg { display: inline-block; width: 12px; height: 12px; border-radius: 2px; border: 1px solid var(--el-border-color); }
.lg-paid { background: #f0f9eb; }
.lg-partial { background: #fdf6ec; margin-left: 10px; }
.lg-tip { margin-left: 4px; }

.page-container { padding: 16px; }
.search-card { border: none; }
.search-card :deep(.el-card__body) { padding: 12px 12px 0; }
.table-toolbar { display: flex; justify-content: space-between; align-items: center; margin: 12px 0 8px; }
.balance-info { font-size: 14px; color: #606266; }
.balance-num { color: #409eff; font-size: 16px; }
/* #160 预付冲抵 */
.prepay-offset-hint { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; padding: 6px 10px; border-radius: 4px; background: var(--el-color-primary-light-9); font-size: 13px; }
.prepay-offset-hint b { font-variant-numeric: tabular-nums; }
.small-tip { margin-top: 8px; font-size: 12px; color: var(--el-text-color-secondary); }
.prepay-inv-no { font-size: 12px; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.small-tip.warn-tip { margin-top: 4px; line-height: 1.4; color: var(--el-color-danger); }
.text-danger { color: #f56c6c; }
.pagination { margin-top: 16px; display: flex; justify-content: flex-end; }
.slip-uploader { width: 100%; outline: none; }
.slip-uploader :deep(.el-upload-dragger) { padding: 12px; }
.slip-empty { display: flex; flex-direction: column; align-items: center; gap: 8px; color: #909399; padding: 8px 0; }
.slip-tip { font-size: 13px; line-height: 1.5; }
.slip-preview img { max-width: 100%; max-height: 200px; object-fit: contain; }
.slip-pdf { padding: 18px 8px; font-size: 13px; color: var(--el-text-color-regular); }
.slip-loading { margin-top: 6px; font-size: 13px; color: #409eff; text-align: center; }
</style>
