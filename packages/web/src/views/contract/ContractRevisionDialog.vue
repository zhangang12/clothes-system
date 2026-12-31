<template>
  <el-dialog
    v-model="visible"
    :title="dialogTitle"
    width="min(1120px, 95vw)"
    top="3vh"
    append-to-body
    destroy-on-close
    class="cr-dialog"
    @closed="onClosed"
  >
    <div v-loading="loading">
      <!-- 模式 A：发起合同明细/单价变更 -->
      <template v-if="mode === 'submit' && contract">
        <div class="cr-head-bar">
          <span>合同编号：<b>{{ contract.contract_no }}</b></span>
          <span>类型：{{ typeLabel(contract.type) }}</span>
          <span>当前总额：<b>{{ contract.currency || 'CNY' }} {{ oldTotal.toFixed(2) }}</b></span>
          <span class="cr-arrow">→</span>
          <span>
            变更后总额：
            <b :class="{ 'cr-up': diffTotal > 0.005, 'cr-down': diffTotal < -0.005 }">
              {{ contract.currency || 'CNY' }} {{ newTotal.toFixed(2) }}
            </b>
            <span v-if="Math.abs(diffTotal) > 0.005" class="cr-diff">
              （{{ diffTotal > 0 ? '+' : '' }}{{ diffTotal.toFixed(2) }}）
            </span>
          </span>
        </div>

        <el-alert
          v-if="reconciledBatchCount > 0"
          type="info"
          show-icon
          :closable="false"
          style="margin-bottom: 10px"
          :title="`本合同已有 ${reconciledBatchCount} 个已对账发货批次，其历史对账单与发票金额保持不变；如需按新单价重新对账，请先将未开票对账单退回合同。`"
        />

        <div class="cr-table-ops">
          <el-button size="small" @click="addLine">添加明细行</el-button>
          <span class="cr-op-tip">已有发货记录的明细行可调整单价与数量，不可删除；提交后须经主管审批生效，生效后门户将自动通知工厂。</span>
        </div>

        <el-table :data="rows" border size="small" max-height="min(420px, 46vh)">
          <el-table-column type="index" label="#" width="42" align="center" />
          <el-table-column label="品名" min-width="150">
            <template #default="{ row }">
              <div class="cr-name-cell">
                <el-input v-model="row.item_name" size="small" placeholder="必填" />
                <el-tag v-if="row._shipped" size="small" type="info" effect="plain">已发货</el-tag>
                <el-tag v-else-if="!row.id" size="small" type="success" effect="plain">新增</el-tag>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="款号" width="120">
            <template #default="{ row }"><el-input v-model="row.style_no" size="small" /></template>
          </el-table-column>
          <el-table-column v-if="!isProcess" label="规格" width="110">
            <template #default="{ row }"><el-input v-model="row.spec" size="small" /></template>
          </el-table-column>
          <el-table-column v-if="!isProcess" label="颜色" width="90">
            <template #default="{ row }"><el-input v-model="row.color" size="small" /></template>
          </el-table-column>
          <el-table-column v-if="!isProcess" label="尺码" width="76">
            <template #default="{ row }"><el-input v-model="row.size" size="small" /></template>
          </el-table-column>
          <el-table-column label="单位" width="70">
            <template #default="{ row }"><el-input v-model="row.unit" size="small" /></template>
          </el-table-column>
          <el-table-column label="数量" width="110">
            <template #default="{ row }">
              <el-input-number v-model="row.qty" :min="0.0001" :precision="2" :controls="false" size="small" style="width:100%" />
            </template>
          </el-table-column>
          <el-table-column label="单价" width="120">
            <template #default="{ row }">
              <el-input-number v-model="row.unit_price" :min="0" :precision="4" :controls="false" size="small" style="width:100%" />
            </template>
          </el-table-column>
          <el-table-column label="小计" width="106" align="right">
            <template #default="{ row }">
              <span class="cr-num">{{ lineAmount(row).toFixed(2) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="交期" width="136">
            <template #default="{ row }">
              <el-date-picker v-model="row.delivery_date" type="date" value-format="YYYY-MM-DD" size="small" style="width:100%" />
            </template>
          </el-table-column>
          <el-table-column label="备注" min-width="110">
            <template #default="{ row }"><el-input v-model="row.remark" size="small" /></template>
          </el-table-column>
          <el-table-column label="操作" width="66" align="center" fixed="right">
            <template #default="{ row, $index }">
              <el-button
                link
                type="danger"
                size="small"
                :disabled="row._shipped || rows.length <= 1"
                :title="row._shipped ? '该行已有发货记录，不可删除' : '删除此行'"
                @click="removeLine($index)"
              >删除</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div class="cr-form-area">
          <div v-if="unreconciledBatchCount > 0" class="cr-sync-row">
            <el-checkbox v-model="syncUnreconciled">
              同步按变更后的单价重算本合同尚未对账的 {{ unreconciledBatchCount }} 个发货批次
            </el-checkbox>
          </div>
          <el-form label-width="82px" style="margin-top: 10px">
            <el-form-item label="变更原因" required>
              <el-input
                v-model="reason"
                type="textarea"
                :rows="2"
                maxlength="300"
                show-word-limit
                placeholder="请写明单价或明细调整原因，审批通过后将同步通知供应商并留存记录"
              />
            </el-form-item>
          </el-form>
        </div>
      </template>

      <!-- 模式 B：查看 / 主管审批待审变更 -->
      <template v-else-if="mode === 'review' && contract && revision">
        <el-descriptions :column="3" border size="small" style="margin-bottom: 12px">
          <el-descriptions-item label="合同编号">{{ contract.contract_no }}</el-descriptions-item>
          <el-descriptions-item label="提交人">{{ revision.actor_name || '—' }}</el-descriptions-item>
          <el-descriptions-item label="提交时间">{{ fmtDateTime(revision.created_at) }}</el-descriptions-item>
          <el-descriptions-item label="原合同总额">{{ contract.currency || 'CNY' }} {{ Number(revision.details?.old_total ?? 0).toFixed(2) }}</el-descriptions-item>
          <el-descriptions-item label="变更后总额">
            <b>{{ contract.currency || 'CNY' }} {{ Number(revision.details?.new_total ?? 0).toFixed(2) }}</b>
          </el-descriptions-item>
          <el-descriptions-item label="总额差额">
            <span :class="{ 'cr-up': Number(revision.details?.diff_total ?? 0) > 0, 'cr-down': Number(revision.details?.diff_total ?? 0) < 0 }">
              {{ Number(revision.details?.diff_total ?? 0) > 0 ? '+' : '' }}{{ Number(revision.details?.diff_total ?? 0).toFixed(2) }}
            </span>
          </el-descriptions-item>
          <el-descriptions-item label="未对账批次">
            {{ revision.sync_unreconciled_shipments ? '审批后同步按新单价重算未对账发货批次' : '不重算既有发货批次，仅对后续新发货生效' }}
          </el-descriptions-item>
          <el-descriptions-item label="变更原因" :span="2">{{ revision.reason }}</el-descriptions-item>
        </el-descriptions>

        <div class="cr-section-label">变更明细对照</div>
        <el-table :data="reviewDiffRows" border size="small" max-height="min(360px, 42vh)">
          <el-table-column label="类型" width="76" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.kind === 'changed'" size="small" type="warning">修改</el-tag>
              <el-tag v-else-if="row.kind === 'added'" size="small" type="success">新增</el-tag>
              <el-tag v-else size="small" type="danger">删除</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="item_name" label="品名" min-width="140" />
          <el-table-column prop="beforeText" label="变更前" min-width="190" />
          <el-table-column prop="afterText" label="变更后" min-width="190" />
          <el-table-column prop="summary" label="变更说明" min-width="200" />
        </el-table>

        <el-form v-if="canReview" label-width="82px" style="margin-top: 12px">
          <el-form-item label="审批说明">
            <el-input
              v-model="reviewRemark"
              type="textarea"
              :rows="2"
              maxlength="300"
              show-word-limit
              placeholder="通过时可选填；驳回时必填驳回原因"
            />
          </el-form-item>
        </el-form>
      </template>
    </div>

    <template #footer>
      <div class="cr-footer">
        <template v-if="mode === 'submit'">
          <el-button @click="visible = false">取消</el-button>
          <el-button type="primary" :loading="submitting" @click="doSubmit">提交主管审批</el-button>
        </template>
        <template v-else-if="mode === 'review'">
          <el-button @click="visible = false">关闭</el-button>
          <el-button v-if="canCancel" plain type="warning" :loading="submitting" @click="doCancel">撤回变更</el-button>
          <el-button v-if="canReview" plain type="danger" :loading="submitting" @click="doReject">驳回变更</el-button>
          <el-button v-if="canReview" type="primary" :loading="submitting" @click="doApprove">通过并生效</el-button>
        </template>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { UserRole } from '@i9/types';
import { contractApi } from '@/api/contract';
import { errToast } from '@/api';
import { useAuthStore } from '@/stores/auth';
import { fmtDateTime } from '@/utils/format';

const emit = defineEmits<{ done: [] }>();
const authStore = useAuthStore();

const visible = ref(false);
const mode = ref<'submit' | 'review'>('submit');
const loading = ref(false);
const submitting = ref(false);

const contract = ref<any>(null);
const revision = ref<any>(null);
const rows = ref<any[]>([]);
const reason = ref('');
const syncUnreconciled = ref(true);
const reviewRemark = ref('');

const isProcess = computed(() => contract.value?.type === 'PROCESS');
const canReview = computed(() => authStore.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR));
const canCancel = computed(() => {
  if (!revision.value || revision.value.state !== 'PENDING') return false;
  return canReview.value || Number(revision.value.actor_id) === Number(authStore.userId);
});

const dialogTitle = computed(() => {
  if (mode.value === 'review') return `审批合同明细/单价变更 · ${contract.value?.contract_no ?? ''}`;
  return `变更合同明细/单价 · ${contract.value?.contract_no ?? ''}`;
});

const typeLabel = (t?: string) =>
  ({ MATERIAL: '材料合同', PROCESS: '加工合同', SUPPLEMENT: '补料合同' } as Record<string, string>)[t ?? ''] ?? (t || '');

const oldTotal = computed(() => Number(contract.value?.total_amount ?? 0));
const lineAmount = (r: any) => +(((Number(r.unit_price) || 0) * (Number(r.qty) || 0)).toFixed(4));
const newTotal = computed(() => +rows.value.reduce((s, r) => s + lineAmount(r), 0).toFixed(4));
const diffTotal = computed(() => +(newTotal.value - oldTotal.value).toFixed(4));

const activeShipments = computed(() => (contract.value?.shipments ?? []).filter((s: any) => s.approval_status !== 'REJECTED'));
const reconciledBatchCount = computed(() => activeShipments.value.filter((s: any) => !!s.reconcile_id).length);
const unreconciledBatchCount = computed(() => activeShipments.value.filter((s: any) => !s.reconcile_id).length);

const fmtLineSummary = (m: any) => {
  if (!m) return '—';
  const parts = [`数量 ${Number(m.qty)}`, `单价 ${Number(m.unit_price).toFixed(4)}`, `小计 ${Number(m.amount).toFixed(2)}`];
  if (m.color) parts.push(`颜色 ${m.color}`);
  if (m.size) parts.push(`尺码 ${m.size}`);
  return parts.join(' / ');
};

const reviewDiffRows = computed(() => {
  const diff = revision.value?.details?.diff;
  if (!diff) return [];
  const out: Array<{ kind: 'changed' | 'added' | 'removed'; item_name: string; beforeText: string; afterText: string; summary: string }> = [];
  for (const ch of diff.changed ?? []) {
    out.push({
      kind: 'changed',
      item_name: ch.item_name || ch.after?.item_name || '—',
      beforeText: fmtLineSummary(ch.before),
      afterText: fmtLineSummary(ch.after),
      summary: Array.isArray(ch.changes) ? ch.changes.join('；') : '明细已调整',
    });
  }
  for (const ad of diff.added ?? []) {
    out.push({
      kind: 'added',
      item_name: ad.item_name || '—',
      beforeText: '—',
      afterText: fmtLineSummary(ad),
      summary: '新增明细行',
    });
  }
  for (const rm of diff.removed ?? []) {
    out.push({
      kind: 'removed',
      item_name: rm.item_name || '—',
      beforeText: fmtLineSummary(rm),
      afterText: '—',
      summary: '删除未发货明细行',
    });
  }
  return out;
});

function shippedMaterialIds(detail: any): Set<number> {
  const set = new Set<number>();
  for (const s of detail?.shipments ?? []) {
    if (s.approval_status === 'REJECTED') continue;
    for (const it of s.items ?? []) {
      if (it.material_id != null) set.add(Number(it.material_id));
    }
  }
  return set;
}

function hydrateRows(detail: any) {
  const shippedIds = shippedMaterialIds(detail);
  rows.value = (detail.materials ?? []).map((m: any) => ({
    id: m.id != null ? Number(m.id) : undefined,
    item_name: m.item_name ?? '',
    spec: m.spec ?? '',
    puller: m.puller ?? '',
    zipper_teeth: m.zipper_teeth ?? '',
    code_band: m.code_band ?? '',
    color: m.color ?? '',
    size: m.size ?? '',
    style_no: m.style_no ?? '',
    unit: m.unit ?? '',
    qty: Number(m.qty) || 0,
    unit_price: Number(m.unit_price) || 0,
    delivery_date: m.delivery_date ? String(m.delivery_date).slice(0, 10) : '',
    photo_url: m.photo_url ?? '',
    qty_source: m.qty_source ?? '',
    remark: m.remark ?? '',
    _shipped: m.id != null && shippedIds.has(Number(m.id)),
  }));
}

function addLine() {
  rows.value.push({
    id: undefined,
    item_name: '',
    spec: '',
    puller: '',
    zipper_teeth: '',
    code_band: '',
    color: '',
    size: '',
    style_no: contract.value?.style_nos ? String(contract.value.style_nos).split(',')[0].trim() : '',
    unit: isProcess.value ? '件' : '',
    qty: 1,
    unit_price: 0,
    delivery_date: contract.value?.delivery_deadline ? String(contract.value.delivery_deadline).slice(0, 10) : '',
    photo_url: '',
    qty_source: '变更补加',
    remark: '',
    _shipped: false,
  });
}

function removeLine(idx: number) {
  if (rows.value.length <= 1 || rows.value[idx]?._shipped) return;
  rows.value.splice(idx, 1);
}

async function openSubmit(contractId: number) {
  mode.value = 'submit';
  visible.value = true;
  loading.value = true;
  reason.value = '';
  syncUnreconciled.value = true;
  try {
    const res: any = await contractApi.get(contractId);
    const d = res?.data ?? res;
    contract.value = d;
    revision.value = d.pending_revision ?? null;
    if (d.pending_revision) {
      mode.value = 'review';
      reviewRemark.value = '';
    } else {
      hydrateRows(d);
    }
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '加载合同明细失败');
    visible.value = false;
  } finally {
    loading.value = false;
  }
}

