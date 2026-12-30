<template>
  <div class="fin-page">
    <!-- 顶部标题与核心操作 -->
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>银行流水与出纳协作</h1>
        <span class="fin-head-sub">多银行对账单统一导入、业务自动分类、出纳协作核对与凭证生成</span>
      </div>
      <div class="fin-head-actions">
        <el-date-picker
          v-model="period"
          type="month"
          value-format="YYYY-MM"
          :clearable="false"
          style="width: 140px;"
          @change="reloadAll"
        />
        <el-button
          v-if="canFinance"
          :disabled="selectedPushableIds.length === 0"
          @click="batchDispatch"
        >
          批量推送出纳（{{ selectedPushableIds.length }}）
        </el-button>
        <el-button @click="router.push({ path: '/finance/ledger', query: { tab: 'banks', period } })">
          银行分户明细账
        </el-button>
        <el-button v-if="canFinance" type="primary" @click="openImportDialog">
          导入银行对账单
        </el-button>
      </div>
    </div>

    <!-- 可点击银行账户卡片筛选墙 -->
    <div class="fin-panel">
      <div class="fin-panel-hd">
        <div class="fin-panel-title">
          <span>银行账户概览</span>
          <el-tag size="small" type="info">{{ data.bankStats.length }} 户</el-tag>
        </div>
        <div style="display: flex; gap: 8px; align-items: center;">
          <el-button
            size="small"
            :type="filterBankId === null ? 'primary' : 'default'"
            :plain="filterBankId !== null"
            @click="selectBankFilter(null)"
          >
            全部账户
          </el-button>
        </div>
      </div>
      <div class="fin-panel-body">
        <div class="fin-bank-grid">
          <div
            v-for="bk in data.bankStats"
            :key="bk.id"
            class="fin-bank-card is-filter"
            :class="{
              'is-fx': bk.currency !== 'CNY',
              'is-selected': filterBankId === bk.id,
            }"
            @click="selectBankFilter(filterBankId === bk.id ? null : bk.id)"
          >
            <div class="fin-bank-top">
              <div>
                <div class="fin-bank-name">{{ bk.bank_name }}</div>
                <div class="fin-bank-code">{{ bk.account_code }} · {{ FIN_BANK_FORMAT_LABEL[bk.parser_format] }}</div>
              </div>
              <el-tag size="small" :type="bk.currency === 'CNY' ? 'info' : 'warning'">
                {{ bk.currency }}
              </el-tag>
            </div>
            <div class="fin-bank-bal">
              <span v-if="bk.currency === 'CNY'">¥ {{ fmtAmt(bk.current_cny) }}</span>
              <span v-else>{{ bk.currency }} {{ fmtAmt(bk.current_orig) }}</span>
            </div>
            <div v-if="bk.currency !== 'CNY'" style="font-size: 12px; color: #7C664A;" class="fin-num">
              折合人民币约 ¥ {{ fmtAmt(bk.current_cny) }}
            </div>
            <div class="fin-bank-meta">
              <span>本期 {{ bk.statement_count }} 笔</span>
              <span :style="{ color: bk.unmatched_count > 0 ? '#A64F1B' : '#196B5B', fontWeight: 600 }">
                {{ bk.unmatched_count > 0 ? `待核销 ${bk.unmatched_count} 笔` : '全部已核销' }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 对账完成度进度条 -->
    <div class="fin-progress-strip">
      <div class="fin-progress-head">
        <div>
          <b>对账完成进度</b>
          <span style="margin-left: 10px; color: #64748B;">
            共 {{ data.summary.totalCount }} 笔 · 已核销 {{ data.summary.matchedCount }} 笔 ·
            待核销 {{ data.summary.unmatchedCount }} 笔 · 已推送出纳 {{ data.summary.pushedCount }} 笔
            <span v-if="data.summary.returnedCount > 0" style="color: #A63A2B;">
              · 出纳退回 {{ data.summary.returnedCount }} 笔
            </span>
          </span>
        </div>
        <b class="fin-num">{{ progressPercent }}%</b>
      </div>
      <div class="fin-progress-track">
        <div class="fin-progress-fill is-done" :style="{ width: pct(data.summary.matchedCount) + '%' }" />
        <div class="fin-progress-fill is-push" :style="{ width: pct(data.summary.pushedCount) + '%' }" />
        <div class="fin-progress-fill is-ret" :style="{ width: pct(data.summary.returnedCount) + '%' }" />
      </div>
    </div>

    <!-- 流水列表与筛选 -->
    <div class="fin-panel">
      <div class="fin-panel-body">
        <div class="fin-filter-bar">
          <div class="fin-filter-group">
            <button
              v-for="pill in bizPills"
              :key="pill.value"
              type="button"
              class="fin-pill"
              :class="{ active: filterBizKind === pill.value }"
              @click="filterBizKind = pill.value; page = 1; loadStatements()"
            >
              {{ pill.label }}
            </button>
          </div>
          <div class="fin-filter-group">
            <el-select v-model="filterDispatch" placeholder="推送状态" clearable style="width: 130px;" @change="page = 1; loadStatements()">
              <el-option v-for="(label, val) in FIN_BANK_DISPATCH_LABEL" :key="val" :label="label" :value="val" />
            </el-select>
            <el-select v-model="filterMatch" placeholder="核销状态" clearable style="width: 115px;" @change="page = 1; loadStatements()">
              <el-option v-for="(label, val) in FIN_BANK_MATCH_LABEL" :key="val" :label="label" :value="val" />
            </el-select>
            <el-input
              v-model="keyword"
              placeholder="对方户名 / 摘要 / 流水号"
              clearable
              style="width: 210px;"
              @keyup.enter="page = 1; loadStatements()"
              @clear="page = 1; loadStatements()"
            />
            <el-button @click="page = 1; loadStatements()">查询</el-button>
          </div>
        </div>

        <el-table
          v-loading="loading"
          :data="data.items"
          border
          stripe
          style="width: 100%;"
          empty-text="当前筛选条件下暂无银行流水，可点击右上角导入银行对账单"
          @selection-change="onSelectionChange"
        >
          <el-table-column type="selection" width="44" :selectable="canSelectForPush" />
          <el-table-column prop="tx_date" label="交易日期" width="108" align="center" />
          <el-table-column label="所属账户" min-width="155">
            <template #default="{ row }">
              <div style="font-weight: 600; color: #152A45;">{{ row.bank_name }}</div>
              <div class="fin-mono" style="font-size: 11.5px; color: #64748B;">{{ row.bank_account_code }} · {{ row.currency }}</div>
            </template>
          </el-table-column>
          <el-table-column label="收支金额" width="150" align="right">
            <template #default="{ row }">
              <span :class="row.direction === 'IN' ? 'fin-amt-in' : 'fin-amt-out'">
                {{ row.direction === 'IN' ? '+' : '-' }}{{ fmtAmt(row.amount) }}
              </span>
              <div v-if="row.currency !== 'CNY'" style="font-size: 11.5px; color: #9A550C;">
                {{ row.currency }}
                <span v-if="row.fx_rate"> × {{ Number(row.fx_rate).toFixed(4) }}</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="业务分类" width="110" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="bizTagType(row.biz_kind)">
                {{ bizLabel(row.biz_kind) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="对方户名与摘要" min-width="230">
            <template #default="{ row }">
              <div style="font-weight: 600; color: #1F2937;">{{ row.counterparty_name || '—' }}</div>
              <div style="font-size: 12px; color: #64748B; margin-top: 2px;">{{ row.summary || '无摘要说明' }}</div>
            </template>
          </el-table-column>
          <el-table-column label="协作与核销状态" width="136" align="center">
            <template #default="{ row }">
              <div style="display: flex; flex-direction: column; gap: 4px; align-items: center;">
                <el-tag size="small" :type="dispatchTagType(row.dispatch_status)">
                  {{ FIN_BANK_DISPATCH_LABEL[row.dispatch_status as FinBankDispatchStatus] || row.dispatch_status }}
                </el-tag>
                <el-tag size="small" effect="plain" :type="row.match_status === 'MATCHED' ? 'success' : 'info'">
                  {{ FIN_BANK_MATCH_LABEL[row.match_status as FinBankMatchStatus] || row.match_status }}
                </el-tag>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="关联凭证" width="110" align="center">
            <template #default="{ row }">
              <el-button
                v-if="row.voucher_id"
                link
                type="primary"
                class="fin-mono"
                @click="openVoucher(row.voucher_id)"
              >
                {{ row.voucher_word }}-{{ String(row.voucher_no).padStart(3, '0') }}
              </el-button>
              <span v-else style="color: #94A3B8;">—</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="210" fixed="right" align="center">
            <template #default="{ row }">
              <el-button
                v-if="canFinance && row.match_status !== 'MATCHED'"
                link
                type="primary"
                size="small"
                @click="openMatchDialog(row)"
              >
                核销凭证
              </el-button>
              <el-button
                v-if="canFinance && row.match_status !== 'MATCHED' && row.dispatch_status !== 'PUSHED'"
                link
                type="warning"
                size="small"
                @click="singleDispatch(row)"
              >
                推送出纳
              </el-button>
              <el-button
                v-if="row.match_status !== 'MATCHED' && row.dispatch_status !== 'RETURNED'"
                link
                type="danger"
                size="small"
                @click="openReturnDialog(row)"
              >
                退回
              </el-button>
              <el-button
                v-if="canFinance && row.match_status === 'MATCHED' && row.voucher_status === 'DRAFT'"
                link
                type="danger"
                size="small"
                @click="handleUnmatch(row)"
              >
                撤销
              </el-button>
              <el-button link size="small" @click="openLogs(row)">日志</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div style="display: flex; justify-content: flex-end; margin-top: 14px;">
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="size"
            :total="data.total"
            :page-sizes="[20, 50, 100]"
            layout="total, sizes, prev, pager, next"
            @current-change="loadStatements"
            @size-change="page = 1; loadStatements()"
          />
        </div>
      </div>
    </div>

    <!-- 底部独立业务规则说明区 -->
    <div class="fin-rules-divider">业务规则与核算口径说明</div>
    <div class="fin-rules-zone">
      <div class="fin-rules-hd" @click="showRules = !showRules">
        <h2>银行流水导入、协作退回与退税同步说明</h2>
        <span style="font-size: 12.5px; color: #64748B;">{{ showRules ? '收起说明' : '展开说明' }}</span>
      </div>
      <div v-show="showRules" class="fin-rules-grid">
        <div class="fin-rule-card">
          <h3>多银行对账单自动识别与去重</h3>
          <p>支持南京银行、民生银行、宁波银行及通用标准 .xlsx、.xls、.csv 网银对账单自动识别。同一银行账户按流水号、收支方向与金额联合去重，重复导入不会产生冗余记录。</p>
        </div>
        <div class="fin-rule-card ok">
          <h3>国库退税流水自动同步</h3>
          <p>流入流水识别为国库出口退税后，确认入库时自动同步至出口退税核销台账并建立关联，无需在退税页面重复导入。</p>
        </div>
        <div class="fin-rule-card">
          <h3>外币收汇汇率与手续费核算</h3>
          <p>外币账户核销须填写大于零的结汇汇率或人工确认汇率。出口收汇存在扣付银行手续费时，可同步录入外币手续费金额，系统自动生成借记银行存款净额、借记「660303 手续费」、贷记「112202 外销应收」的凭证。</p>
        </div>
      </div>
    </div>

    <!-- 导入银行对账单弹窗 -->
    <el-dialog v-model="importVisible" title="导入银行对账单" width="940px" destroy-on-close>
      <el-form label-width="110px" inline style="margin-bottom: 12px;">
        <el-form-item label="目标银行账户" required>
          <el-select v-model="importBankId" placeholder="请选择银行账户" style="width: 260px;">
            <el-option
              v-for="bk in data.bankStats"
              :key="bk.id"
              :label="`${bk.account_code} · ${bk.bank_name}（${bk.currency}）`"
              :value="bk.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="识别格式">
          <el-select v-model="importFormat" style="width: 170px;">
            <el-option label="自动识别格式" value="AUTO" />
            <el-option label="南京银行格式" value="NJCB" />
            <el-option label="民生银行格式" value="CMBC" />
            <el-option label="宁波银行格式" value="NBCB" />
            <el-option label="通用标准格式" value="GENERIC" />
          </el-select>
        </el-form-item>
      </el-form>

      <el-upload
        drag
        :auto-upload="false"
        :limit="1"
        accept=".xlsx,.xls,.csv"
        :on-change="onImportFileChange"
        :on-remove="() => { importFile = null; importPreview = null; }"
      >
        <div style="padding: 12px 0;">
          <div style="font-size: 14px; font-weight: 600; color: #1E3A5F;">拖拽或点击选择网银导出的 .xlsx / .xls / .csv 文件</div>
          <div style="font-size: 12px; color: #64748B; margin-top: 4px;">系统自动读取表头并标注重复流水与国库退税流水，确认后方可入库</div>
        </div>
      </el-upload>

      <div style="margin-top: 10px;">
        <el-button type="primary" :loading="previewing" :disabled="!importFile || !importBankId" @click="runPreview">
          读取并预览明细
        </el-button>
      </div>

      <div v-if="importPreview" style="margin-top: 14px;">
        <el-alert
          :type="importPreview.newCount > 0 ? 'success' : 'warning'"
          :closable="false"
          show-icon
          style="margin-bottom: 10px;"
        >
          <template #title>
            识别格式：{{ FIN_BANK_FORMAT_LABEL[importPreview.detectedFormat] }} ·
            共 {{ importPreview.totalCount }} 行，新增 {{ importPreview.newCount }} 行，重复跳过 {{ importPreview.duplicateCount }} 行
            <span v-if="importPreview.taxRefundCount > 0">
              ，含国库退税流入 {{ importPreview.taxRefundCount }} 行（入库后自动同步至出口退税模块）
            </span>
          </template>
        </el-alert>

        <el-table :data="importPreview.rows.slice(0, 120)" border size="small" max-height="310">
          <el-table-column prop="txDate" label="日期" width="102" />
          <el-table-column label="收支金额" width="120" align="right">
            <template #default="{ row }">
              <span :class="row.direction === 'IN' ? 'fin-amt-in' : 'fin-amt-out'">
                {{ row.direction === 'IN' ? '+' : '-' }}{{ fmtAmt(row.amount) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="识别分类" width="100" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="bizTagType(row.bizKind)">{{ bizLabel(row.bizKind) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="counterpartyName" label="对方户名" min-width="150" show-overflow-tooltip />
          <el-table-column prop="summary" label="摘要" min-width="170" show-overflow-tooltip />
          <el-table-column label="校验" width="90" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="row.isDuplicate ? 'info' : 'success'">
                {{ row.isDuplicate ? '重复跳过' : '待导入' }}
              </el-tag>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="importPreview.rows.length > 120" style="font-size: 12px; color: #64748B; margin-top: 6px;">
          预览区展示前 120 行，确认导入时将写入全部 {{ importPreview.newCount }} 行非重复记录。
        </div>
      </div>

      <template #footer>
        <el-button @click="importVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="confirmingImport"
          :disabled="!importPreview || importPreview.newCount === 0"
          @click="confirmImport"
        >
          确认导入（{{ importPreview?.newCount ?? 0 }} 笔）
        </el-button>
      </template>
    </el-dialog>

    <!-- 核销生成凭证弹窗 -->
    <el-dialog v-model="matchVisible" title="核销银行流水并生成草稿凭证" width="640px" destroy-on-close>
      <div v-if="matchingRow" style="margin-bottom: 14px; font-size: 13px; color: #334155;">
        <b>{{ matchingRow.bank_name }}</b> · {{ matchingRow.tx_date }} ·
        <span :class="matchingRow.direction === 'IN' ? 'fin-amt-in' : 'fin-amt-out'">
          {{ matchingRow.direction === 'IN' ? '收入 +' : '支出 -' }}{{ matchingRow.currency }} {{ fmtAmt(matchingRow.amount) }}
        </span>
        <div style="color: #64748B; margin-top: 3px;">对方：{{ matchingRow.counterparty_name || '—' }} / {{ matchingRow.summary || '无摘要' }}</div>
      </div>

      <el-form label-width="115px">
        <el-form-item label="对方会计科目" required>
          <el-select v-model="matchForm.offsetAccountCode" filterable style="width: 100%;" placeholder="请选择末级会计科目">
            <el-option
              v-for="a in leafAccounts"
              :key="a.code"
              :label="`${a.code} ${a.name}${a.currency_mode !== 'CNY' ? `（${a.currency_mode}）` : ''}`"
              :value="a.code"
            />
          </el-select>
        </el-form-item>

        <el-form-item v-if="needMatchParty" label="往来单位名称" required>
          <el-select
            v-model="matchForm.counterpartyName"
            filterable
            allow-create
            default-first-option
            style="width: 100%;"
            placeholder="检索客户/供应商或直接输入单位名称"
            @change="onMatchPartySelect"
          >
            <el-option
              v-for="cp in counterparties"
              :key="`${cp.type}-${cp.id}`"
              :label="`${cp.type === 'SUPPLIER' ? '[供应商]' : cp.type === 'EMPLOYEE' ? '[员工]' : '[客户]'} ${cp.name}`"
              :value="cp.name"
            />
          </el-select>
        </el-form-item>

        <template v-if="matchingRow && matchingRow.currency !== 'CNY'">
          <el-form-item label="记账汇率" required>
            <div style="display: flex; gap: 10px; width: 100%;">
              <el-input-number v-model="matchForm.fxRate" :precision="4" :step="0.01" :min="0.0001" style="flex: 1;" />
              <el-select v-model="matchForm.fxRateSource" style="width: 150px;">
                <el-option label="结汇汇率" value="SETTLEMENT" />
                <el-option label="人工确认汇率" value="MANUAL" />
              </el-select>
            </div>
          </el-form-item>
          <el-form-item v-if="matchingRow.direction === 'IN'" label="外币手续费">
            <el-input-number v-model="matchForm.feeOrigAmount" :precision="2" :min="0" style="width: 220px;" />
            <span style="font-size: 12px; color: #64748B; margin-left: 10px;">
              在途扣费（自动计入 660303 手续费）
            </span>
          </el-form-item>
        </template>

        <el-form-item label="分录摘要">
          <el-input v-model="matchForm.summary" maxlength="160" placeholder="留空则默认沿用银行流水摘要" />
        </el-form-item>
      </el-form>

      <div v-if="matchingRow && matchForm.offsetAccountCode" class="fin-preview-box">
        <div style="font-size: 12px; font-weight: 700; color: #1E3A5F; margin-bottom: 6px;">生成凭证分录预览</div>
        <div v-for="(pl, idx) in matchPreviewLines" :key="idx" class="fin-preview-line">
          <span><b>{{ pl.dir }}</b>　{{ pl.label }}</span>
          <span class="fin-mono">¥ {{ fmtAmt(pl.amount) }}</span>
        </div>
      </div>

      <template #footer>
        <el-button @click="matchVisible = false">取消</el-button>
        <el-button type="primary" :loading="matchingSubmitting" @click="submitMatch">确认核销并生成凭证</el-button>
      </template>
    </el-dialog>

    <!-- 出纳退回弹窗 -->
    <el-dialog v-model="returnVisible" title="退回银行流水" width="460px">
      <el-form label-width="88px">
        <el-form-item label="退回原因" required>
          <el-input v-model="returnReason" type="textarea" :rows="3" maxlength="300" show-word-limit placeholder="请说明退回核对的具体原因" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="returnVisible = false">取消</el-button>
        <el-button type="danger" :loading="returning" @click="submitReturn">确认退回</el-button>
      </template>
    </el-dialog>

    <!-- 协作日志抽屉 -->
    <el-drawer v-model="logsVisible" title="银行流水协作与核销日志" size="420px">
      <div v-loading="logsLoading">
        <el-empty v-if="dispatchLogs.length === 0" description="暂无协作记录" />
        <div
          v-for="lg in dispatchLogs"
          :key="lg.id"
          class="fin-timeline-item"
          :class="{ 'is-return': lg.action === 'RETURN', 'is-match': lg.action === 'MATCH' }"
        >
          <div style="display: flex; justify-content: space-between; font-size: 12.5px; margin-bottom: 4px;">
            <b>{{ logActionLabel(lg.action) }}</b>
            <span style="color: #64748B;">{{ lg.created_at }}</span>
          </div>
          <div style="font-size: 12.5px; color: #334155;">{{ lg.remark || '—' }}</div>
          <div style="font-size: 11.5px; color: #64748B; margin-top: 3px;">操作人：{{ lg.operator_name || lg.operator_id }}</div>
        </div>
      </div>
    </el-drawer>

    <PaperVoucherDialog v-model="paperVisible" :voucher-id="paperVoucherId" @changed="loadStatements" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox, type UploadFile } from 'element-plus';
import {
  FIN_BANK_BIZ_LABEL,
  FIN_BANK_DISPATCH_LABEL,
  FIN_BANK_FORMAT_LABEL,
  FIN_BANK_MATCH_LABEL,
  UserRole,
  type FinAccountItem,
  type FinBankBizKind,
  type FinBankDispatchLogItem,
  type FinBankDispatchStatus,
  type FinBankImportPreview,
  type FinBankMatchStatus,
  type FinBankStatementItem,
  type FinBankStatementListResult,
  type FinCounterpartyOption,
  type FinCounterpartyType,
} from '@i9/types';
import { financeBankApi, financeSetupApi, financeVoucherApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { resolveFinancePeriod } from '@/utils/financePeriod';
import PaperVoucherDialog from './components/PaperVoucherDialog.vue';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const canFinance = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE));

const period = ref(resolveFinancePeriod(route.query.period));
const filterBankId = ref<number | null>(null);
const filterBizKind = ref('');
const filterDispatch = ref('');
const filterMatch = ref('');
const keyword = ref('');
const page = ref(1);
const size = ref(50);
const loading = ref(false);
const showRules = ref(false);

const data = ref<FinBankStatementListResult>({
  items: [],
  total: 0,
  page: 1,
  size: 50,
  bankStats: [],
  summary: { totalCount: 0, matchedCount: 0, unmatchedCount: 0, pushedCount: 0, returnedCount: 0 },
});

const accounts = ref<FinAccountItem[]>([]);
const counterparties = ref<FinCounterpartyOption[]>([]);
const leafAccounts = computed(() => accounts.value.filter((a) => a.is_leaf === 1 && a.enabled === 1));

const selectedRows = ref<FinBankStatementItem[]>([]);
const selectedPushableIds = computed(() =>
  selectedRows.value.filter((r) => r.match_status !== 'MATCHED' && r.dispatch_status !== 'PUSHED').map((r) => r.id),
);

const bizPills = [
  { label: '全部分类', value: '' },
  { label: '国库退税', value: 'TAX_REFUND' },
  { label: '结汇售汇', value: 'FX_SETTLE' },
  { label: '薪资代发', value: 'PAYROLL' },
  { label: '内部划转', value: 'INTERNAL_TRANSFER' },
  { label: '利息与手续费', value: 'FEE' },
];

const progressPercent = computed(() => {
  const t = data.value.summary.totalCount;
  if (!t) return 0;
  return Math.round((data.value.summary.matchedCount / t) * 100);
});

function pct(n: number): number {
  const t = data.value.summary.totalCount;
  if (!t) return 0;
  return Math.round((n / t) * 1000) / 10;
}
function fmtAmt(v: number): string {
  return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function bizLabel(k: string | null): string {
  return (k && FIN_BANK_BIZ_LABEL[k as FinBankBizKind]) || '其他';
}
function bizTagType(k: string | null): 'success' | 'warning' | 'info' | 'danger' | 'primary' {
  if (k === 'TAX_REFUND') return 'success';
  if (k === 'FX_SETTLE') return 'warning';
  if (k === 'PAYROLL') return 'danger';
  if (k === 'INTERNAL_TRANSFER' || k === 'LOAN_REPAY') return 'primary';
  return 'info';
}
function dispatchTagType(s: string): 'success' | 'warning' | 'info' | 'danger' {
  if (s === 'DONE') return 'success';
  if (s === 'PUSHED') return 'warning';
  if (s === 'RETURNED') return 'danger';
  return 'info';
}
function logActionLabel(a: string): string {
  const m: Record<string, string> = { PUSH: '推送出纳', RETURN: '出纳退回', MATCH: '核销生成凭证', UNMATCH: '撤销核销' };
  return m[a] || a;
}
function canSelectForPush(row: FinBankStatementItem): boolean {
  return row.match_status !== 'MATCHED' && row.dispatch_status !== 'PUSHED';
}
function onSelectionChange(rows: FinBankStatementItem[]) {
  selectedRows.value = rows;
}
function selectBankFilter(bankId: number | null) {
  filterBankId.value = bankId;
  page.value = 1;
  loadStatements();
}

async function loadStatements() {
  loading.value = true;
  try {
    data.value = await financeBankApi.listStatements({
      period: period.value,
      bankAccountId: filterBankId.value ?? undefined,
      bizKind: filterBizKind.value || undefined,
      dispatchStatus: filterDispatch.value || undefined,
      matchStatus: filterMatch.value || undefined,
      keyword: keyword.value || undefined,
      page: page.value,
      size: size.value,
    });
  } finally {
    loading.value = false;
  }
}

async function reloadAll() {
  page.value = 1;
  await loadStatements();
}

// 导入弹窗
const importVisible = ref(false);
const importBankId = ref<number | null>(null);
const importFormat = ref('AUTO');
const importFile = ref<File | null>(null);
const importPreview = ref<FinBankImportPreview | null>(null);
const previewing = ref(false);
const confirmingImport = ref(false);

function openImportDialog() {
  importPreview.value = null;
  importFile.value = null;
  importFormat.value = 'AUTO';
  importBankId.value = filterBankId.value ?? data.value.bankStats[0]?.id ?? null;
  importVisible.value = true;
}
function onImportFileChange(file: UploadFile) {
  importFile.value = file.raw ?? null;
  importPreview.value = null;
}
async function runPreview() {
  if (!importFile.value || !importBankId.value) return;
  previewing.value = true;
  try {
    importPreview.value = await financeBankApi.previewImport(importFile.value, importBankId.value, importFormat.value);
  } finally {
    previewing.value = false;
  }
}
async function confirmImport() {
  if (!importPreview.value || !importBankId.value) return;
  confirmingImport.value = true;
  try {
    const res = await financeBankApi.confirmImport(importBankId.value, importPreview.value.filename, importPreview.value.rows);
    const bridgeNote = res.bridgedRefundCount > 0 ? `，其中 ${res.bridgedRefundCount} 笔退税已同步至出口退税模块` : '';
    ElMessage.success(`成功导入 ${res.insertedCount} 笔流水（跳过重复 ${res.skippedDuplicateCount} 笔）${bridgeNote}`);
    importVisible.value = false;
    await loadStatements();
  } finally {
    confirmingImport.value = false;
  }
}

// 推送 / 退回
async function singleDispatch(row: FinBankStatementItem) {
  const res = await financeBankApi.dispatch([row.id]);
  ElMessage.success(`已推送 ${res.pushedCount} 笔流水至出纳`);
  await loadStatements();
}
async function batchDispatch() {
  if (selectedPushableIds.value.length === 0) return;
  const res = await financeBankApi.dispatch(selectedPushableIds.value);
  ElMessage.success(`已批量推送 ${res.pushedCount} 笔流水至出纳`);
  await loadStatements();
}

const returnVisible = ref(false);
const returnRow = ref<FinBankStatementItem | null>(null);
const returnReason = ref('');
const returning = ref(false);

function openReturnDialog(row: FinBankStatementItem) {
  returnRow.value = row;
  returnReason.value = '';
  returnVisible.value = true;
}
async function submitReturn() {
  if (!returnRow.value || !returnReason.value.trim()) {
    ElMessage.warning('请填写退回原因');
    return;
  }
  returning.value = true;
  try {
    await financeBankApi.returnStatement(returnRow.value.id, returnReason.value.trim());
    ElMessage.success('已退回该笔流水并留存原因');
    returnVisible.value = false;
    await loadStatements();
  } finally {
    returning.value = false;
  }
}

// 核销生成凭证
const matchVisible = ref(false);
const matchingRow = ref<FinBankStatementItem | null>(null);
const matchingSubmitting = ref(false);
const matchForm = reactive<{
  offsetAccountCode: string;
  summary: string;
  counterpartyType: FinCounterpartyType;
  counterpartyId: number | null;
  counterpartyName: string;
  fxRate: number;
  fxRateSource: 'SETTLEMENT' | 'MANUAL';
  feeOrigAmount: number;
}>({
  offsetAccountCode: '',
  summary: '',
  counterpartyType: 'NONE',
  counterpartyId: null,
  counterpartyName: '',
  fxRate: 7.1,
  fxRateSource: 'MANUAL',
  feeOrigAmount: 0,
});

const selectedOffsetAcct = computed(() => leafAccounts.value.find((a) => a.code === matchForm.offsetAccountCode));
const needMatchParty = computed(() => {
  const code = matchForm.offsetAccountCode;
  const aux = selectedOffsetAcct.value?.aux_type;
  return aux === 'CUSTOMER' || aux === 'SUPPLIER' || code.startsWith('1122') || code.startsWith('2202') || code.startsWith('1123');
});

const matchPreviewLines = computed(() => {
  const row = matchingRow.value;
  if (!row) return [];
  const isFx = row.currency !== 'CNY';
  const rate = isFx ? Number(matchForm.fxRate || 0) : 1;
  const bankCny = Math.round(row.amount * rate * 100) / 100;
  const feeCny = row.direction === 'IN' && isFx ? Math.round((matchForm.feeOrigAmount || 0) * rate * 100) / 100 : 0;
  const offsetLabel = `${matchForm.offsetAccountCode} ${selectedOffsetAcct.value?.name ?? ''}${matchForm.counterpartyName ? `（${matchForm.counterpartyName}）` : ''}`;
  if (row.direction === 'IN') {
    const arr = [{ dir: '借', label: `${row.bank_account_code} ${row.bank_name}`, amount: bankCny }];
    if (feeCny > 0) arr.push({ dir: '借', label: '660303 手续费', amount: feeCny });
    arr.push({ dir: '贷', label: offsetLabel, amount: Math.round((bankCny + feeCny) * 100) / 100 });
    return arr;
  }
  return [
    { dir: '借', label: offsetLabel, amount: bankCny },
    { dir: '贷', label: `${row.bank_account_code} ${row.bank_name}`, amount: bankCny },
  ];
});

function suggestOffsetCode(row: FinBankStatementItem): string {
  switch (row.biz_kind) {
    case 'TAX_REFUND': return '222102';
    case 'INTEREST': return '660301';
    case 'FEE': return '660303';
    case 'LOAN_REPAY': return '20010101';
    case 'PAYROLL': return '221101';
    default:
      if (row.currency !== 'CNY') return '112202';
      return row.direction === 'IN' ? '112201' : '220201';
  }
}

async function openMatchDialog(row: FinBankStatementItem) {
  matchingRow.value = row;
  matchForm.offsetAccountCode = suggestOffsetCode(row);
  matchForm.summary = row.summary || '';
  matchForm.counterpartyName = row.counterparty_name || '';
  matchForm.counterpartyId = null;
  matchForm.counterpartyType = matchForm.offsetAccountCode.startsWith('2202') || matchForm.offsetAccountCode.startsWith('1123')
    ? 'SUPPLIER'
    : 'CUSTOMER';
  matchForm.fxRate = row.fx_rate ?? 7.1;
  matchForm.fxRateSource = 'MANUAL';
  matchForm.feeOrigAmount = 0;
  matchVisible.value = true;
  if (accounts.value.length === 0) accounts.value = await financeSetupApi.listAccounts();
  if (counterparties.value.length === 0) counterparties.value = await financeVoucherApi.counterparties();
}

function onMatchPartySelect(name: string) {
  const hit = counterparties.value.find((c) => c.name === name);
  if (hit) {
    matchForm.counterpartyId = hit.id;
    matchForm.counterpartyType = hit.type;
  } else {
    matchForm.counterpartyId = null;
  }
}

async function submitMatch() {
  if (!matchingRow.value) return;
  if (!matchForm.offsetAccountCode) {
    ElMessage.warning('请选择对方末级会计科目');
    return;
  }
  if (needMatchParty.value && !matchForm.counterpartyName.trim()) {
    ElMessage.warning('往来科目须填写或选择往来单位名称');
    return;
  }
  matchingSubmitting.value = true;
  try {
    const vch = await financeBankApi.match(matchingRow.value.id, {
      offsetAccountCode: matchForm.offsetAccountCode,
      summary: matchForm.summary || undefined,
      counterpartyType: needMatchParty.value ? matchForm.counterpartyType : 'NONE',
      counterpartyId: needMatchParty.value ? matchForm.counterpartyId : null,
      counterpartyName: needMatchParty.value ? matchForm.counterpartyName.trim() : null,
      fxRate: matchingRow.value.currency !== 'CNY' ? matchForm.fxRate : null,
      fxRateSource: matchingRow.value.currency !== 'CNY' ? matchForm.fxRateSource : 'NONE',
      feeOrigAmount: matchingRow.value.currency !== 'CNY' && matchForm.feeOrigAmount > 0 ? matchForm.feeOrigAmount : 0,
    });
    ElMessage.success(`核销完成，已生成凭证 ${vch.voucher_word}-${String(vch.voucher_no).padStart(3, '0')}`);
    matchVisible.value = false;
    await loadStatements();
  } finally {
    matchingSubmitting.value = false;
  }
}

async function handleUnmatch(row: FinBankStatementItem) {
  try {
    await ElMessageBox.confirm('撤销后将移除关联的未记账草稿凭证，并将流水恢复为待核销状态。', '撤销核销确认', {
      confirmButtonText: '确认撤销',
      cancelButtonText: '取消',
      type: 'warning',
    });
    await financeBankApi.unmatch(row.id);
    ElMessage.success('已撤销核销');
    await loadStatements();
  } catch { /* 用户取消 */ }
}

// 日志抽屉
const logsVisible = ref(false);
const logsLoading = ref(false);
const dispatchLogs = ref<FinBankDispatchLogItem[]>([]);

async function openLogs(row: FinBankStatementItem) {
  logsVisible.value = true;
  logsLoading.value = true;
  try {
    dispatchLogs.value = await financeBankApi.logs(row.id);
  } finally {
    logsLoading.value = false;
  }
}

// 纸质凭证弹窗
const paperVisible = ref(false);
const paperVoucherId = ref<number | null>(null);
function openVoucher(id: number) {
  paperVoucherId.value = id;
  paperVisible.value = true;
}

onMounted(async () => {
  await loadStatements();
  if (canFinance.value) {
    financeSetupApi.listAccounts().then((res) => { accounts.value = res; }).catch(() => undefined);
    financeVoucherApi.counterparties().then((res) => { counterparties.value = res; }).catch(() => undefined);
  }
});
</script>
