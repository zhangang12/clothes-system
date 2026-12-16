<template>
  <section class="cross-panel" aria-label="跨公司合并结算资料">
    <template v-if="data">
      <div class="summary-grid">
        <div class="party-card party-export">
          <div class="party-title">
            <span class="company-badge export">[{{ exportLabel }}]</span>
            <span>出口主体 · 收入/收汇/退税</span>
          </div>
          <el-alert v-if="data.currency_issue" :title="data.currency_issue" type="warning" :closable="false" />
          <div v-else class="metric-grid">
            <div><small>订单发票金额（{{ data.order?.currency || 'USD' }}）</small><b>{{ fmt(data.revenue?.invoice_order_amount_usd) }}</b></div>
            <div><small>订单收汇（{{ data.order?.currency || 'USD' }}）</small><b>{{ fmt(data.revenue?.receipt_order_amount_usd) }}</b></div>
            <div><small>结汇可用人民币</small><b>{{ missingAvailable ? '待补录' : money(data.revenue?.available_cny_allocated) }}</b></div>
            <div><small>本司已确认扣费（{{ data.order?.currency || 'USD' }}）</small><b>{{ fmt(data.revenue?.confirmed_fee_allocated) }}</b></div>
            <div><small>退税实到</small><b>{{ money(data.refunds?.total) }}</b></div>
            <div><small>退税预估</small><b>{{ money(data.refunds?.estimated_total) }}</b></div>
          </div>
        </div>
        <div class="party-card party-cost">
          <div class="party-title">
            <span class="company-badge cost">[{{ costLabel }}]</span>
            <span>成本主体 · 面辅料/加工/外部费用</span>
          </div>
          <div class="metric-grid">
            <div><small>已付成本（含税·计入）</small><b>{{ money(data.totals?.paid_goods_tax) }}</b></div>
            <div><small>不含税成本</small><b>{{ money(data.totals?.paid_goods_extax) }}</b></div>
            <div><small>已确认未付（不计入）</small><b>{{ money(data.totals?.unpaid_goods_tax) }}（{{ data.totals?.unpaid_count ?? 0 }} 笔）</b></div>
            <div><small>外部费用（无合同）</small><b>{{ money(data.external_fees?.total) }}</b></div>
            <div><small>内部往来已剔除</small><b>{{ (data.internal_transactions || []).length }} 项</b></div>
            <div><small>成本明细行</small><b>{{ (data.cost_rows || []).length }} 行</b></div>
          </div>
        </div>
      </div>

      <div class="audit-block" data-role="included-costs">
        <h4 class="panel-title">已计入合并成本清单（{{ (data.cost_rows || []).length }} 行 · 内部往来已剔除）</h4>
        <el-table v-if="(data.cost_rows || []).length" :data="data.cost_rows" border size="small" max-height="240" :row-class-name="costRowClass">
          <el-table-column label="主体" width="82">
            <template #default="{ row }">
              <span class="company-badge" :class="badgeClass(row.source_company_id)">[{{ sourceLabel(row) }}]</span>
            </template>
          </el-table-column>
          <el-table-column prop="cost_name" label="对账/成本项" min-width="150" show-overflow-tooltip />
          <el-table-column prop="supplier_name" label="供应商" width="124" show-overflow-tooltip>
            <template #default="{ row }">{{ row.supplier_name || '—' }}</template>
          </el-table-column>
          <el-table-column label="金额（含税）" width="116" align="right">
            <template #default="{ row }">{{ fmt(row.amount) }}</template>
          </el-table-column>
          <el-table-column label="状态" width="118">
            <template #default="{ row }">
              <el-tag v-if="row.included" size="small" type="success">已付·计入</el-tag>
              <el-tag v-else size="small" type="info">未付·不计入</el-tag>
            </template>
          </el-table-column>
        </el-table>
        <p v-else class="muted">暂无可计入合并成本的对账行</p>
      </div>

      <div class="audit-block" data-role="excluded-internal">
        <h4 class="panel-title">
          已剔除内部往来清单（{{ excludedInternalRows.length }} 项 · 合计 ¥{{ fmt(excludedTotal) }} · 不计成本）
        </h4>
        <el-table v-if="excludedInternalRows.length" :data="excludedInternalRows" border size="small" max-height="220" class="internal-table">
          <el-table-column label="类型" width="86">
            <template #default="{ row }">{{ kindLabel(row.kind) }}</template>
          </el-table-column>
          <el-table-column prop="doc_no" label="单号" min-width="150" show-overflow-tooltip />
          <el-table-column label="主体" width="82">
            <template #default="{ row }">
              <span class="company-badge" :class="badgeClass(row.source_company_id)">[{{ sourceLabel(row) }}]</span>
            </template>
          </el-table-column>
          <el-table-column label="金额" width="116" align="right">
            <template #default="{ row }">{{ fmt(row.amount) }}</template>
          </el-table-column>
          <el-table-column label="标识" min-width="190">
            <template #default="{ row }">
              <el-tag size="small" class="internal-tag">内部往来·不计成本</el-tag>
              <el-tag v-if="row.purpose === 'refund_verification'" size="small" type="info" class="ml4">保留退税核验</el-tag>
              <span v-if="row.reason" class="muted ml4">{{ row.reason }}</span>
            </template>
          </el-table-column>
        </el-table>
        <p v-else class="muted">无内部往来剔除项</p>
      </div>

      <div v-if="data.internal_candidates?.length" class="audit-block" data-role="internal-review">
        <h4 class="panel-title">待核对往来单位</h4>
        <p class="muted">以下单位缺少税号。仅在核实为同一主体后勾选，未勾选的费用保留在成本中。</p>
        <div v-for="unit in data.internal_candidates" :key="unit.id">
          <el-checkbox :disabled="!selectable" :model-value="(internalIds ?? []).includes(unit.id)"
            @change="(v: any) => toggleInternal(unit.id, !!v)">
            确认「{{ unit.name }}」为「{{ unit.company }}」的内部往来
          </el-checkbox>
        </div>
      </div>
      <div v-if="candidateContracts.length" class="audit-block" data-role="style-candidates">
        <h4 class="panel-title">补选合同（{{ candidateContracts.length }} 份）</h4>
        <el-table :data="candidateContracts" border size="small" max-height="220">
          <el-table-column v-if="selectable" label="选用" width="58" align="center">
            <template #default="{ row }">
              <el-checkbox
                :model-value="selectedSet.has(Number(row.id))"
                :disabled="!!row.internal_transaction"
                @change="(v: any) => toggleCandidate(Number(row.id), !!v)"
              />
            </template>
          </el-table-column>
          <el-table-column prop="contract_no" label="合同号" min-width="150" show-overflow-tooltip />
          <el-table-column label="主体" width="82">
            <template #default="{ row }">
              <span class="company-badge" :class="badgeClass(row.source_company_id)">[{{ sourceLabel(row) }}]</span>
            </template>
          </el-table-column>
          <el-table-column label="订单ID" width="80" align="center">
            <template #default="{ row }">{{ row.order_id ?? '未挂订单' }}</template>
          </el-table-column>
          <el-table-column label="金额" width="116" align="right">
            <template #default="{ row }">{{ fmt(row.total_amount) }}</template>
          </el-table-column>
          <el-table-column label="提示" min-width="240">
            <template #default="{ row }">
              <el-tag size="small" type="warning">{{ selectedSet.has(Number(row.id)) ? '已选用' : '仅按款号候选·需人工确认' }}</el-tag>
              <el-tag v-if="row.internal_transaction" size="small" class="internal-tag ml4">内部往来·不计成本</el-tag>
              <div v-if="row.referenced_by_settlements?.length" class="candidate-ref" data-role="candidate-referenced">
                已被结算单引用：{{ row.referenced_by_settlements.join('、') }}
              </div>
              <div class="muted">{{ row.candidate_reason }}</div>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <h4 class="panel-title">合同、付款与发票核验（内部往来灰态）</h4>
      <el-table :data="verificationRows" border size="small" max-height="300" :row-class-name="verificationRowClass">
        <el-table-column label="类型" width="86">
          <template #default="{ row }">{{ kindLabel(row.kind) }}</template>
        </el-table-column>
        <el-table-column prop="doc_no" label="单号" min-width="150" show-overflow-tooltip />
        <el-table-column label="主体" width="82">
          <template #default="{ row }">
            <span class="company-badge" :class="badgeClass(row.source_company_id)">[{{ sourceLabel(row) }}]</span>
          </template>
        </el-table-column>
        <el-table-column label="供应商 / 往来" min-width="170" show-overflow-tooltip>
          <template #default="{ row }">{{ row.party || '—' }}</template>
        </el-table-column>
        <el-table-column label="金额" width="116" align="right">
          <template #default="{ row }">{{ fmt(row.amount) }}</template>
        </el-table-column>
        <el-table-column label="标识" min-width="190">
          <template #default="{ row }">
            <template v-if="row.internal">
              <el-tag size="small" class="internal-tag">内部往来·不计成本</el-tag>
              <el-tag v-if="row.refundVerification" size="small" type="info" class="ml4">退税核验</el-tag>
            </template>
            <span v-else class="muted">{{ row.note || '—' }}</span>
          </template>
        </el-table-column>
      </el-table>
    </template>
    <el-empty v-else :image-size="42" description="请选择订单与成本主体后同步双主体数据" />
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  data: any;
  showCostRows?: boolean;
  selectable?: boolean;
  selectedContractIds?: number[];
  internalIds?: number[];
}>();
const emit = defineEmits<{
  'update:internalIds': [ids: number[]];
  'update:selectedContractIds': [ids: number[]];
}>();

