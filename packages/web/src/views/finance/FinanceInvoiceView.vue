<template>
  <div class="fin-page">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>发票与抵扣中心</h1>
        <span class="fin-head-sub">取得发票整票去重、进项抵扣勾选导出、数电原件核对与出口退税核销</span>
      </div>
      <div class="fin-head-actions">
        <el-date-picker
          v-model="period"
          type="month"
          value-format="YYYY-MM"
          :clearable="false"
          style="width: 140px;"
          @change="reloadActive"
        />
        <el-button @click="reloadActive">刷新</el-button>
      </div>
    </div>

    <FinanceKpiGrid :items="kpiItems" />

    <!-- 四页签（使用 history.replaceState 同步 URL，避免多页签重复） -->
    <div class="fin-ledger-tabs">
      <button
        v-for="t in tabs"
        :key="t.key"
        type="button"
        class="fin-ledger-tab"
        :class="{ active: activeTab === t.key }"
        @click="switchTab(t.key)"
      >
        {{ t.label }}
      </button>
    </div>

    <!-- 页签 1：取得发票与抵扣勾选 -->
    <div v-if="activeTab === 'deduct'" class="fin-panel" v-loading="loading">
      <div class="fin-panel-body">
        <div class="fin-filter-bar">
          <div class="fin-filter-group">
            <button
              v-for="pill in rulePills"
              :key="pill.value"
              type="button"
              class="fin-pill"
              :class="{ active: ruleFilter === pill.value }"
              @click="ruleFilter = pill.value"
            >
              {{ pill.label }}（{{ pill.count }}）
            </button>
          </div>
          <div class="fin-filter-group">
            <el-button
              :loading="batchTicking"
              :disabled="filteredCandidates.length === 0"
              @click="batchSetTick(1)"
            >
              当前筛选设为是
            </el-button>
            <el-button
              :loading="batchTicking"
              :disabled="filteredCandidates.length === 0"
              @click="batchSetTick(0)"
            >
              取消筛选勾选
            </el-button>
            <el-button @click="openAcquiredDialog">导入取得发票表</el-button>
            <el-button
              type="primary"
              :loading="exportingTick"
              :disabled="!candidates || candidates.items.length === 0"
              @click="exportTickXlsx"
            >
              导出 22 列抵扣勾选表 (.xlsx)
            </el-button>
          </div>
        </div>

        <el-alert
          v-if="candidates"
          type="info"
          :closable="false"
          show-icon
          style="margin-bottom: 12px;"
        >
          <template #title>
            本期候选共 {{ candidates.items.length }} 票 · 拟勾选「是」<b>{{ candidates.tickYesCount }}</b> 票 ·
            拟抵扣税额合计 <b class="fin-num">¥ {{ fmtAmt(candidates.tickYesTax) }}</b>（已自动排除出口退税已认证及风险异常票）
          </template>
        </el-alert>

        <el-table :data="filteredCandidates" border stripe size="small" empty-text="当前期间暂无可参与抵扣评估的取得发票，请先导入取得发票表">
          <el-table-column label="拟勾选" width="84" align="center">
            <template #default="{ row }">
              <el-switch
                :model-value="row.deduct_tick_flag === 1"
                active-text="是"
                inactive-text="否"
                inline-prompt
                @change="(v: string | number | boolean) => toggleOneTick(row, v ? 1 : 0)"
              />
            </template>
          </el-table-column>
          <el-table-column label="发票号码" width="195">
            <template #default="{ row }">
              <span class="fin-mono">{{ row.invoice_no }}</span>
              <el-tag v-if="row.is_digital === 1" size="small" effect="plain" type="info" style="margin-left: 4px;">数电</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="issue_date" label="开票日期" width="104" align="center" />
          <el-table-column prop="seller_name" label="销售方名称" min-width="200" show-overflow-tooltip />
          <el-table-column label="金额" width="118" align="right"><template #default="{ row }">{{ fmtAmt(row.amount) }}</template></el-table-column>
          <el-table-column label="税额" width="112" align="right"><template #default="{ row }"><b>{{ fmtAmt(row.effective_tax_amount) }}</b></template></el-table-column>
          <el-table-column label="所属期判定类别" min-width="175" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="ruleTagType(row.deduct_rule_class)">
                {{ FIN_DEDUCT_CLASS_LABEL[row.deduct_rule_class as FinDeductRuleClass] }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="门户原件" width="105" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.portalReconcileNo" size="small" type="success" effect="plain">复用 {{ row.portalReconcileNo }}</el-tag>
              <span v-else style="color: #94A3B8;">—</span>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <!-- 页签 2：用途确认导入与拆税 -->
    <div v-else-if="activeTab === 'usage'" class="fin-panel" v-loading="loading">
      <div class="fin-panel-body">
        <div class="fin-filter-bar">
          <div style="font-size: 13.5px; color: #334155;">
            上传电子税务局勾选完成后下载的《用途确认信息.xlsx》，系统自动读取「发票」明细页，生成进项税额认证转出凭证并自动拆分员工报销单中的进项税额。
          </div>
          <el-button type="primary" @click="openUsageDialog">导入用途确认信息</el-button>
        </div>

        <el-table :data="batches" border stripe size="small" empty-text="暂无导出或导入批次记录">
          <el-table-column prop="batch_no" label="批次编号" width="190" />
          <el-table-column prop="period" label="会计期间" width="100" align="center" />
          <el-table-column label="方向" width="128" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="row.direction === 'EXPORT_TICK' ? 'primary' : 'success'">
                {{ row.direction === 'EXPORT_TICK' ? '导出 22 列勾选清单' : '导入用途确认信息' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="total_count" label="总票数" width="90" align="center" />
          <el-table-column prop="tick_yes_count" label="勾选「是」票数" width="120" align="center" />
          <el-table-column label="确认/拟抵扣税额" width="145" align="right">
            <template #default="{ row }"><b class="fin-num">¥ {{ fmtAmt(row.tick_yes_tax) }}</b></template>
          </el-table-column>
          <el-table-column prop="created_at" label="办理时间" min-width="165" align="center" />
        </el-table>
      </div>
    </div>

    <!-- 页签 3：数电发票原件核对 -->
    <div v-else-if="activeTab === 'originals'" v-loading="loading">
      <div class="fin-panel" style="margin-bottom: 14px;">
        <div class="fin-panel-body">
          <div class="fin-filter-bar" style="margin-bottom: 10px;">
            <div class="fin-filter-group">
              <span v-if="origData" style="font-size: 13.5px; color: #334155;">
                有 20 位数电号发票 <b>{{ origData.totalDigitalInvoices }}</b> 张 ·
                已配原件 <b style="color: #196B5B;">{{ origData.matchedOriginalCount }}</b> 张 ·
                漏传预警 <b :style="{ color: origData.missingDigitalCount > 0 ? '#B91C1C' : '#196B5B' }">{{ origData.missingDigitalCount }}</b> 张
                （门户复用 {{ origData.portalReusedCount }} / 报销个人上传 {{ origData.employeeUploadedCount }} / 财务导入 {{ origData.finBatchCount }}）
              </span>
            </div>
            <div class="fin-filter-group">
              <el-button :loading="syncingPortal" @click="syncPortalOriginals">同步门户历史原件</el-button>
              <el-button type="primary" @click="origUploadVisible = true">批量导入发票原件</el-button>
            </div>
          </div>

          <div class="fin-filter-group" style="margin-bottom: 10px;">
            <button type="button" class="fin-pill" :class="{ active: origSubTab === 'missing' }" @click="origSubTab = 'missing'">
              数电漏传预警（{{ origData?.missingDigitalCount ?? 0 }}）
            </button>
            <button type="button" class="fin-pill" :class="{ active: origSubTab === 'archive' }" @click="origSubTab = 'archive'">
              已归档原件台账（{{ origData?.originals.length ?? 0 }}）
            </button>
          </div>

          <el-table
            v-if="origSubTab === 'missing'"
            :data="origData?.missingInvoices ?? []"
            border
            size="small"
            empty-text="所有具备 20 位数电号的发票均已归档原件"
          >
            <el-table-column prop="invoice_no" label="数电发票号码" width="205" />
            <el-table-column prop="issue_date" label="开票日期" width="108" align="center" />
            <el-table-column prop="seller_name" label="销售方名称" min-width="200" />
            <el-table-column label="价税合计" width="130" align="right"><template #default="{ row }">¥ {{ fmtAmt(row.total_amount) }}</template></el-table-column>
            <el-table-column label="用途状态" width="120" align="center">
              <template #default="{ row }">{{ FIN_USAGE_TYPE_LABEL[row.usage_type as FinInvoiceUsageType] }}</template>
            </el-table-column>
          </el-table>

          <el-table
            v-else
            :data="origData?.originals ?? []"
            border
            size="small"
            empty-text="暂无已归档原件记录"
          >
            <el-table-column prop="invoice_no" label="识别票号" width="205">
              <template #default="{ row }"><span class="fin-mono">{{ row.invoice_no || '未识别 20 位票号' }}</span></template>
            </el-table-column>
            <el-table-column label="来源渠道" width="130" align="center">
              <template #default="{ row }">
                <el-tag size="small" :type="row.source_type === 'PORTAL_REUSE' ? 'success' : row.source_type === 'EMPLOYEE_UPLOAD' ? 'warning' : 'primary'">
                  {{ FIN_ORIG_SOURCE_LABEL[row.source_type as FinOriginalSourceType] }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="original_name" label="原件名称" min-width="220" show-overflow-tooltip />
            <el-table-column prop="uploaded_at" label="归档时间" width="165" align="center" />
          </el-table>
        </div>
      </div>
    </div>

    <!-- 页签 4：出口退税与年末暂估 -->
    <div v-else-if="activeTab === 'refund'" v-loading="loading">
      <div class="fin-panel" style="margin-bottom: 14px;">
        <div class="fin-panel-hd">
          <div class="fin-panel-title">出口退税核准批次（退税到账冲减待抵扣进项税）</div>
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <el-button @click="openRefundConfirmDialog">导入退税勾选确认表</el-button>
            <el-button type="primary" @click="filingDialogVisible = true">导入核准退税申报表</el-button>
          </div>
        </div>
        <div class="fin-panel-body">
          <el-table :data="refundBatches" border stripe size="small" empty-text="暂无已导入的退税核准申报批次，请同时上传进货明细申报表与出口明细申报表">
            <el-table-column label="申报年月 / 批次" width="150" align="center">
              <template #default="{ row }"><b>{{ row.filing_period }}</b> · 第 {{ row.batch_no }} 批</template>
            </el-table-column>
            <el-table-column prop="line_count" label="明细行数" width="90" align="center" />
            <el-table-column label="核准可退税额" width="135" align="right"><template #default="{ row }">¥ {{ fmtAmt(row.refundable_total) }}</template></el-table-column>
            <el-table-column label="取得表税额尾差" width="135" align="right">
              <template #default="{ row }">
                <span :class="{ 'fin-amt-neg': row.diff_cost_total < -0.1 }">¥ {{ fmtAmt(row.diff_cost_total) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="120" align="center">
              <template #default="{ row }">
                <el-tag size="small" :type="row.hasOverLimit ? 'danger' : row.status === 'MATCHED' ? 'success' : 'warning'">
                  {{ row.hasOverLimit ? '异常尾差待复核' : FIN_REFUND_BATCH_STATUS_LABEL[row.status as FinRefundBatchStatus] }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="核销凭证" width="110" align="center">
              <template #default="{ row }">
                <el-button v-if="row.cash_voucher_id" link type="primary" class="fin-mono" @click="openVoucher(row.cash_voucher_id)">
                  {{ row.voucher_word }}-{{ String(row.voucher_no).padStart(3, '0') }}
                </el-button>
                <span v-else style="color: #94A3B8;">—</span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="145" align="center">
              <template #default="{ row }">
                <el-button
                  v-if="row.status !== 'MATCHED'"
                  link
                  type="primary"
                  size="small"
                  :disabled="row.hasOverLimit"
                  @click="openMatchCashDialog(row)"
                >
                  核销退库流水
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </div>

      <!-- 12 月年末未申报关单试算与暂估 -->
      <div class="fin-panel">
        <div class="fin-panel-hd">
          <div class="fin-panel-title">12 月年末未申报退税关单试算与暂估</div>
          <div style="display: flex; gap: 8px; align-items: center;">
            <el-date-picker v-model="accrualYear" type="year" value-format="YYYY" :clearable="false" style="width: 110px;" @change="loadYearEnd" />
            <el-button
              v-if="yearEndData && !yearEndData.alreadyAccruedVoucherId && yearEndData.totalUndeclaredCount > 0"
              type="primary"
              :loading="creatingAccrual"
              @click="submitYearEndAccrual"
            >
              生成年末暂估草稿凭证
            </el-button>
            <el-button
              v-if="yearEndData?.alreadyAccruedVoucherId"
              type="success"
              plain
              @click="openVoucher(yearEndData.alreadyAccruedVoucherId)"
            >
              查看年末暂估凭证
            </el-button>
          </div>
        </div>
        <div class="fin-panel-body">
          <div v-if="yearEndData" style="font-size: 13px; color: #334155; margin-bottom: 10px;">
            {{ yearEndData.year }} 年度已出口未申报退税关单共 <b>{{ yearEndData.totalUndeclaredCount }}</b> 票 ·
            待确认外销收入（人民币离岸价）<b class="fin-num">¥ {{ fmtAmt(yearEndData.totalFobRmb) }}</b> ·
            待暂估外销成本 <b class="fin-num">¥ {{ fmtAmt(yearEndData.totalEstimatedCost) }}</b>
          </div>
          <el-table :data="yearEndData?.items ?? []" border size="small" empty-text="当年无待暂估的未申报出口关单">
            <el-table-column prop="declarationNo" label="出口报关单号" width="205" />
            <el-table-column prop="contractNo" label="外销合同号" width="150" />
            <el-table-column prop="exportDate" label="出口日期" width="108" align="center" />
            <el-table-column label="人民币离岸价" width="140" align="right"><template #default="{ row }">¥ {{ fmtAmt(row.fobRmb) }}</template></el-table-column>
            <el-table-column label="暂估成本" width="140" align="right"><template #default="{ row }">¥ {{ fmtAmt(row.estimatedCost) }}</template></el-table-column>
            <el-table-column prop="supplierName" label="匹配供应商" min-width="180">
              <template #default="{ row }">{{ row.supplierName || '待人工确认供应商' }}</template>
            </el-table-column>
          </el-table>
        </div>
      </div>
    </div>

    <!-- 底部独立业务规则说明区 -->
    <div class="fin-rules-divider">业务规则与核算口径说明</div>
    <div class="fin-rules-zone">
      <div class="fin-rules-hd" @click="showRules = !showRules">
        <h2>进项抵扣归类、数电原件核对与出口退税核算说明</h2>
        <span style="font-size: 12.5px; color: #64748B;">{{ showRules ? '收起说明' : '展开说明' }}</span>
      </div>
      <div v-show="showRules" class="fin-rules-grid">
        <div class="fin-rule-card">
          <h3>进项抵扣归类顺序与勾选清单导出</h3>
          <p>系统自动排除已确认用于出口退税及状态异常的发票后，依次按「报销付款月份 → 近一年银行流水往来单位名称 → 系统供应商名称」判定当期拟勾选发票，未命中发票保留为「否」留待后期抵扣。导出文件符合电子税务局 22 列导入格式，发票号码与税号自动保存为文本格式，防止长数字截断。</p>
        </div>
        <div class="fin-rule-card ok">
          <h3>数电发票原件归档与漏传提醒</h3>
          <p>导入电子税务局《取得发票表》时按 20 位数电发票号码整票汇总去重，并自动关联供应商门户已上传的原件。漏传原件提醒仅针对具备 20 位数电号码的发票，非数电发票与免票出差补贴不列入漏传提醒。</p>
        </div>
        <div class="fin-rule-card">
          <h3>出口退税到账核销与尾差处理</h3>
          <p>出口退税到账时，按核准申报批次直接贷记「222102 待抵扣进项税」冲减待抵扣余额，该科目借方余额即为尚未退税金额。申报表与取得表的税额差额为正差额或绝对值不超过 0.10 元的负差额时，自动计入「640102 外销成本」；负差额超过 0.10 元时暂停核销并提示人工复核。</p>
        </div>
      </div>
    </div>

    <!-- 导入取得发票表弹窗 -->
    <el-dialog v-model="acquiredVisible" title="导入电子税务局《取得发票表》" width="900px" destroy-on-close>
      <el-upload drag :auto-upload="false" :limit="1" accept=".xlsx,.xls" :on-change="(f: UploadFile) => { acquiredFile = f.raw ?? null; acquiredPreview = null; }">
        <div style="padding: 10px 0;">
          <div style="font-weight: 600; color: #1E3A5F;">拖拽或选择《全量发票查询导出结果-取得》.xlsx / .xls 文件</div>
          <div style="font-size: 12px; color: #64748B; margin-top: 4px;">按 20 位数电号整票汇总多明细行，支持每十天或每周重叠导入去重</div>
        </div>
      </el-upload>
      <div style="margin-top: 10px;">
        <el-button type="primary" :loading="previewingAcq" :disabled="!acquiredFile" @click="runPreviewAcquired">预览整票去重结果</el-button>
      </div>
      <div v-if="acquiredPreview" style="margin-top: 12px;">
        <el-alert type="success" :closable="false" show-icon style="margin-bottom: 10px;">
          <template #title>
            共汇总 {{ acquiredPreview.totalInvoices }} 张整票 · 新增 {{ acquiredPreview.newCount }} ·
            重复跳过 {{ acquiredPreview.duplicateCount }} · 状态变更预警 {{ acquiredPreview.changedCount }} ·
            命中门户原件 {{ acquiredPreview.portalReusedCount }}
          </template>
        </el-alert>
        <el-table :data="acquiredPreview.rows.slice(0, 100)" border size="small" max-height="280">
          <el-table-column prop="invoiceNo" label="发票号码" width="195" />
          <el-table-column prop="issueDate" label="开票日期" width="102" />
          <el-table-column prop="sellerName" label="销售方" min-width="170" show-overflow-tooltip />
          <el-table-column label="价税合计" width="110" align="right"><template #default="{ row }">{{ fmtAmt(row.totalAmount) }}</template></el-table-column>
          <el-table-column label="判定" width="110" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="row.importAction === 'NEW' ? 'success' : row.importAction === 'CHANGED' ? 'danger' : 'info'">
                {{ row.importAction === 'NEW' ? '新增' : row.importAction === 'CHANGED' ? '变更更新' : '重复跳过' }}
              </el-tag>
            </template>
          </el-table-column>
        </el-table>
      </div>
      <template #footer>
        <el-button @click="acquiredVisible = false">取消</el-button>
        <el-button type="primary" :loading="confirmingAcq" :disabled="!acquiredPreview" @click="confirmAcquired">确认入库</el-button>
      </template>
    </el-dialog>

    <!-- 导入用途确认信息弹窗 -->
    <el-dialog v-model="usageVisible" title="导入《用途确认信息》" width="880px" destroy-on-close>
      <el-form inline style="margin-bottom: 10px;">
        <el-form-item label="确认会计期间">
          <el-date-picker v-model="usagePeriod" type="month" value-format="YYYY-MM" :clearable="false" style="width: 140px;" />
        </el-form-item>
      </el-form>
      <el-upload drag :auto-upload="false" :limit="1" accept=".xlsx,.xls" :on-change="(f: UploadFile) => { usageFile = f.raw ?? null; usagePreview = null; }">
        <div style="padding: 10px 0;">
          <div style="font-weight: 600; color: #1E3A5F;">拖拽或选择电子税务局下载的《用途确认信息.xlsx》</div>
        </div>
      </el-upload>
      <div style="margin-top: 10px;">
        <el-button type="primary" :loading="previewingUsage" :disabled="!usageFile" @click="runPreviewUsage">读取并预览抵扣清单</el-button>
      </div>
      <div v-if="usagePreview" style="margin-top: 12px;">
        <el-alert :type="usagePreview.abnormalCount > 0 ? 'warning' : 'success'" :closable="false" show-icon style="margin-bottom: 10px;">
          <template #title>
            正常抵扣 {{ usagePreview.totalCount }} 票（税额 ¥ {{ fmtAmt(usagePreview.deductTaxTotal) }}）·
            异常发票提示 {{ usagePreview.abnormalCount }} 票 · 联动报销拆税 {{ usagePreview.reimbSplitCount }} 票 ·
            往期补勾 {{ usagePreview.pastPeriodCount }} 票
          </template>
        </el-alert>
      </div>
      <template #footer>
        <el-button @click="usageVisible = false">取消</el-button>
        <el-button type="primary" :loading="confirmingUsage" :disabled="!usagePreview" @click="confirmUsage">确认导入并生成凭证草稿</el-button>
      </template>
    </el-dialog>

    <!-- 批量导入原件弹窗 -->
    <el-dialog v-model="origUploadVisible" title="批量导入发票原件（PDF / OFD / XML / 图片）" width="600px" destroy-on-close>
      <el-upload
        drag
        multiple
        :auto-upload="false"
        :limit="30"
        accept=".pdf,.ofd,.xml,.png,.jpg,.jpeg"
        :on-change="(_f: UploadFile, list: UploadFile[]) => { origFiles = list.map((x) => x.raw).filter(Boolean) as File[]; }"
        :on-remove="(_f: UploadFile, list: UploadFile[]) => { origFiles = list.map((x) => x.raw).filter(Boolean) as File[]; }"
      >
        <div style="padding: 10px 0;">
          <div style="font-weight: 600; color: #1E3A5F;">拖拽上传最多 30 份发票原件</div>
          <div style="font-size: 12px; color: #64748B; margin-top: 4px;">系统自动识别重复上传的文件，并提取 20 位数电发票号码核对是否漏传</div>
        </div>
      </el-upload>
      <template #footer>
        <el-button @click="origUploadVisible = false">取消</el-button>
        <el-button type="primary" :loading="uploadingOrigs" :disabled="origFiles.length === 0" @click="submitOriginals">开始导入（{{ origFiles.length }} 份）</el-button>
      </template>
    </el-dialog>

    <!-- 导入退税勾选确认表弹窗 -->
    <el-dialog v-model="refundConfirmVisible" title="导入《出口退税用途确认发票明细》" width="680px" destroy-on-close>
      <el-upload drag :auto-upload="false" :limit="1" accept=".xlsx,.xls" :on-change="(f: UploadFile) => { refundConfirmFile = f.raw ?? null; refundConfirmPreview = null; }">
        <div style="padding: 10px 0; font-weight: 600; color: #1E3A5F;">上传含「专票类」与「缴款书类」的退税勾选确认明细</div>
      </el-upload>
      <div style="margin-top: 10px;">
        <el-button type="primary" :loading="previewingRefundConfirm" :disabled="!refundConfirmFile" @click="runPreviewRefundConfirm">读取预览</el-button>
      </div>
      <div v-if="refundConfirmPreview" style="margin-top: 12px;">
        <el-alert type="warning" :closable="false" show-icon style="margin-bottom: 10px;">
          <template #title>
            因该原表不含企业抬头，请核对当前主体无误后再指定确认月份。专票 {{ refundConfirmPreview.specialCount }} 份、缴款书 {{ refundConfirmPreview.customsCount }} 份、合计税额 ¥ {{ fmtAmt(refundConfirmPreview.totalTax) }}。
          </template>
        </el-alert>
        <el-form inline>
          <el-form-item label="确认退税所属期" required>
            <el-date-picker v-model="refundConfirmPeriod" type="month" value-format="YYYY-MM" :clearable="false" style="width: 150px;" />
          </el-form-item>
        </el-form>
      </div>
      <template #footer>
        <el-button @click="refundConfirmVisible = false">取消</el-button>
        <el-button type="primary" :loading="confirmingRefundSheet" :disabled="!refundConfirmPreview" @click="submitRefundConfirmSheet">确认导入并排除进项抵扣</el-button>
      </template>
    </el-dialog>

    <!-- 导入核准退税申报表弹窗 -->
    <el-dialog v-model="filingDialogVisible" title="导入核准退税申报表（进货与出口明细）" width="600px" destroy-on-close>
      <el-upload
        drag
        multiple
        :auto-upload="false"
        :limit="2"
        accept=".xlsx,.xls"
        :on-change="(_f: UploadFile, list: UploadFile[]) => { filingFiles = list.map((x) => x.raw).filter(Boolean) as File[]; }"
        :on-remove="(_f: UploadFile, list: UploadFile[]) => { filingFiles = list.map((x) => x.raw).filter(Boolean) as File[]; }"
      >
        <div style="padding: 10px 0;">
          <div style="font-weight: 600; color: #1E3A5F;">请同时上传《进货明细申报表》与《出口明细申报表》两份文件</div>
          <div style="font-size: 12px; color: #64748B; margin-top: 4px;">系统自动按申报年月与批次分组，并与取得表按数电号汇总比对尾差</div>
        </div>
      </el-upload>
      <template #footer>
        <el-button @click="filingDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="importingFiling" :disabled="filingFiles.length !== 2" @click="submitFilingPair">导入并比对尾差</el-button>
      </template>
    </el-dialog>

    <!-- 核销出口退税到账流水弹窗 -->
    <el-dialog v-model="matchCashVisible" title="核销出口退税到账流水" width="620px" destroy-on-close>
      <div v-if="matchingBatch" style="font-size: 13px; color: #334155; margin-bottom: 12px;">
        申报批次：<b>{{ matchingBatch.filing_period }} 第 {{ matchingBatch.batch_no }} 批</b> ·
        核准可退 ¥ {{ fmtAmt(matchingBatch.refundable_total) }} ·
        取得表税额尾差 ¥ {{ fmtAmt(matchingBatch.diff_cost_total) }}
      </div>
      <el-form label-width="115px">
        <el-form-item label="选择退库流水" required>
          <el-select v-model="selectedRefundStmtId" filterable style="width: 100%;" placeholder="请选择未核销的国库退库流入流水">
            <el-option
              v-for="s in refundStmts"
              :key="s.id"
              :label="`${s.tx_date} · ${s.bank_name} · +¥ ${fmtAmt(s.amount)}（${s.summary || '退库'}）`"
              :value="s.id"
            />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="matchCashVisible = false">取消</el-button>
        <el-button type="primary" :loading="matchingCash" :disabled="!selectedRefundStmtId" @click="submitMatchCash">确认核销并生成凭证</el-button>
      </template>
    </el-dialog>

    <PaperVoucherDialog v-model="paperVisible" :voucher-id="paperVoucherId" @changed="reloadActive" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage, type UploadFile } from 'element-plus';
import {
  FIN_DEDUCT_CLASS_LABEL,
  FIN_ORIG_SOURCE_LABEL,
  FIN_REFUND_BATCH_STATUS_LABEL,
  FIN_USAGE_TYPE_LABEL,
  type FinAcquiredImportPreview,
  type FinBankStatementItem,
  type FinDeductCandidatesResult,
  type FinDeductRuleClass,
  type FinInvoiceUsageType,
  type FinOriginalCheckResult,
  type FinOriginalSourceType,
  type FinRefundBatchStatus,
  type FinRefundConfirmPreview,
  type FinRefundFilingBatchItem,
  type FinTaxInvoiceItem,
  type FinUsageConfirmPreview,
  type FinVatTickBatchItem,
  type FinYearEndAccrualPreview,
} from '@i9/types';
import { financeBankApi, financeRefundApi, financeTaxInvoiceApi } from '@/api/finance';
import { resolveFinancePeriod } from '@/utils/financePeriod';
import FinanceKpiGrid from './components/FinanceKpiGrid.vue';
import PaperVoucherDialog from './components/PaperVoucherDialog.vue';

type TabKey = 'deduct' | 'usage' | 'originals' | 'refund';

const route = useRoute();
const tabs: Array<{ key: TabKey; label: string }> = [
  { key: 'deduct', label: '取得发票与抵扣勾选' },
  { key: 'usage', label: '用途确认导入与拆税' },
  { key: 'originals', label: '数电发票原件核对' },
  { key: 'refund', label: '出口退税与年末暂估' },
];
const initialTab = (['deduct', 'usage', 'originals', 'refund'].includes(String(route.query.tab))
  ? String(route.query.tab)
  : 'deduct') as TabKey;

const activeTab = ref<TabKey>(initialTab);
const period = ref(resolveFinancePeriod(route.query.period));
const loading = ref(false);
const showRules = ref(false);

const candidates = ref<FinDeductCandidatesResult | null>(null);
const batches = ref<FinVatTickBatchItem[]>([]);
const origData = ref<FinOriginalCheckResult | null>(null);
const refundBatches = ref<FinRefundFilingBatchItem[]>([]);
const yearEndData = ref<FinYearEndAccrualPreview | null>(null);
const accrualYear = ref(String(new Date().getFullYear()));
const ruleFilter = ref<number>(-1);
const origSubTab = ref<'missing' | 'archive'>('missing');

const kpiItems = computed(() => [
  { label: '本期候选抵扣票数', value: `${candidates.value?.items.length ?? 0} 张`, sub: `拟勾选「是」${candidates.value?.tickYesCount ?? 0} 张`, tone: 'default' as const },
  { label: '本期拟抵扣税额', value: `¥ ${fmtAmt(candidates.value?.tickYesTax ?? 0)}`, sub: `${period.value} 当期拟抵扣税额`, tone: 'ok' as const },
  { label: '数电原件漏传预警', value: `${origData.value?.missingDigitalCount ?? 0} 张`, sub: '仅检查有 20 位数电号票据', tone: (origData.value?.missingDigitalCount ?? 0) > 0 ? 'rust' as const : 'ok' as const },
  { label: '退税待核销批次', value: `${refundBatches.value.filter((b) => b.status !== 'MATCHED').length} 批`, sub: '到账冲减 222102 待抵扣进项税', tone: 'warn' as const },
]);

const rulePills = computed(() => [
  { label: '全部候选', value: -1, count: candidates.value?.items.length ?? 0 },
  { label: '第一类·报销付款月', value: 1, count: candidates.value?.class1Count ?? 0 },
  { label: '第二类·银行流水', value: 2, count: candidates.value?.class2Count ?? 0 },
  { label: '第三类·系统供应商', value: 3, count: candidates.value?.class3Count ?? 0 },
  { label: '未命中·留待后期', value: 0, count: candidates.value?.class0Count ?? 0 },
]);

const filteredCandidates = computed(() => {
  const list = candidates.value?.items ?? [];
  if (ruleFilter.value === -1) return list;
  return list.filter((i) => i.deduct_rule_class === ruleFilter.value);
});

function fmtAmt(v: number | null | undefined): string {
  return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function ruleTagType(rc: number): 'success' | 'warning' | 'info' | 'primary' {
  if (rc === 1) return 'success';
  if (rc === 2) return 'primary';
  if (rc === 3) return 'warning';
  return 'info';
}

function syncUrlTab(tab: TabKey) {
  const url = new URL(window.location.href);
  url.searchParams.set('tab', tab);
  window.history.replaceState(window.history.state, '', url.pathname + url.search);
}
function switchTab(tab: TabKey) {
  activeTab.value = tab;
  syncUrlTab(tab);
  reloadActive();
}

async function reloadActive() {
  loading.value = true;
  try {
    const tasks: Promise<any>[] = [
      financeTaxInvoiceApi.deductCandidates(period.value).then((r) => { candidates.value = r; }),
      financeTaxInvoiceApi.originalCheck().then((r) => { origData.value = r; }),
      financeRefundApi.listBatches().then((r) => { refundBatches.value = r; }),
    ];
    if (activeTab.value === 'usage') {
      tasks.push(financeTaxInvoiceApi.listBatches(period.value).then((r) => { batches.value = r; }));
    }
    if (activeTab.value === 'refund') {
      tasks.push(financeRefundApi.yearEndPreview(accrualYear.value).then((r) => { yearEndData.value = r; }));
    }
    await Promise.all(tasks);
  } finally {
    loading.value = false;
  }
}

async function toggleOneTick(row: FinTaxInvoiceItem, flag: 0 | 1) {
  await financeTaxInvoiceApi.toggleTick([row.id], flag);
  row.deduct_tick_flag = flag;
  if (candidates.value) {
    const yes = candidates.value.items.filter((i) => i.deduct_tick_flag === 1);
    candidates.value.tickYesCount = yes.length;
    candidates.value.tickYesTax = Math.round(yes.reduce((s, i) => s + i.effective_tax_amount, 0) * 100) / 100;
  }
}

const batchTicking = ref(false);
async function batchSetTick(flag: 0 | 1) {
  const targetIds = filteredCandidates.value.map((i) => i.id);
  if (targetIds.length === 0) return;
  batchTicking.value = true;
  try {
    const res = await financeTaxInvoiceApi.toggleTick(targetIds, flag);
    ElMessage.success(`已将 ${res.updatedCount} 张发票勾选标记更新为「${flag === 1 ? '是' : '否'}」`);
    candidates.value = await financeTaxInvoiceApi.deductCandidates(period.value);
  } catch (e: any) {
    ElMessage.error(e?.message || '批量更新勾选状态失败');
  } finally {
    batchTicking.value = false;
  }
}

const exportingTick = ref(false);
async function exportTickXlsx() {
  exportingTick.value = true;
  try {
    const { blob, filename } = await financeTaxInvoiceApi.exportDeductTickXlsx(period.value);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    ElMessage.success(`已导出 ${filename}`);
  } catch (e: any) {
    ElMessage.error(e?.message || '导出 22 列抵扣勾选表失败');
  } finally {
    exportingTick.value = false;
  }
}

// 取得表导入
const acquiredVisible = ref(false);
const acquiredFile = ref<File | null>(null);
const acquiredPreview = ref<FinAcquiredImportPreview | null>(null);
const previewingAcq = ref(false);
const confirmingAcq = ref(false);

function openAcquiredDialog() {
  acquiredFile.value = null;
  acquiredPreview.value = null;
  acquiredVisible.value = true;
}
async function runPreviewAcquired() {
  if (!acquiredFile.value) return;
  previewingAcq.value = true;
  try {
    acquiredPreview.value = await financeTaxInvoiceApi.previewAcquired(acquiredFile.value);
  } finally {
    previewingAcq.value = false;
  }
}
async function confirmAcquired() {
  if (!acquiredPreview.value) return;
  confirmingAcq.value = true;
  try {
    const res = await financeTaxInvoiceApi.confirmAcquired(acquiredPreview.value.filename, acquiredPreview.value.rows);
    ElMessage.success(`已导入新增 ${res.insertedCount} 张、变更更新 ${res.updatedCount} 张、重复跳过 ${res.skippedDuplicateCount} 张、复用门户原件 ${res.portalOrigReusedCount} 份`);
    acquiredVisible.value = false;
    await reloadActive();
  } finally {
    confirmingAcq.value = false;
  }
}

// 用途确认导入
const usageVisible = ref(false);
const usagePeriod = ref(period.value);
const usageFile = ref<File | null>(null);
const usagePreview = ref<FinUsageConfirmPreview | null>(null);
const previewingUsage = ref(false);
const confirmingUsage = ref(false);

function openUsageDialog() {
  usagePeriod.value = period.value;
  usageFile.value = null;
  usagePreview.value = null;
  usageVisible.value = true;
}
async function runPreviewUsage() {
  if (!usageFile.value) return;
  previewingUsage.value = true;
  try {
    usagePreview.value = await financeTaxInvoiceApi.previewUsageConfirm(usageFile.value, usagePeriod.value);
    if (usagePreview.value.detectedPeriod) usagePeriod.value = usagePreview.value.detectedPeriod;
  } finally {
    previewingUsage.value = false;
  }
}
async function confirmUsage() {
  if (!usagePreview.value) return;
  confirmingUsage.value = true;
  try {
    const res = await financeTaxInvoiceApi.confirmUsageImport(
      usagePeriod.value,
      usagePreview.value.filename,
      usagePreview.value.rows,
      usagePreview.value.abnormalRows,
    );
    ElMessage.success(`已导入 ${res.confirmedCount} 票，拆分报销进项税 ${res.reimbSplitCount} 票，发现异常发票 ${res.abnormalCount} 票`);
    usageVisible.value = false;
    await reloadActive();
    if (res.voucher050Id) openVoucher(res.voucher050Id);
  } finally {
    confirmingUsage.value = false;
  }
}

// 原件管理
const origUploadVisible = ref(false);
const origFiles = ref<File[]>([]);
const uploadingOrigs = ref(false);
const syncingPortal = ref(false);

async function submitOriginals() {
  uploadingOrigs.value = true;
  try {
    const res = await financeTaxInvoiceApi.importOriginals(origFiles.value);
    ElMessage.success(`已归档 ${res.uploadedCount} 份原件，识别数电票号 ${res.recognizedDigitalCount} 份，跳过重复 ${res.skippedDuplicateCount} 份`);
    origUploadVisible.value = false;
    origFiles.value = [];
    await reloadActive();
  } finally {
    uploadingOrigs.value = false;
  }
}
async function syncPortalOriginals() {
  syncingPortal.value = true;
  try {
    const res = await financeTaxInvoiceApi.syncPortalOriginals();
    ElMessage.success(`已从供应商门户同步复用 ${res.syncedCount} 份发票原件`);
    await reloadActive();
  } finally {
    syncingPortal.value = false;
  }
}

// 退税确认表 & 多批次申报 & 核销退库
const refundConfirmVisible = ref(false);
const refundConfirmFile = ref<File | null>(null);
const refundConfirmPreview = ref<FinRefundConfirmPreview | null>(null);
const refundConfirmPeriod = ref(period.value);
const previewingRefundConfirm = ref(false);
const confirmingRefundSheet = ref(false);

function openRefundConfirmDialog() {
  refundConfirmFile.value = null;
  refundConfirmPreview.value = null;
  refundConfirmPeriod.value = period.value;
  refundConfirmVisible.value = true;
}
async function runPreviewRefundConfirm() {
  if (!refundConfirmFile.value) return;
  previewingRefundConfirm.value = true;
  try {
    refundConfirmPreview.value = await financeRefundApi.previewConfirmSheet(refundConfirmFile.value);
    if (refundConfirmPreview.value.detectedPeriod) refundConfirmPeriod.value = refundConfirmPreview.value.detectedPeriod;
  } finally {
    previewingRefundConfirm.value = false;
  }
}
async function submitRefundConfirmSheet() {
  if (!refundConfirmPreview.value) return;
  confirmingRefundSheet.value = true;
  try {
    const res = await financeRefundApi.confirmSheet(refundConfirmPeriod.value, refundConfirmPreview.value.filename, refundConfirmPreview.value.rows);
    ElMessage.success(`已确认退税用途：更新 ${res.updatedCount} 票，新增 ${res.createdCount} 票`);
    refundConfirmVisible.value = false;
    await reloadActive();
  } finally {
    confirmingRefundSheet.value = false;
  }
}

const filingDialogVisible = ref(false);
const filingFiles = ref<File[]>([]);
const importingFiling = ref(false);

async function submitFilingPair() {
  importingFiling.value = true;
  try {
    const list = await financeRefundApi.importFilingPair(filingFiles.value);
    ElMessage.success(`已导入并比对 ${list.length} 个核准退税批次`);
    filingDialogVisible.value = false;
    filingFiles.value = [];
    await reloadActive();
  } finally {
    importingFiling.value = false;
  }
}

const matchCashVisible = ref(false);
const matchingBatch = ref<FinRefundFilingBatchItem | null>(null);
const refundStmts = ref<FinBankStatementItem[]>([]);
const selectedRefundStmtId = ref<number | null>(null);
const matchingCash = ref(false);

async function openMatchCashDialog(batch: FinRefundFilingBatchItem) {
  matchingBatch.value = batch;
  selectedRefundStmtId.value = null;
  matchCashVisible.value = true;
  const res = await financeBankApi.listStatements({ bizKind: 'TAX_REFUND', matchStatus: 'UNMATCHED', size: 100 });
  refundStmts.value = res.items.filter((i) => i.direction === 'IN');
}
async function submitMatchCash() {
  if (!matchingBatch.value || !selectedRefundStmtId.value) return;
  matchingCash.value = true;
  try {
    const vch = await financeRefundApi.matchBatchCash(matchingBatch.value.id, selectedRefundStmtId.value);
    ElMessage.success(`已生成出口退税到账凭证 ${vch.voucher_word}-${String(vch.voucher_no).padStart(3, '0')}`);
    matchCashVisible.value = false;
    await reloadActive();
  } finally {
    matchingCash.value = false;
  }
}

const creatingAccrual = ref(false);
async function loadYearEnd() {
  yearEndData.value = await financeRefundApi.yearEndPreview(accrualYear.value);
}
async function submitYearEndAccrual() {
  creatingAccrual.value = true;
  try {
    const vch = await financeRefundApi.createYearEndAccrual(accrualYear.value);
    ElMessage.success(`已生成年末暂估凭证草稿 ${vch.voucher_word}-${String(vch.voucher_no).padStart(3, '0')}`);
    await loadYearEnd();
    openVoucher(vch.id);
  } finally {
    creatingAccrual.value = false;
  }
}

// 纸质凭证弹窗
const paperVisible = ref(false);
const paperVoucherId = ref<number | null>(null);
function openVoucher(id: number) {
  paperVoucherId.value = id;
  paperVisible.value = true;
}

onMounted(reloadActive);
</script>