async function openReview(contractId: number) {
  mode.value = 'review';
  visible.value = true;
  loading.value = true;
  reviewRemark.value = '';
  try {
    const res: any = await contractApi.get(contractId);
    const d = res?.data ?? res;
    contract.value = d;
    revision.value = d.pending_revision ?? null;
    if (!revision.value) {
      ElMessage.info('该合同当前没有待审批的变更申请');
      visible.value = false;
    }
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '加载待审变更失败');
    visible.value = false;
  } finally {
    loading.value = false;
  }
}

async function doSubmit() {
  if (submitting.value || !contract.value) return;
  if (!reason.value.trim()) {
    ElMessage.warning('请填写合同变更原因');
    return;
  }
  for (let i = 0; i < rows.value.length; i++) {
    const r = rows.value[i];
    if (!String(r.item_name ?? '').trim()) {
      ElMessage.warning(`第 ${i + 1} 行品名不能为空`);
      return;
    }
    if (!(Number(r.qty) > 0)) {
      ElMessage.warning(`第 ${i + 1} 行数量必须大于 0`);
      return;
    }
    if (!(Number(r.unit_price) >= 0)) {
      ElMessage.warning(`第 ${i + 1} 行单价不能为负数`);
      return;
    }
  }
  submitting.value = true;
  try {
    const materials = rows.value.map((r, idx) => ({
      ...(r.id != null ? { id: Number(r.id) } : {}),
      sort_order: idx,
      item_name: String(r.item_name).trim(),
      ...(r.spec ? { spec: r.spec } : {}),
      ...(r.puller ? { puller: r.puller } : {}),
      ...(r.zipper_teeth ? { zipper_teeth: r.zipper_teeth } : {}),
      ...(r.code_band ? { code_band: r.code_band } : {}),
      ...(r.color ? { color: r.color } : {}),
      ...(r.size ? { size: r.size } : {}),
      ...(r.style_no ? { style_no: r.style_no } : {}),
      ...(r.unit ? { unit: r.unit } : {}),
      ...(r.delivery_date ? { delivery_date: r.delivery_date } : {}),
      ...(r.photo_url ? { photo_url: r.photo_url } : {}),
      ...(r.qty_source ? { qty_source: r.qty_source } : {}),
      ...(r.remark ? { remark: r.remark } : {}),
      qty: Number(r.qty),
      unit_price: Number(r.unit_price),
    }));
    await contractApi.submitRevision(Number(contract.value.id), {
      reason: reason.value.trim(),
      sync_unreconciled_shipments: syncUnreconciled.value,
      materials,
    });
    ElMessage.success('合同变更申请已提交，请等待主管审批生效');
    visible.value = false;
    emit('done');
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '提交变更失败');
  } finally {
    submitting.value = false;
  }
}