const fmt = (v: unknown) => (v == null ? '—' : Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const money = (v: unknown) => (v == null ? '—' : '¥' + fmt(v));

const missingAvailable = computed(() => props.data?.revenue?.receipts?.some((r: {available_cny?: number | null}) => r.available_cny == null));
const exportLabel = computed(() => props.data?.export_company?.short_name || props.data?.export_company?.name || '出口主体');
const costLabel = computed(() => props.data?.cost_company?.short_name || props.data?.cost_company?.name || '成本主体');
const excludedInternalRows = computed<any[]>(() => props.data?.internal_transactions ?? []);
const excludedTotal = computed(() => excludedInternalRows.value.reduce((sum, row) => sum + Number(row.amount || 0), 0));
const candidateContracts = computed<any[]>(() => [
  ...(props.data?.contracts ?? []).filter((c: any) => c.selection_source === 'MANUAL'),
  ...(props.data?.candidate_contracts ?? []),
]);
function toggleInternal(id: number, checked: boolean) {
  const next = new Set(props.internalIds ?? []);
  if (checked) next.add(id);
  else next.delete(id);
  emit('update:internalIds', [...next]);
}
const selectedSet = computed(() => new Set((props.selectedContractIds ?? []).map(Number)));
function toggleCandidate(id: number, checked: boolean) {
  const next = new Set(selectedSet.value);
  if (checked) next.add(id);
  else next.delete(id);
  emit('update:selectedContractIds', [...next]);
}

function sourceLabel(row: any): string {
  if (row?.source_company_short_name) return row.source_company_short_name;
  if (row?.source_company_name) return row.source_company_name;
  if (Number(row?.source_company_id) === Number(props.data?.export_company?.id)) return exportLabel.value;
  if (Number(row?.source_company_id) === Number(props.data?.cost_company?.id)) return costLabel.value;
  return '—';
}
function badgeClass(companyId: unknown): string {
  if (Number(companyId) === Number(props.data?.export_company?.id)) return 'export';
  if (Number(companyId) === Number(props.data?.cost_company?.id)) return 'cost';
  return 'other';
}

const verificationRows = computed<any[]>(() => {
  const d = props.data;
  if (!d) return [];
  const rows: any[] = [];
  for (const c of d.contracts ?? []) {
    rows.push({
      key: 'contract-' + c.id, kind: 'CONTRACT', doc_no: c.contract_no,
      source_company_id: c.source_company_id, source_company_short_name: c.source_company_short_name,
      source_company_name: c.source_company_name, party: c.supplier_name || c.supplier_short_name,
      amount: c.total_amount, internal: !!c.internal_transaction, note: c.internal_reason || '',
    });
  }
  for (const r of d.reconciliations ?? []) {
    rows.push({
      key: 'reconcile-' + r.id, kind: 'RECONCILIATION', doc_no: r.reconcile_no,
      source_company_id: r.source_company_id, source_company_short_name: r.source_company_short_name,
      source_company_name: r.source_company_name, party: r.supplier_name,
      amount: r.total_amount, internal: !!r.internal_transaction,
      note: r.internal_reason || (r.status === 'PAID' ? '已付·计入' : '未付·不计入'),
    });
  }
  for (const f of d.external_fees?.rows ?? []) {
    rows.push({
      key: 'fee-' + f.id, kind: 'EXTERNAL_FEE', doc_no: f.reconcile_no,
      source_company_id: f.source_company_id, source_company_short_name: f.source_company_short_name,
      source_company_name: f.source_company_name, party: f.supplier_name || f.description,
      amount: f.amount, internal: !!f.internal_transaction, note: f.internal_reason || '无合同费用',
    });
  }
  for (const p of d.payments ?? []) {
    rows.push({
      key: 'payment-' + p.id, kind: 'PAYMENT', doc_no: p.pr_no,
      source_company_id: p.source_company_id, source_company_short_name: p.source_company_short_name,
      source_company_name: p.source_company_name, party: p.factory_name,
      amount: p.amount, internal: !!p.internal_transaction,
      note: p.internal_reason || (p.approval_status || '付款申请'),
    });
  }
  for (const t of d.tax_invoices ?? []) {
    rows.push({
      key: 'tax-' + t.id, kind: 'TAX_INVOICE', doc_no: t.invoice_no,
      source_company_id: t.source_company_id, source_company_short_name: t.source_company_short_name,
      source_company_name: t.source_company_name,
      party: [t.seller_name, t.buyer_name].filter(Boolean).join(' → '),
      amount: t.total_amount, internal: !!t.internal_transaction,
      note: t.internal_reason || '退税核验', refundVerification: true,
    });
  }
  return rows;
});

function kindLabel(kind: string): string {
  return ({
    CONTRACT: '合同', RECONCILIATION: '对账', PAYMENT: '付款', EXTERNAL_FEE: '外部费用', TAX_INVOICE: '退税专票',
  } as Record<string, string>)[kind] ?? kind;
}
const verificationRowClass = ({ row }: { row: any }) => (row.internal ? 'row-internal' : '');
const costRowClass = ({ row }: { row: any }) => (Number(row.included) === 0 ? 'row-internal' : '');
</script>

<style scoped>
.cross-panel { display: flex; flex-direction: column; gap: 10px; }
.summary-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 10px; }
.party-card { border: 1px solid var(--el-border-color-lighter); border-radius: 8px; padding: 10px 12px; background: var(--el-fill-color-lighter); }
.party-export { border-left: 3px solid #2f6fd0; }
.party-cost { border-left: 3px solid #d17a40; }
.party-title { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; margin-bottom: 8px; color: var(--el-text-color-primary); }
.metric-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.metric-grid div { display: flex; flex-direction: column; gap: 2px; font-size: 12px; color: var(--el-text-color-secondary); min-width: 0; }
.metric-grid b { font-size: 13px; color: var(--el-text-color-primary); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.panel-title { margin: 4px 0 0; font-size: 13px; font-weight: 600; color: var(--el-text-color-primary); }
.company-badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 12px; font-weight: 600; line-height: 1.5; border: 1px solid transparent; white-space: nowrap; }
.company-badge.export { background: #e8f1fb; color: #1d5fbf; border-color: #a9c9f5; }
.company-badge.cost { background: #fff2e3; color: #b65c14; border-color: #f3c58f; }
.company-badge.other { background: var(--el-fill-color); color: var(--el-text-color-secondary); border-color: var(--el-border-color-lighter); }
.internal-tag { background: #f4f4f5; color: #8c8f95; border: 1px dashed #cfd1d5; }
.ml4 { margin-left: 4px; }
.audit-block { display: flex; flex-direction: column; gap: 6px; }
.internal-table { opacity: .92; }
.candidate-ref { margin: 4px 0 2px; font-size: 12px; color: #b65c14; font-weight: 600; }
.muted { color: var(--el-text-color-secondary); font-size: 12px; }
:deep(.row-internal) { color: var(--el-text-color-disabled); background: var(--el-fill-color-lighter); }
:deep(.row-internal .cell) { color: var(--el-text-color-disabled); }
</style>
