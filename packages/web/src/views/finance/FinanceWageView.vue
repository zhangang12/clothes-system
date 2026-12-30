<template>
  <div class="fin-page">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>工资与个税（四步倒序核算）</h1>
        <span class="fin-head-sub">出纳先确认实发并核对银行记 记-006，待社保公积金扣款核平后再结算生成 记-005 与三表</span>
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
        <el-button @click="openFixedDialog">维护固定工资标准（{{ fixedRoster.length }} 人）</el-button>
      </div>
    </div>

    <!-- 四步倒序进度条横幅 -->
    <div class="fin-hero">
      <div class="fin-hero-top">
        <div>
          <div class="fin-hero-kicker"><span class="fin-hero-dot" />{{ period }} 薪酬核算进度</div>
          <h2 class="fin-hero-title">{{ statusHeadline }}</h2>
          <p class="fin-hero-desc">
            实发总额 ¥ {{ fmtAmt(run?.net_paid_total ?? 0) }} ·
            应发总额 ¥ {{ fmtAmt(run?.gross_total ?? 0) }} ·
            公司人工总成本 ¥ {{ fmtAmt(run?.total_cost ?? 0) }}
          </p>
        </div>
        <div class="fin-hero-cta">
          <el-button v-if="run?.pay_voucher_id" size="small" @click="openVoucher(run.pay_voucher_id)">
            查看记-006（{{ run.payVoucherWord }}-{{ padNo(run.payVoucherNo || 0) }}）
          </el-button>
          <el-button v-if="run?.settle_voucher_id" size="small" type="success" @click="openVoucher(run.settle_voucher_id)">
            查看记-005（{{ run.settleVoucherWord }}-{{ padNo(run.settleVoucherNo || 0) }}）
          </el-button>
        </div>
      </div>

      <div class="fin-steps" style="grid-template-columns: repeat(4, minmax(0, 1fr));">
        <div class="fin-step" :class="stepClass(1)">
          <div class="fin-step-top"><span class="fin-step-num">01</span><span>{{ stepDone(1) ? '已完成' : '待办' }}</span></div>
          <div class="fin-step-name">出纳确认实发工资表</div>
          <div class="fin-step-meta">基于固定工资表调整确认</div>
        </div>
        <div class="fin-step" :class="stepClass(2)">
          <div class="fin-step-top"><span class="fin-step-num">02</span><span>{{ stepDone(2) ? '已完成' : '待办' }}</span></div>
          <div class="fin-step-name">先按实发记账 记-006</div>
          <div class="fin-step-meta">不依赖 记-005 先行制证</div>
        </div>
        <div class="fin-step" :class="stepClass(3)">
          <div class="fin-step-top"><span class="fin-step-num">03</span><span>{{ stepDone(3) ? '已核平' : '待核' }}</span></div>
          <div class="fin-step-name">社保公积金扣款双核</div>
          <div class="fin-step-meta">含 Q-06 个税跨月拦截</div>
        </div>
        <div class="fin-step" :class="stepClass(4)">
          <div class="fin-step-top"><span class="fin-step-num">04</span><span>{{ stepDone(4) ? '已结算' : '待结算' }}</span></div>
          <div class="fin-step-name">全月结算 记-005 与三表</div>
          <div class="fin-step-meta">工资条 / 成本 / 所得表</div>
        </div>
      </div>
    </div>

    <!-- 步骤 1 & 2 工作区 -->
    <div class="fin-split-grid" v-loading="loading">
      <div class="fin-panel">
        <div class="fin-panel-hd">
          <div class="fin-panel-title">第一步 · 当月实发工资确认</div>
          <div style="display: flex; gap: 8px;">
            <el-button size="small" :disabled="lockCashier" @click="fillFromFixed">带入固定标准</el-button>
            <el-button size="small" type="primary" :loading="confirmingCashier" :disabled="lockCashier" @click="submitCashierConfirm">
              确认实发工资表
            </el-button>
          </div>
        </div>
        <div class="fin-panel-body">
          <el-table :data="cashierRows" border size="small" max-height="290" empty-text="请先维护固定工资标准或点击带入固定标准">
            <el-table-column prop="empNo" label="工号" width="90" />
            <el-table-column prop="empName" label="姓名" width="110" />
            <el-table-column label="实发工资金额（元）" min-width="160">
              <template #default="{ row }">
                <el-input-number v-model="row.netPaidAmount" :disabled="lockCashier" :precision="2" :min="0" :controls="false" size="small" style="width: 140px;" />
              </template>
            </el-table-column>
          </el-table>
        </div>
      </div>

      <div class="fin-panel">
        <div class="fin-panel-hd">
          <div class="fin-panel-title">第二步 · 核对银行代发并先记 记-006</div>
          <el-tag size="small" :type="run?.pay_voucher_id ? 'success' : 'warning'">
            {{ run?.pay_voucher_id ? '已制证' : '待核销' }}
          </el-tag>
        </div>
        <div class="fin-panel-body">
          <div style="font-size: 13px; color: #334155; margin-bottom: 10px;">
            出纳已确认实发合计：<b class="fin-num">¥ {{ fmtAmt(run?.net_paid_total ?? 0) }}</b>
          </div>
          <el-select
            v-if="canFinance && run && !run.pay_voucher_id"
            v-model="selectedPayStmtId"
            filterable
            style="width: 100%; margin-bottom: 12px;"
            placeholder="选择银行批量代发或过渡户流出流水"
          >
            <el-option
              v-for="s in outStmts"
              :key="s.id"
              :label="`${s.tx_date} · ${s.bank_name} · -¥ ${fmtAmt(s.amount)}（${s.summary || '代发'}）`"
              :value="s.id"
            />
          </el-select>
          <el-button
            v-if="canFinance && run && !run.pay_voucher_id"
            type="primary"
            :disabled="!selectedPayStmtId"
            :loading="verifyingPaid"
            @click="submitVerifyPaid"
          >
            核销代发流水并生成记-006
          </el-button>
          <div v-else-if="run?.pay_voucher_id" style="font-size: 13px; color: #196B5B;">
            已优先生成实发凭证：
            <el-button link type="primary" class="fin-mono" @click="openVoucher(run.pay_voucher_id)">
              {{ run.payVoucherWord }}-{{ padNo(run.payVoucherNo || 0) }}
            </el-button>
          </div>
          <div v-else style="font-size: 12.5px; color: #64748B;">请先完成第一步出纳实发确认。</div>
        </div>
      </div>
    </div>

    <!-- 步骤 3：社保公积金与已核定个税录入 + 银行扣款双项核对 -->
    <div v-if="canFinance && run" class="fin-panel">
      <div class="fin-panel-hd">
        <div class="fin-panel-title">第三步 · 社保、公积金与个税录入及银行扣款双项核对</div>
        <div style="display: flex; gap: 8px; align-items: center;">
          <span style="font-size: 12.5px; color: #64748B;">个税所属期：</span>
          <el-date-picker v-model="taxPeriod" type="month" value-format="YYYY-MM" :clearable="false" style="width: 125px;" />
          <el-button size="small" type="primary" :loading="savingSocial" :disabled="run.status === 'SETTLED'" @click="submitSocialFundIit">
            保存并校验 Q-06
          </el-button>
        </div>
      </div>
      <div class="fin-panel-body">
        <el-table :data="socialRows" border size="small" max-height="250" style="margin-bottom: 14px;">
          <el-table-column prop="empNo" label="工号" width="76" />
          <el-table-column prop="empName" label="姓名" width="88" />
          <el-table-column label="养老个人" width="102"><template #default="{ row }"><el-input-number v-model="row.pensionPersonal" :controls="false" :precision="2" :min="0" size="small" style="width: 84px;" /></template></el-table-column>
          <el-table-column label="医疗个人" width="102"><template #default="{ row }"><el-input-number v-model="row.medicalPersonal" :controls="false" :precision="2" :min="0" size="small" style="width: 84px;" /></template></el-table-column>
          <el-table-column label="失业个人" width="102"><template #default="{ row }"><el-input-number v-model="row.unemployPersonal" :controls="false" :precision="2" :min="0" size="small" style="width: 84px;" /></template></el-table-column>
          <el-table-column label="公积金个人" width="108"><template #default="{ row }"><el-input-number v-model="row.fundPersonal" :controls="false" :precision="2" :min="0" size="small" style="width: 88px;" /></template></el-table-column>
          <el-table-column label="代扣个税" width="102"><template #default="{ row }"><el-input-number v-model="row.iitAmount" :controls="false" :precision="2" :min="0" size="small" style="width: 84px;" /></template></el-table-column>
          <el-table-column label="单位社保" width="102"><template #default="{ row }"><el-input-number v-model="row.socialUnitAmount" :controls="false" :precision="2" :min="0" size="small" style="width: 84px;" /></template></el-table-column>
          <el-table-column label="单位公积金" width="108"><template #default="{ row }"><el-input-number v-model="row.fundUnitAmount" :controls="false" :precision="2" :min="0" size="small" style="width: 88px;" /></template></el-table-column>
        </el-table>

        <div class="fin-two-col">
          <div class="fin-balance-bar" :class="reconStatusClass('SOCIAL_MEDICAL')" style="margin-bottom: 0; flex-direction: column; align-items: stretch;">
            <div style="display: flex; justify-content: space-between; font-size: 13px;">
              <b>社保医疗扣款核对（个人+单位：¥ {{ fmtAmt(run.social_personal_total + run.social_unit_total) }}）</b>
              <el-tag size="small" :type="reconTag('SOCIAL_MEDICAL')">{{ reconText('SOCIAL_MEDICAL') }}</el-tag>
            </div>
            <div style="display: flex; gap: 8px;">
              <el-select v-model="socialStmtId" filterable clearable placeholder="选择银行社保医疗扣款流水" size="small" style="flex: 1;">
                <el-option v-for="s in outStmts" :key="s.id" :label="`${s.tx_date} · -¥ ${fmtAmt(s.amount)} · ${s.summary || '社保'}`" :value="s.id" />
              </el-select>
              <el-button size="small" :disabled="!socialStmtId || run.status === 'SETTLED'" @click="verifyOneDeduct('SOCIAL_MEDICAL', socialStmtId!)">核对</el-button>
            </div>
          </div>

          <div class="fin-balance-bar" :class="reconStatusClass('HOUSING_FUND')" style="margin-bottom: 0; flex-direction: column; align-items: stretch;">
            <div style="display: flex; justify-content: space-between; font-size: 13px;">
              <b>住房公积金扣款核对（个人+单位：¥ {{ fmtAmt(run.fund_personal_total + run.fund_unit_total) }}）</b>
              <el-tag size="small" :type="reconTag('HOUSING_FUND')">{{ reconText('HOUSING_FUND') }}</el-tag>
            </div>
            <div style="display: flex; gap: 8px;">
              <el-select v-model="fundStmtId" filterable clearable placeholder="选择银行公积金扣款流水" size="small" style="flex: 1;">
                <el-option v-for="s in outStmts" :key="s.id" :label="`${s.tx_date} · -¥ ${fmtAmt(s.amount)} · ${s.summary || '公积金'}`" :value="s.id" />
              </el-select>
              <el-button size="small" :disabled="!fundStmtId || run.status === 'SETTLED'" @click="verifyOneDeduct('HOUSING_FUND', fundStmtId!)">核对</el-button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 步骤 4：全月结算与三项法定成果 -->
    <div v-if="run" class="fin-panel">
      <div class="fin-panel-hd">
        <div class="fin-panel-title">第四步 · 全月结算与三项法定成果输出</div>
        <div style="display: flex; gap: 8px;">
          <el-button
            v-if="canFinance && run.status !== 'SETTLED'"
            type="success"
            :disabled="run.status !== 'DEDUCT_VERIFIED'"
            :loading="settling"
            @click="submitSettle"
          >
            执行全月结算并生成记-005
          </el-button>
          <el-button type="primary" plain :loading="exporting" @click="exportOutputs">
            导出三项成果 (.xlsx)
          </el-button>
        </div>
      </div>
      <div class="fin-panel-body">
        <div class="fin-ledger-tabs" style="margin-bottom: 12px;">
          <button type="button" class="fin-ledger-tab" :class="{ active: outTab === 'payslip' }" @click="switchOutTab('payslip')">应付工资条</button>
          <button type="button" class="fin-ledger-tab" :class="{ active: outTab === 'cost' }" @click="switchOutTab('cost')">员工成本表</button>
          <button type="button" class="fin-ledger-tab" :class="{ active: outTab === 'iit' }" @click="switchOutTab('iit')">正常工资薪金所得表</button>
        </div>

        <el-table v-if="outTab === 'payslip'" :data="run.items" border size="small">
          <el-table-column prop="emp_no" label="工号" width="80" />
          <el-table-column prop="emp_name" label="姓名" width="100" />
          <el-table-column label="应发工资" align="right"><template #default="{ row }">{{ fmtAmt(row.gross_amount) }}</template></el-table-column>
          <el-table-column label="养老个人" align="right"><template #default="{ row }">{{ fmtAmt(row.pension_personal) }}</template></el-table-column>
          <el-table-column label="医疗个人" align="right"><template #default="{ row }">{{ fmtAmt(row.medical_personal) }}</template></el-table-column>
          <el-table-column label="失业个人" align="right"><template #default="{ row }">{{ fmtAmt(row.unemploy_personal) }}</template></el-table-column>
          <el-table-column label="公积金个人" align="right"><template #default="{ row }">{{ fmtAmt(row.fund_personal) }}</template></el-table-column>
          <el-table-column label="代扣个税" align="right"><template #default="{ row }">{{ fmtAmt(row.iit_amount) }}</template></el-table-column>
          <el-table-column label="实发工资" align="right"><template #default="{ row }"><b>{{ fmtAmt(row.net_paid_amount) }}</b></template></el-table-column>
        </el-table>

        <el-table v-else-if="outTab === 'cost'" :data="run.items" border size="small">
          <el-table-column prop="emp_no" label="工号" width="80" />
          <el-table-column prop="emp_name" label="姓名" width="110" />
          <el-table-column label="应发工资" align="right"><template #default="{ row }">{{ fmtAmt(row.gross_amount) }}</template></el-table-column>
          <el-table-column label="单位社保" align="right"><template #default="{ row }">{{ fmtAmt(row.social_unit_amount) }}</template></el-table-column>
          <el-table-column label="单位公积金" align="right"><template #default="{ row }">{{ fmtAmt(row.fund_unit_amount) }}</template></el-table-column>
          <el-table-column label="公司人工总成本" align="right"><template #default="{ row }"><b>{{ fmtAmt(row.emp_total_cost) }}</b></template></el-table-column>
        </el-table>

        <el-table v-else :data="run.items" border size="small">
          <el-table-column prop="emp_no" label="工号" width="80" />
          <el-table-column prop="emp_name" label="姓名" width="100" />
          <el-table-column prop="tax_period" label="税款所属期" width="110" align="center" />
          <el-table-column label="本期收入" align="right"><template #default="{ row }">{{ fmtAmt(row.gross_amount) }}</template></el-table-column>
          <el-table-column label="养老个人" align="right"><template #default="{ row }">{{ fmtAmt(row.pension_personal) }}</template></el-table-column>
          <el-table-column label="医疗个人" align="right"><template #default="{ row }">{{ fmtAmt(row.medical_personal) }}</template></el-table-column>
          <el-table-column label="失业个人" align="right"><template #default="{ row }">{{ fmtAmt(row.unemploy_personal) }}</template></el-table-column>
          <el-table-column label="住房公积金" align="right"><template #default="{ row }">{{ fmtAmt(row.fund_personal) }}</template></el-table-column>
          <el-table-column label="应扣缴税额" align="right"><template #default="{ row }"><b>{{ fmtAmt(row.iit_amount) }}</b></template></el-table-column>
        </el-table>
      </div>
    </div>

    <!-- 底部独立业务规则说明区 -->
    <div class="fin-rules-divider">业务规则与核算口径说明</div>
    <div class="fin-rules-zone">
      <div class="fin-rules-hd" @click="showRules = !showRules">
        <h2>工资四步倒序核算与代扣核对口径</h2>
        <span style="font-size: 12.5px; color: #64748B;">{{ showRules ? '收起说明' : '展开说明' }}</span>
      </div>
      <div v-show="showRules" class="fin-rules-grid">
        <div class="fin-rule-card">
          <h3>先实发记账 记-006 再全月结算 记-005</h3>
          <p>解除传统必须先计提后发薪的倒置约束：出纳确认实发并核对银行代发回单后即可先行生成 记-006（借 221101 / 贷银行存款），全月结算 记-005 贷记 221101 与其精确抵平。</p>
        </div>
        <div class="fin-rule-card ok">
          <h3>Q-06 跨月旧表拦截与双项扣款勾稽</h3>
          <p>个税税款所属期须等于当前核算月份且在册发薪员工不得遗漏。社保医疗（个人+单位）与住房公积金（个人+单位）均须与银行实际扣款回单零差额核平，方可进入全月结算。</p>
        </div>
        <div class="fin-rule-card">
          <h3>三项法定成果同源输出</h3>
          <p>结算完成后同步输出《应付工资条》、《员工成本表》与对接自然人电子税务局扣缴端的《正常工资薪金所得表》，支持导出三工作表 .xlsx 档案。</p>
        </div>
      </div>
    </div>

    <!-- 维护固定工资标准弹窗 -->
    <el-dialog v-model="fixedVisible" title="维护固定工资标准" width="840px" destroy-on-close>
      <el-table :data="fixedDraft" border size="small" max-height="360">
        <el-table-column label="工号" width="105"><template #default="{ row }"><el-input v-model="row.empNo" size="small" /></template></el-table-column>
        <el-table-column label="姓名" width="115"><template #default="{ row }"><el-input v-model="row.empName" size="small" /></template></el-table-column>
        <el-table-column label="部门" width="115"><template #default="{ row }"><el-input v-model="row.department" size="small" /></template></el-table-column>
        <el-table-column label="基本工资" width="120"><template #default="{ row }"><el-input-number v-model="row.baseSalary" size="small" :controls="false" :precision="2" :min="0" style="width: 96px;" /></template></el-table-column>
        <el-table-column label="岗位津贴" width="115"><template #default="{ row }"><el-input-number v-model="row.fixedAllowance" size="small" :controls="false" :precision="2" :min="0" style="width: 90px;" /></template></el-table-column>
        <el-table-column label="预估实发" width="120"><template #default="{ row }"><el-input-number v-model="row.estNetSalary" size="small" :controls="false" :precision="2" :min="0" style="width: 96px;" /></template></el-table-column>
        <el-table-column width="56" align="center">
          <template #default="{ $index }"><el-button link type="danger" size="small" @click="fixedDraft.splice($index, 1)">删</el-button></template>
        </el-table-column>
      </el-table>
      <div style="margin-top: 10px;">
        <el-button size="small" @click="fixedDraft.push({ empNo: '', empName: '', department: '', baseSalary: 0, fixedAllowance: 0, estNetSalary: 0 })">新增员工</el-button>
      </div>
      <template #footer>
        <el-button @click="fixedVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingFixed" @click="saveFixed">保存固定标准</el-button>
      </template>
    </el-dialog>

    <PaperVoucherDialog v-model="paperVisible" :voucher-id="paperVoucherId" @changed="reloadAll" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  FIN_PAYROLL_STATUS_LABEL,
  UserRole,
  type FinBankStatementItem,
  type FinPayrollDeductKind,
  type FinPayrollFixedItem,
  type FinPayrollRunDetail,
} from '@i9/types';
import { financeBankApi, financePayrollApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { resolveFinancePeriod } from '@/utils/financePeriod';
import PaperVoucherDialog from './components/PaperVoucherDialog.vue';

const route = useRoute();
const auth = useAuthStore();
const canFinance = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE));