async function doApprove() {
  if (submitting.value || !contract.value || !revision.value) return;
  submitting.value = true;
  try {
    await ElMessageBox.confirm(
      `确认批准本次合同变更？生效后合同总额将由 ${oldTotal.value.toFixed(2)} 更新为 ${Number(revision.value.details?.new_total ?? 0).toFixed(2)}，并同步通知供应商门户。`,
      '审批通过',
      { confirmButtonText: '确认通过并生效', cancelButtonText: '取消', type: 'warning' },
    );
  } catch { submitting.value = false; return; }
  try {
    const res: any = await contractApi.approveRevision(
      Number(contract.value.id),
      Number(revision.value.id),
      reviewRemark.value.trim() || undefined,
    );
    const synced = (res?.data ?? res)?.synced_shipments?.length ?? 0;
    ElMessage.success(synced ? `合同变更已生效，已同步重算 ${synced} 个未对账发货批次` : '合同变更已生效');
    visible.value = false;
    emit('done');
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '审批失败');
  } finally {
    submitting.value = false;
  }
}

async function doReject() {
  if (submitting.value || !contract.value || !revision.value) return;
  if (!reviewRemark.value.trim()) {
    ElMessage.warning('驳回时请填写驳回原因');
    return;
  }
  submitting.value = true;
  try {
    await contractApi.rejectRevision(Number(contract.value.id), Number(revision.value.id), reviewRemark.value.trim());
    ElMessage.success('已驳回本次合同变更申请');
    visible.value = false;
    emit('done');
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '驳回失败');
  } finally {
    submitting.value = false;
  }
}

