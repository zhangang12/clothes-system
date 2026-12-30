<template>
  <div class="fin-page" v-loading="loading">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>财务报表</h1>
        <span class="fin-head-sub">生成会企 01 至 04 表及附注，支持导出电子税务局 6 表标准模板</span>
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
        <el-select v-model="reportKind" style="width: 185px;" @change="loadReport">
          <el-option
            v-for="(label, key) in FIN_REPORT_KIND_LABEL"
            :key="key"
            :label="label"
            :value="key"
          />
        </el-select>
        <el-button @click="snapshotsVisible = true">导出快照（{{ snapshots.length }}）</el-button>
        <el-button
          type="primary"
          :loading="exporting"
          :disabled="!report"
          @click="handleExport"
        >
          导出税局 6 表模板（.xlsx）
        </el-button>
      </div>
    </div>

    <!-- 报表主体与勾稽校验条 -->
    <div v-if="report" class="fin-hero">
      <div class="fin-hero-top">
        <div>
          <div class="fin-hero-kicker">
            <span class="fin-hero-dot" />
            {{ report.companyName }} · 所属期 {{ report.fromDate }} 至 {{ report.toDate }}
          </div>
          <h2 class="fin-hero-title">
            {{ report.allPassed ? '四大表间勾稽核对全部通过' : '部分表间勾稽存在差异，请先核查' }}
          </h2>
          <p class="fin-hero-desc">
            纳税人识别号：{{ report.taxNo || '待完善' }} ·
            期间状态：{{ periodStatusLabel }} ·
            货币资金：¥ {{ fmtAmt(report.bs.cash[0]) }} ·
            本期净利润：¥ {{ fmtAmt(report.pl.netProfit) }}
          </p>
        </div>
        <div class="fin-hero-cta">
          <el-tag :type="report.allPassed ? 'success' : 'danger'" effect="dark" size="large">
            {{ report.allPassed ? '勾稽一致' : '存在差异' }}
          </el-tag>
          <el-button size="small" @click="router.push({ path: '/finance/close', query: { period } })">前往月末结账</el-button>
        </div>
      </div>

      <div class="fin-recon-strip">
        <div
          v-for="(ck, idx) in report.checks"
          :key="idx"
          class="fin-recon-chip"
          :class="ck.ok ? 'is-ok' : 'is-err'"
        >
          <div class="fin-recon-chip-top">
            <span class="fin-recon-state">{{ ck.ok ? '通过' : '异常' }}</span>
            <span class="fin-mono fin-recon-val">{{ ck.detail }}</span>
          </div>
          <div class="fin-recon-label">{{ ck.label }}</div>
        </div>
      </div>
    </div>

    <!-- 四表分页签工作区 -->
    <div v-if="report" class="fin-panel">
      <div class="fin-panel-hd fin-report-tabs-bar">
        <div class="fin-ledger-tabs" role="tablist">
          <button
            v-for="t in reportTabs"
            :key="t.key"
            type="button"
            class="fin-ledger-tab"
            :class="{ active: activeTab === t.key }"
            @click="switchTab(t.key)"
          >
            {{ t.label }}
          </button>
        </div>
        <span style="font-size: 12px; color: #64748B;">单位：人民币元</span>
      </div>

      <div class="fin-panel-body">
        <!-- 资产负债表 -->
        <el-table v-if="activeTab === 'bs'" :data="bsRows" border size="small" :row-class-name="summaryRowClass">
          <el-table-column prop="leftLabel" label="资产" min-width="145" show-overflow-tooltip />
          <el-table-column prop="leftNo" label="行次" width="54" align="center" />
          <el-table-column label="期末余额" width="118" align="right">
            <template #default="{ row }"><span class="fin-num">{{ fmtAmt(row.leftEnd) }}</span></template>
          </el-table-column>
          <el-table-column label="上年年末余额" width="118" align="right">
            <template #default="{ row }"><span class="fin-num">{{ fmtAmt(row.leftStart) }}</span></template>
          </el-table-column>
          <el-table-column prop="rightLabel" label="负债和所有者权益" min-width="195" show-overflow-tooltip />
          <el-table-column prop="rightNo" label="行次" width="54" align="center" />
          <el-table-column label="期末余额" width="118" align="right">
            <template #default="{ row }"><span class="fin-num">{{ fmtAmt(row.rightEnd) }}</span></template>
          </el-table-column>
          <el-table-column label="上年年末余额" width="118" align="right">
            <template #default="{ row }"><span class="fin-num">{{ fmtAmt(row.rightStart) }}</span></template>
          </el-table-column>
        </el-table>

        <!-- 利润表 -->
        <el-table v-else-if="activeTab === 'pl'" :data="plRows" border size="small" :row-class-name="summaryRowClass">
          <el-table-column prop="label" label="项目" min-width="340" />
          <el-table-column prop="ref" label="税表单元格" width="110" align="center" />
          <el-table-column label="本期金额" width="180" align="right">
            <template #default="{ row }">
              <span class="fin-num">{{ row.amount !== null ? fmtAmt(row.amount) : '' }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="note" label="口径说明" min-width="220" />
        </el-table>

        <!-- 现金流量表 -->
        <el-table v-else-if="activeTab === 'cf'" :data="cfRows" border size="small" :row-class-name="summaryRowClass">
          <el-table-column prop="label" label="项目" min-width="360" />
          <el-table-column prop="ref" label="税表单元格" width="110" align="center" />
          <el-table-column label="本期金额" width="180" align="right">
            <template #default="{ row }">
              <span class="fin-num">{{ row.amount !== null ? fmtAmt(row.amount) : '' }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="note" label="归集来源" min-width="220" />
        </el-table>

        <!-- 所有者权益变动表 -->
        <el-table v-else :data="eqRows" border size="small" :row-class-name="summaryRowClass">
          <el-table-column prop="label" label="项目" min-width="260" />
          <el-table-column label="实收资本（C列）" width="160" align="right">
            <template #default="{ row }"><span class="fin-num">{{ fmtAmt(row.capital) }}</span></template>
          </el-table-column>
          <el-table-column label="未分配利润（L列）" width="160" align="right">
            <template #default="{ row }"><span class="fin-num">{{ fmtAmt(row.retained) }}</span></template>
          </el-table-column>
          <el-table-column label="所有者权益合计（M列）" width="190" align="right">
            <template #default="{ row }"><b class="fin-num">{{ fmtAmt(row.total) }}</b></template>
          </el-table-column>
          <el-table-column prop="note" label="表间说明" min-width="220" />
        </el-table>
      </div>
    </div>

    <!-- 底部独立业务规则说明区 -->
    <div class="fin-rules-divider">业务规则与核算口径说明</div>
    <div class="fin-rules-zone">
      <div class="fin-rules-hd" @click="showRules = !showRules">
        <h2>电子税务局 6 表模板与勾稽说明</h2>
        <span style="font-size: 12.5px; color: #64748B;">{{ showRules ? '收起说明' : '展开说明' }}</span>
      </div>
      <div v-show="showRules" class="fin-rules-grid">
        <div class="fin-rule-card">
          <h3>六工作表固定结构</h3>
          <p>导出文件依次包含资产负债表、利润表、现金流量表、所有者权益变动表、企业会计准则附注以及隐藏识别页“一般企业_已执行”，保留 ROUND 汇总公式、表头跨表引用与附注 K3 校验标记。</p>
        </div>
        <div class="fin-rule-card ok">
          <h3>四大勾稽公式校验</h3>
          <p>生成与导出前自动校验资产总计等于负债和权益总计（D46=H46）、净利润等于持续经营净利润（C29=C30）、期末现金等于货币资金（C43=D7）以及权益变动表年末合计等于权益合计（M30=H45）。</p>
        </div>
        <div class="fin-rule-card">
          <h3>导出快照归档留痕</h3>
          <p>每次导出电子税务局模板时同步保存当期快照记录（期间、报表类型、勾稽通过状态及导出时间），便于后续月度、季度与年度申报核查追溯。</p>
        </div>
      </div>
    </div>

    <!-- 历史导出快照抽屉 -->
    <el-drawer v-model="snapshotsVisible" title="报表导出快照记录" size="540px">
      <el-table :data="snapshots" border size="small" empty-text="暂无导出快照记录">
        <el-table-column prop="period" label="会计期间" width="100" align="center" />
        <el-table-column label="报表类型" width="150">
          <template #default="{ row }">{{ FIN_REPORT_KIND_LABEL[row.report_kind as FinReportKind] || row.report_kind }}</template>
        </el-table-column>
        <el-table-column label="勾稽结果" width="95" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.check_passed === 1 ? 'success' : 'danger'">
              {{ row.check_passed === 1 ? '全部通过' : '存在差异' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="created_at" label="导出时间" min-width="155" />
      </el-table>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  FIN_REPORT_KIND_LABEL,
  type FinFinancialReportResult,
  type FinReportKind,
  type FinReportSnapshotItem,
} from '@i9/types';
import { financeReportApi } from '@/api/finance';
import { resolveFinancePeriod } from '@/utils/financePeriod';

type ReportTab = 'bs' | 'pl' | 'cf' | 'eq';

const route = useRoute();
const router = useRouter();

const period = ref(resolveFinancePeriod(route.query.period));
const reportKind = ref<FinReportKind>('MONTH');
const activeTab = ref<ReportTab>((['bs', 'pl', 'cf', 'eq'].includes(String(route.query.tab)) ? route.query.tab : 'bs') as ReportTab);

const loading = ref(false);
const exporting = ref(false);
const showRules = ref(false);
const snapshotsVisible = ref(false);

const report = ref<FinFinancialReportResult | null>(null);
const snapshots = ref<FinReportSnapshotItem[]>([]);

const reportTabs: Array<{ key: ReportTab; label: string }> = [
  { key: 'bs', label: '资产负债表（会企01）' },
  { key: 'pl', label: '利润表（会企02）' },
  { key: 'cf', label: '现金流量表（会企03）' },
  { key: 'eq', label: '所有者权益变动表（会企04）' },
];

const periodStatusLabel = computed(() => {
  const s = report.value?.periodStatus;
  if (s === 'CLOSED') return '已结账';
  if (s === 'REOPENED') return '已重开';
  return '记账中';
});

const bsRows = computed(() => {
  if (!report.value) return [];
  const bs = report.value.bs;
  return [
    { leftLabel: '货币资金', leftNo: '1', leftEnd: bs.cash[0], leftStart: bs.cash[1], rightLabel: '短期借款', rightNo: '35', rightEnd: bs.shortLoan[0], rightStart: bs.shortLoan[1] },
    { leftLabel: '应收账款', leftNo: '5', leftEnd: bs.ar[0], leftStart: bs.ar[1], rightLabel: '应付账款', rightNo: '39', rightEnd: bs.ap[0], rightStart: bs.ap[1] },
    { leftLabel: '预付款项', leftNo: '7', leftEnd: bs.prepay[0], leftStart: bs.prepay[1], rightLabel: '应付职工薪酬', rightNo: '42', rightEnd: bs.payroll[0], rightStart: bs.payroll[1] },
    { leftLabel: '其他应收款', leftNo: '8', leftEnd: bs.otherAr[0], leftStart: bs.otherAr[1], rightLabel: '应交税费（借方含待抵扣退税）', rightNo: '43', rightEnd: bs.taxPay[0], rightStart: bs.taxPay[1] },
    { leftLabel: '存货', leftNo: '9', leftEnd: bs.inv[0], leftStart: bs.inv[1], rightLabel: '其他应付款', rightNo: '44', rightEnd: bs.otherAp[0], rightStart: bs.otherAp[1] },
    { leftLabel: '流动资产合计', leftNo: '14', leftEnd: bs.curAssets[0], leftStart: bs.curAssets[1], rightLabel: '流动负债合计', rightNo: '48', rightEnd: bs.curLiab[0], rightStart: bs.curLiab[1], isSum: true },
    { leftLabel: '非流动资产合计', leftNo: '33', leftEnd: 0, leftStart: 0, rightLabel: '实收资本（或股本）', rightNo: '61', rightEnd: bs.capital[0], rightStart: bs.capital[1] },
    { leftLabel: '', leftNo: '', leftEnd: 0, leftStart: 0, rightLabel: '未分配利润', rightNo: '70', rightEnd: bs.retained[0], rightStart: bs.retained[1] },
    { leftLabel: '', leftNo: '', leftEnd: 0, leftStart: 0, rightLabel: '所有者权益合计', rightNo: '71', rightEnd: bs.equity[0], rightStart: bs.equity[1], isSum: true },
    { leftLabel: '资产总计（D46）', leftNo: '34', leftEnd: bs.curAssets[0], leftStart: bs.curAssets[1], rightLabel: '负债和所有者权益总计（H46）', rightNo: '72', rightEnd: bs.totalLE[0], rightStart: bs.totalLE[1], isSum: true },
  ];
});

const plRows = computed(() => {
  if (!report.value) return [];
  const pl = report.value.pl;
  return [
    { label: '一、营业收入', ref: 'C6', amount: pl.rev, note: '6001 科目本期贷方净发生' },
    { label: '减：营业成本', ref: 'C7', amount: pl.cost, note: '6401 科目（含退税不可退差额）' },
    { label: '销售费用', ref: 'C9', amount: pl.saleExp, note: '6601 科目发生额' },
    { label: '管理费用', ref: 'C10', amount: pl.admExp, note: '6602 科目发生额' },
    { label: '财务费用', ref: 'C12', amount: pl.finExp, note: '6603 科目发生额' },
    { label: '  其中：利息费用', ref: 'C13', amount: pl.intExp, note: '660302 科目发生额' },
    { label: '        利息收入', ref: 'C14', amount: pl.intInc, note: '660301 科目发生额' },
    { label: '二、营业利润', ref: 'C24', amount: pl.opProfit, note: '模板保留 ROUND 公式计算', isSum: true },
    { label: '三、利润总额', ref: 'C27', amount: pl.totalProfit, note: '模板保留 ROUND 公式计算', isSum: true },
    { label: '四、净利润', ref: 'C29', amount: pl.netProfit, note: '模板保留 ROUND 公式计算', isSum: true },
    { label: '（一）持续经营净利润', ref: 'C30', amount: pl.contProfit, note: '须与 C29 净利润一致' },
    { label: '六、综合收益总额', ref: 'C45', amount: pl.netProfit, note: '模板保留 ROUND 公式计算', isSum: true },
  ];
});

const cfRows = computed(() => {
  if (!report.value) return [];
  const cf = report.value.cf;
  return [
    { label: '销售商品、提供劳务收到的现金', ref: 'C7', amount: cf.sales, note: '1002 关联 1122/6001 流入' },
    { label: '收到的税费返还', ref: 'C8', amount: cf.refund, note: '出口退税到账凭证流入' },
    { label: '收到其他与经营活动有关的现金', ref: 'C9', amount: cf.otherIn, note: '其他 1002 借方流入' },
    { label: '经营活动现金流入小计', ref: 'C10', amount: cf.inSub, note: '模板保留 SUM 公式', isSum: true },
    { label: '购买商品、接受劳务支付的现金', ref: 'C11', amount: cf.buy, note: '1002 贷方经营性支出' },
    { label: '支付给职工以及为职工支付的现金', ref: 'C12', amount: cf.payroll, note: '薪酬核算凭证流出' },
    { label: '经营活动现金流出小计', ref: 'C15', amount: cf.outSub, note: '模板保留 SUM 公式', isSum: true },
    { label: '经营活动产生的现金流量净额', ref: 'C16', amount: cf.opNet, note: '流入小计减流出小计', isSum: true },
    { label: '四、汇率变动对现金及现金等价物的影响', ref: 'C40', amount: cf.fx, note: '外币折算差额调节' },
    { label: '五、现金及现金等价物净增加额', ref: 'C41', amount: cf.net, note: '净额与汇率影响合计', isSum: true },
    { label: '加：期初现金及现金等价物余额', ref: 'C42', amount: cf.open, note: '1002 期初借方余额' },
    { label: '六、期末现金及现金等价物余额', ref: 'C43', amount: cf.end, note: '须与资产负债表 D7 一致', isSum: true },
  ];
});

const eqRows = computed(() => {
  if (!report.value) return [];
  const bs = report.value.bs;
  const pl = report.value.pl;
  const openTotal = bs.capital[1] + bs.retained[1];
  const endTotal = openTotal + pl.netProfit;
  return [
    { label: '一、上年年末余额（行 7）', capital: bs.capital[1], retained: bs.retained[1], total: openTotal, note: '取自期初余额' },
    { label: '二、本年年初余额（行 11）', capital: bs.capital[1], retained: bs.retained[1], total: openTotal, note: '模板保留 ROUND 公式', isSum: true },
    { label: '（一）综合收益总额（行 13）', capital: 0, retained: pl.netProfit, total: pl.netProfit, note: '取自利润表净利润' },
    { label: '三、本年增减变动金额（行 12）', capital: 0, retained: pl.netProfit, total: pl.netProfit, note: '模板保留 ROUND 公式', isSum: true },
    { label: '四、本年年末余额（行 30）', capital: bs.capital[1], retained: bs.retained[1] + pl.netProfit, total: endTotal, note: 'M30 与资产负债表 H45 对照', isSum: true },
  ];
});

function fmtAmt(v: number | null | undefined): string {
  return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function summaryRowClass({ row }: { row: { isSum?: boolean } }): string {
  return row.isSum ? 'fin-sum-row' : '';
}

function switchTab(tab: ReportTab) {
  activeTab.value = tab;
  const url = new URL(window.location.href);
  url.searchParams.set('tab', tab);
  window.history.replaceState(window.history.state, '', url.pathname + url.search);
}

async function loadReport() {
  loading.value = true;
  try {
    report.value = await financeReportApi.financial(period.value, reportKind.value);
  } catch (e: any) {
    ElMessage.error(e?.message || '读取财务报表失败');
  } finally {
    loading.value = false;
  }
}

async function loadSnapshots() {
  try {
    snapshots.value = await financeReportApi.snapshots(period.value);
  } catch {
    snapshots.value = [];
  }
}

async function reloadAll() {
  await Promise.all([loadReport(), loadSnapshots()]);
}

async function handleExport() {
  exporting.value = true;
  try {
    const { blob, filename } = await financeReportApi.exportTaxXlsx(period.value, reportKind.value);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    ElMessage.success(`已导出 ${filename}`);
    await loadSnapshots();
  } catch (e: any) {
    ElMessage.error(e?.message || '导出税局 6 表模板失败');
  } finally {
    exporting.value = false;
  }
}

onMounted(reloadAll);
</script>

<style scoped>
.fin-recon-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-top: 16px;
  position: relative;
  z-index: 1;
}
.fin-recon-chip {
  border-radius: 10px;
  padding: 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
}
.fin-recon-chip.is-ok {
  border-color: rgba(124, 206, 189, 0.55);
  background: rgba(62, 142, 126, 0.22);
}
.fin-recon-chip.is-err {
  border-color: rgba(248, 113, 113, 0.65);
  background: rgba(185, 28, 28, 0.24);
}
.fin-recon-chip-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.fin-recon-state {
  font-size: 11.5px;
  font-weight: 700;
  color: #F3D9BA;
}
.fin-recon-val {
  font-size: 11.5px;
  color: #FFFFFF;
}
.fin-recon-label {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.84);
  line-height: 1.4;
}

.fin-report-tabs-bar {
  padding-top: 10px;
  padding-bottom: 10px;
}

:deep(.fin-sum-row td) {
  background: #F5F8FC !important;
  font-weight: 700;
  color: #152A45;
}

@media (max-width: 1120px) {
  .fin-recon-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