const period = ref(resolveFinancePeriod(route.query.period));
const taxPeriod = ref(period.value);
const loading = ref(false);
const showRules = ref(false);
const outTab = ref<'payslip' | 'cost' | 'iit'>('payslip');

const fixedRoster = ref<FinPayrollFixedItem[]>([]);
const run = ref<FinPayrollRunDetail | null>(null);
const outStmts = ref<FinBankStatementItem[]>([]);

const cashierRows = ref<Array<{ empNo: string; empName: string; netPaidAmount: number }>>([]);
const socialRows = ref<Array<{
  empNo: string;
  empName: string;
  pensionPersonal: number;
  medicalPersonal: number;
  unemployPersonal: number;
  fundPersonal: number;
  iitAmount: number;
  socialUnitAmount: number;
  fundUnitAmount: number;
}>>([]);

const selectedPayStmtId = ref<number | null>(null);
const socialStmtId = ref<number | null>(null);
const fundStmtId = ref<number | null>(null);

const lockCashier = computed(() => Boolean(run.value && ['PAID_BOOKED', 'DEDUCT_VERIFIED', 'SETTLED'].includes(run.value.status)));
const statusHeadline = computed(() =>
  run.value ? FIN_PAYROLL_STATUS_LABEL[run.value.status] : '待出纳确认当月实发工资表',
);