async function doCancel() {
  if (submitting.value || !contract.value || !revision.value) return;
  submitting.value = true;
  try {
    await ElMessageBox.confirm('确认撤回本次待审批的合同变更申请？', '撤回变更', {
      confirmButtonText: '确认撤回',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch { submitting.value = false; return; }
  try {
    await contractApi.cancelRevision(Number(contract.value.id), Number(revision.value.id));
    ElMessage.success('已撤回变更申请');
    visible.value = false;
    emit('done');
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '撤回失败');
  } finally {
    submitting.value = false;
  }
}

function onClosed() {
  contract.value = null;
  revision.value = null;
  rows.value = [];
  reason.value = '';
  reviewRemark.value = '';
}

defineExpose({ openSubmit, openReview });
</script>

<style scoped>
.cr-head-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 10px 14px;
  margin-bottom: 10px;
  background: var(--el-fill-color-lighter);
  border-radius: 6px;
  font-size: 13px;
}
.cr-arrow { color: var(--el-text-color-secondary); font-weight: 700; }
.cr-up { color: #b45309; }
.cr-down { color: #15803d; }
.cr-diff { font-size: 12px; color: var(--el-text-color-secondary); }
.cr-table-ops {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 8px;
}
.cr-op-tip { font-size: 12px; color: var(--el-text-color-secondary); }
.cr-name-cell { display: flex; align-items: center; gap: 6px; }
.cr-num { font-variant-numeric: tabular-nums; font-weight: 600; }
.cr-form-area { margin-top: 12px; }
.cr-sync-row { padding: 6px 10px; background: #f0f6ff; border: 1px solid #cce0ff; border-radius: 6px; }
.cr-section-label { font-size: 13px; font-weight: 600; color: #1e3a5f; margin-bottom: 8px; }
.cr-footer { display: flex; justify-content: flex-end; gap: 8px; }
</style>
