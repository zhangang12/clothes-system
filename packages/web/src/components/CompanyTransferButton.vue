<template>
  <!-- #210（daisy）：历史未归类单据（company_id IS NULL）以前会连按钮一起无声隐藏，用户以为「改主体」这个功能没上线。
       改成在原位置给一个灰态入口 + 说明，引导先去工作台「历史单据待归类」归类后再改。
       历史共享的样衣/报价 company_id=null 是正式状态（双主体分账前两家共用），保持原状不显示入口。 -->
  <el-tooltip v-if="unclassified" :content="UNCLASSIFIED_HINT" placement="top">
    <!-- disabled 的按钮不派发鼠标事件，el-tooltip 必须靠外层 span 接收 hover -->
    <span class="transfer-pending" data-test="transfer-pending">
      <el-button v-bind="$attrs" disabled>修改公司主体</el-button>
    </span>
  </el-tooltip>
  <el-button v-else-if="available && !hideTrigger" v-bind="$attrs" @click.stop="open" @dblclick.stop>修改公司主体</el-button>
  <el-dialog v-if="visible" v-model="visible" title="修改公司主体" width="min(600px, 94vw)" append-to-body
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving">
    <div class="transfer-form">
      <div class="company-field"><span>当前公司</span><strong>{{ currentCompany?.name }}</strong></div>
      <div class="company-field">
        <label for="transfer-company">改为</label>
        <el-select id="transfer-company" v-model="targetId" aria-label="改为" placeholder="选择公司主体"
          :disabled="saving" @change="changeTarget">
          <el-option v-for="company in targets" :key="company.id" :label="company.name" :value="company.id" />
        </el-select>
      </div>
      <p v-if="loading" role="status">正在核对关联单据…</p>
      <div v-if="error" role="alert" class="notice">
        {{ error }}
        <el-button v-if="!loading && !saving" link type="primary" @click="loadPreview">重新核对</el-button>
      </div>
      <div v-if="preview?.canKeepOrderCompany" class="company-field">
        <span>修改范围</span>
        <el-radio-group v-model="mode" aria-label="修改范围" :disabled="saving" @change="loadPreview">
          <el-radio value="invoice">仅转出口发票，订单留在滔远</el-radio>
          <el-radio value="group">整组转至达泰</el-radio>
        </el-radio-group>
      </div>
      <template v-if="preview && scopeChosen">
        <div v-if="preview.retainedOrders" class="keep-orders">
          <strong>收汇、结汇、扣费及原件随发票归入达泰。</strong>
          <p>采购合同、对账及付款保留在滔远，后续在达泰办理跨公司合并结算。</p>
          <p v-if="preview.retainedOrders.length">滔远原订单　{{ preview.retainedOrders.join('、') }}</p>
        </div>
        <div v-if="preview.retainedInvoices?.length" class="keep-orders">
          <strong>关联的达泰出口发票保留在达泰，不会随本次修改转入滔远。</strong>
          <p>订单及采购合同、对账、付款转入滔远后，后续可在达泰办理跨公司合并结算。</p>
          <p>保留在达泰的出口发票　{{ preview.retainedInvoices.join('、') }}</p>
        </div>
        <div class="document-heading">
          <strong>{{ preview.blockers.length ? '已核对的单据' : '本次修改的单据' }}（{{ preview.documents.length }} 张）</strong>
          <p v-if="!preview.blockers.length">请核对单号。确认后，以下原单将一并归入「{{ preview.toCompany.name }}」，单号保留。</p>
        </div>
        <div class="documents">
          <table v-fit-table>
            <thead><tr><th>单据类型</th><th>单据编号</th></tr></thead>
            <tbody>
              <tr v-for="doc in preview.documents" :key="doc.kind + ':' + doc.id">
                <td>{{ doc.label }}</td><td>{{ doc.no || '#' + doc.id }}<span v-if="doc.kind === kind && String(doc.id) === String(source?.id)" class="current">本单</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <ul v-if="preview.blockers.length" class="notice" role="alert"><li v-for="reason in preview.blockers" :key="reason">{{ reason }}</li></ul>
        <template v-else>
          <label for="transfer-note">更正说明（选填）</label>
          <el-input id="transfer-note" v-model="note" type="textarea" :rows="2" :maxlength="250" :disabled="saving" />
        </template>
      </template>
    </div>
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!canConfirm" @click="submit">
        {{ confirmLabel }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { vFitTable } from '@/utils/tableFit';
import { computed, ref, watch } from 'vue';
import { useRouter, type RouteLocationResolved } from 'vue-router';
import { ElMessage } from 'element-plus';
import { canTransferDocument } from '@i9/types';
import { companyScopeApi, pendingKinds, type PendingKind, type TransferPreview, type TransferSource } from '@/api/companyScope';
import { currentCompany, companyOptions } from '@/utils/companyScope';
import { useAuthStore } from '@/stores/auth';
import { useTabsStore } from '@/stores/tabs';

defineOptions({ inheritAttrs: false });
const props = defineProps<{kind: PendingKind; source?: TransferSource | null; hideTrigger?: boolean; hasUnsavedChanges?: () => boolean}>();
const emit = defineEmits<{ transferred: [] }>();
const auth = useAuthStore();
const router = useRouter();
const targets = computed(() => companyOptions.value.filter(company => company.id !== currentCompany.value?.id));
/** #210：company_id 为 null 的历史未归类单据提示（明确指向工作台入口，避免用户到处找） */
const UNCLASSIFIED_HINT = '历史单据待归类，请先在工作台『历史单据待归类』归类后再改主体';
/** 双主体分账前的历史共享样衣/报价：company_id=null 是设计内状态，不是「待归类」 */
const SHARED_KINDS: readonly PendingKind[] = ['quotation', 'sample_garment'];
const available = computed(() => {
  const doc = props.source;
  if (!doc?.id || !currentCompany.value || Number(doc.company_id) !== currentCompany.value.id || !targets.value.length) return false;
  return !!auth.role && canTransferDocument(props.kind, {
    id: auth.userId ?? 0, role: auth.role, menu_keys: auth.menuKeys,
  }, doc.created_by);
});
/**
 * #210：历史未归类单据给灰态入口 + 说明，不再无声隐藏。
 * 只认「显式 null」——source 还没加载（company_id undefined）时不闪提示；
 * 归类后也无权办理的账号不提示（避免误导成「归类了就能改」）。
 */
const unclassified = computed(() => {
  const doc = props.source;
  if (props.hideTrigger || !doc?.id || doc.company_id !== null) return false;
  if (!currentCompany.value || !targets.value.length) return false;
  if (SHARED_KINDS.includes(props.kind)) return false;
  return !!auth.role && canTransferDocument(props.kind, {
    id: auth.userId ?? 0, role: auth.role, menu_keys: auth.menuKeys,
  }, doc.created_by);
});
const visible = ref(false);
const loading = ref(false);
const saving = ref(false);
const targetId = ref<number>();
const mode = ref<'invoice' | 'group'>();
const note = ref('');
const error = ref('');
const preview = ref<TransferPreview>();
const scopeChosen = computed(() => !preview.value?.canKeepOrderCompany || !!mode.value);
const confirmLabel = computed(() => {
  if (mode.value === 'invoice') return '确认仅转出口发票';
  const count = scopeChosen.value ? preview.value?.documents.length : undefined;
  return count && count > 1 ? '确认修改 ' + count + ' 张单据' : '确认修改';
});
const canConfirm = computed(() => available.value && !loading.value && !saving.value && !!preview.value?.version &&
  scopeChosen.value && (mode.value === 'invoice') === !!preview.value.retainedOrders &&
  !!preview.value.documents.length && !preview.value.blockers.length &&
  preview.value.fromCompany.id === currentCompany.value?.id && preview.value.toCompany.id === targetId.value &&
  targets.value.some(company => company.id === targetId.value));
let sequence = 0;

function open() {
  if (!available.value) return;
  if (props.hasUnsavedChanges?.()) {
    ElMessage.warning('请先保存当前单据的修改，再更正公司主体。');
    return;
  }
  note.value = '';
  error.value = '';
  preview.value = undefined;
  targetId.value = targets.value.length === 1 ? targets.value[0].id : undefined;
  visible.value = true;
  changeTarget();
}
function changeTarget() {
  mode.value = undefined;
  if (targetId.value) void loadPreview();
}
defineExpose({ available, unclassified, open });
watch(() => [props.kind, props.source?.id, props.source?.company_id, currentCompany.value?.id], () => { visible.value = false; });
watch(visible, value => {
  if (!value) { ++sequence; loading.value = false; preview.value = undefined; }
}, { flush: 'sync' });

function errorMessage(cause: any, fallback: string) {
  return cause?.response?.data?.msg || cause?.message || fallback;
}
async function loadPreview() {
  const ticket = ++sequence;
  const target = targetId.value;
  preview.value = undefined;
  error.value = '';
  if (!visible.value || !target || !props.source) return;
  loading.value = true;
  try {
    const { data } = mode.value === 'invoice'
      ? await companyScopeApi.previewTransfer(props.kind, props.source.id, target, true)
      : await companyScopeApi.previewTransfer(props.kind, props.source.id, target);
    if (ticket === sequence) preview.value = data;
  } catch (cause) {
    if (ticket === sequence) error.value = errorMessage(cause, '读取关联单据失败，请重新核对。');
  } finally {
    if (ticket === sequence) loading.value = false;
  }
}
async function submit() {
  const reviewed = preview.value;
  if (!canConfirm.value || !props.source || !reviewed) return;
  saving.value = true;
  error.value = '';
  try {
    const args = [props.kind, props.source.id, reviewed.toCompany.id, reviewed.version, note.value.trim() || undefined] as const;
    const { data } = reviewed.retainedOrders
      ? await companyScopeApi.transfer(...args, true)
      : await companyScopeApi.transfer(...args);
    visible.value = false;
    ElMessage.success(`已将 ${data.count} 张单据归入「${reviewed.toCompany.name}」，可切换至该公司查看。`);
    if (currentCompany.value?.id === reviewed.fromCompany.id) {
      closeTransferredTabs(reviewed);
      emit('transferred');
    }
  } catch (cause: any) {
    if (cause?.response?.status === 409) {
      await loadPreview();
      if (preview.value) error.value = '单据或关联关系已有变化，请重新核对后确认。';
    } else {
      preview.value = undefined;
      error.value = errorMessage(cause, '修改失败，请重新核对。');
    }
  } finally { saving.value = false; }
}

function closeTransferredTabs(reviewed: TransferPreview) {
  // 同一单据可能同时以编辑页、查看页或合同详情查询参数打开。
  const tabs = useTabsStore();
  const affected = new Set(reviewed.documents.map(doc => pendingKinds[doc.kind].menu + ':' + doc.id));
  function includesRoute(route: Pick<RouteLocationResolved, 'name' | 'meta' | 'params' | 'query'>) {
    const id = route.params.id ?? (route.name === 'Contracts' ? route.query.open : undefined);
    return id != null && affected.has(String(route.meta.menu) + ':' + id);
  }
  for (const tab of [...tabs.tabs]) {
    if (includesRoute(router.resolve(tab.path))) tabs.close(tab.path);
  }
  if (includesRoute(router.currentRoute.value)) {
    void router.replace('/' + pendingKinds[props.kind].menu);
  }
}
</script>

<style scoped>
.transfer-form { display: grid; gap: 12px; }
.company-field { display: grid; grid-template-columns: 64px 1fr; align-items: center; gap: 8px; }
.company-field > span, .company-field > label { color: var(--el-text-color-secondary); }
.keep-orders { padding: 10px 12px; border-radius: 4px; background: var(--el-color-primary-light-9); overflow-wrap: anywhere; }
.keep-orders p { margin: 4px 0 0; }
.document-heading { margin-top: 6px; }
.document-heading p { margin: 4px 0 0; color: var(--el-text-color-regular); }
.documents { max-height: min(34vh, 320px); overflow: auto; border: 1px solid var(--el-border-color); border-radius: 4px; }
.documents table { width: 100%; border-collapse: separate; border-spacing: 0; }
.documents th, .documents td { padding: 7px 12px; text-align: left; overflow-wrap: anywhere; }
.documents th { position: sticky; top: 0; background: var(--el-fill-color-light); }
.documents tr + tr td { border-top: 1px solid var(--el-border-color-lighter); }
.current { margin-left: 8px; color: var(--el-color-primary); font-size: 12px; }
.transfer-pending { display: inline-flex; }
.notice { background: var(--el-color-warning-light-9); padding: 9px 14px; color: var(--el-text-color-primary); border-radius: 4px; margin: 0; }
ul.notice { padding-left: 28px; }
</style>