function padNo(n: number): string { return String(n).padStart(3, '0'); }
function fmtAmt(v: number | null | undefined): string {
  return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function stepDone(n: number): boolean {
  const s = run.value?.status;
  if (!s) return false;
  if (n === 1) return ['CASHIER_CONFIRMED', 'PAID_BOOKED', 'DEDUCT_VERIFIED', 'SETTLED'].includes(s);
  if (n === 2) return ['PAID_BOOKED', 'DEDUCT_VERIFIED', 'SETTLED'].includes(s);
  if (n === 3) return ['DEDUCT_VERIFIED', 'SETTLED'].includes(s);
  return s === 'SETTLED';
}
function stepClass(n: number): string {
  if (stepDone(n)) return 'is-done';
  if (n === 1 && !run.value) return 'is-active';
  if (n > 1 && stepDone(n - 1) && !stepDone(n)) return 'is-active';
  return '';
}

function getRecon(kind: FinPayrollDeductKind) {
  return run.value?.deductRecons.find((r) => r.deduct_kind === kind) ?? null;
}
function reconTag(kind: FinPayrollDeductKind): 'success' | 'danger' | 'info' {
  const r = getRecon(kind);
  if (!r) return 'info';
  return r.status === 'MATCHED' ? 'success' : 'danger';
}
function reconText(kind: FinPayrollDeductKind): string {
  const r = getRecon(kind);
  if (!r) return '待核对';
  return r.status === 'MATCHED' ? '零差额已核平' : `差额 ¥ ${fmtAmt(r.diff_amount)}`;
}
function reconStatusClass(kind: FinPayrollDeductKind): string {
  const r = getRecon(kind);
  if (!r) return '';
  return r.status === 'MATCHED' ? 'is-ok' : 'is-err';
}

function switchOutTab(tab: 'payslip' | 'cost' | 'iit') {
  outTab.value = tab;
  const url = new URL(window.location.href);
  url.searchParams.set('out', tab);
  window.history.replaceState(window.history.state, '', url.pathname + url.search);
}

function syncDraftsFromRun() {
  if (run.value?.items.length) {
    cashierRows.value = run.value.items.map((it) => ({
      empNo: it.emp_no,
      empName: it.emp_name,
      netPaidAmount: it.net_paid_amount,
    }));
    socialRows.value = run.value.items.map((it) => ({
      empNo: it.emp_no,
      empName: it.emp_name,
      pensionPersonal: it.pension_personal,
      medicalPersonal: it.medical_personal,
      unemployPersonal: it.unemploy_personal,
      fundPersonal: it.fund_personal,
      iitAmount: it.iit_amount,
      socialUnitAmount: it.social_unit_amount,
      fundUnitAmount: it.fund_unit_amount,
    }));
  } else {
    fillFromFixed();
    socialRows.value = [];
  }
}

function fillFromFixed() {
  cashierRows.value = fixedRoster.value
    .filter((f) => f.enabled === 1)
    .map((f) => ({ empNo: f.emp_no, empName: f.emp_name, netPaidAmount: f.est_net_salary }));
}

async function reloadAll() {
  loading.value = true;
  taxPeriod.value = period.value;
  try {
    const [roster, detail, bankRes] = await Promise.all([
      financePayrollApi.listFixed(),
      financePayrollApi.getRun(period.value),
      financeBankApi.listStatements({ period: period.value, matchStatus: 'UNMATCHED', size: 100 }),
    ]);
    fixedRoster.value = roster;
    run.value = detail;
    outStmts.value = bankRes.items.filter((s) => s.direction === 'OUT');
    syncDraftsFromRun();
  } finally {
    loading.value = false;
  }
}

const confirmingCashier = ref(false);
async function submitCashierConfirm() {
  if (cashierRows.value.length === 0) {
    ElMessage.warning('请先维护或带入员工实发工资名单');
    return;
  }
  confirmingCashier.value = true;
  try {
    run.value = await financePayrollApi.cashierConfirm(period.value, cashierRows.value);
    syncDraftsFromRun();
    ElMessage.success('已确认当月实发工资表');
  } finally {
    confirmingCashier.value = false;
  }
}

const verifyingPaid = ref(false);
async function submitVerifyPaid() {
  if (!selectedPayStmtId.value) return;
  verifyingPaid.value = true;
  try {
    run.value = await financePayrollApi.verifyPaid(period.value, selectedPayStmtId.value);
    ElMessage.success('已核销银行代发回单并生成记-006 实发凭证');
    await reloadAll();
  } finally {
    verifyingPaid.value = false;
  }
}

const savingSocial = ref(false);
async function submitSocialFundIit() {
  savingSocial.value = true;
  try {
    run.value = await financePayrollApi.saveSocialFundIit(period.value, taxPeriod.value, socialRows.value);
    ElMessage.success('已保存社保、公积金及个税明细并反算应发总额');
  } finally {
    savingSocial.value = false;
  }
}

async function verifyOneDeduct(kind: FinPayrollDeductKind, stmtId: number) {
  run.value = await financePayrollApi.verifyBankDeduct(period.value, [{ deductKind: kind, bankStatementId: stmtId }]);
  ElMessage.success('已完成扣款回单核对');
}

const settling = ref(false);
async function submitSettle() {
  settling.value = true;
  try {
    run.value = await financePayrollApi.settle(period.value);
    ElMessage.success('全月工资结算完成，已生成记-005 草稿凭证与三项成果');
  } finally {
    settling.value = false;
  }
}

const exporting = ref(false);
async function exportOutputs() {
  exporting.value = true;
  try {
    const { blob, filename } = await financePayrollApi.exportXlsx(period.value);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    ElMessage.success(`已导出 ${filename}`);
  } finally {
    exporting.value = false;
  }
}

// 固定工资弹窗
const fixedVisible = ref(false);
const savingFixed = ref(false);
const fixedDraft = ref<Array<{
  empNo: string;
  empName: string;
  department: string;
  baseSalary: number;
  fixedAllowance: number;
  estNetSalary: number;
}>>([]);

function openFixedDialog() {
  fixedDraft.value = fixedRoster.value.length > 0
    ? fixedRoster.value.map((f) => ({
        empNo: f.emp_no,
        empName: f.emp_name,
        department: f.department || '',
        baseSalary: f.base_salary,
        fixedAllowance: f.fixed_allowance,
        estNetSalary: f.est_net_salary,
      }))
    : [{ empNo: 'E001', empName: '', department: '', baseSalary: 0, fixedAllowance: 0, estNetSalary: 0 }];
  fixedVisible.value = true;
}
async function saveFixed() {
  const valid = fixedDraft.value.filter((x) => x.empNo.trim() && x.empName.trim());
  if (valid.length === 0) {
    ElMessage.warning('请至少填写一名有效员工工号与姓名');
    return;
  }
  savingFixed.value = true;
  try {
    fixedRoster.value = await financePayrollApi.saveFixed(valid);
    ElMessage.success('固定工资标准已更新');
    fixedVisible.value = false;
    if (!run.value) fillFromFixed();
  } finally {
    savingFixed.value = false;
  }
}

// 纸质凭证
const paperVisible = ref(false);
const paperVoucherId = ref<number | null>(null);
function openVoucher(id: number) {
  paperVoucherId.value = id;
  paperVisible.value = true;
}

onMounted(reloadAll);
</script>
