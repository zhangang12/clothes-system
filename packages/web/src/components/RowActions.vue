<template>
  <div class="row-actions" :class="{ 'doc-toolbar-actions': toolbar }" @click.stop @dblclick.stop>
    <CompanyTransferButton v-if="transferKind" ref="transfer" :kind="transferKind" :source="source"
      hide-trigger @transferred="emit('transferred')" />
    <el-tooltip v-for="(item, index) in direct" :key="item.label" :content="item.hint || item.label" placement="top" :show-after="450" :disabled="!item.hint">
      <span class="action-direct-wrap">
        <button type="button" class="action-direct"
          :class="{ 'is-main': index === 0, 'is-danger': item.danger }"
          :disabled="unavailable(item)" @click="choose(item)">
          <el-icon v-if="item.loading" class="is-loading"><Loading /></el-icon><span class="action-label">{{ item.label }}</span>
        </button>
      </span>
    </el-tooltip>
    <el-dropdown v-if="more.length" ref="dropdown" trigger="click" placement="bottom-end" :persistent="false"
      :max-height="'min(60vh, 380px)'" popper-class="doc-actions-popper" @visible-change="menuOpen = $event" @command="choose">
      <button type="button" class="action-more" @keydown.esc="closeFromTrigger" :aria-label="context ? context + '的更多操作' : '更多操作'">
        更多<el-icon aria-hidden="true"><ArrowDown /></el-icon>
      </button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item v-for="(item, index) in more" :key="item.label" :command="item"
            :disabled="unavailable(item)" :divided="index > 0 && !!item.danger && !more[index - 1].danger"
            :class="{ 'is-danger': item.danger }">
            <span>{{ item.label }}<small v-if="item.hint">{{ item.hint }}</small></span>
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
    <span v-if="!choices.length && !toolbar" class="action-empty">—</span>
  </div>
</template>

<script lang="ts">
export interface RowAction {
  label: string;
  run?: () => unknown;
  hidden?: boolean;
  disabled?: boolean;
  loading?: boolean;
  danger?: boolean;
  confirm?: string;
  hint?: string;
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ElMessageBox, type DropdownInstance } from 'element-plus';
import { ArrowDown, Loading } from '@element-plus/icons-vue';
import type { PendingKind, TransferSource } from '@/api/companyScope';
import CompanyTransferButton from './CompanyTransferButton.vue';

const props = withDefaults(defineProps<{
  items: RowAction[];
  context?: string;
  recordId?: number | string;
  toolbar?: boolean;
  directCount?: number;
  transferKind?: PendingKind;
  source?: TransferSource | null;
}>(), { directCount: 1 });
const emit = defineEmits<{ transferred: [] }>();
const transfer = ref<InstanceType<typeof CompanyTransferButton>>();
const dropdown = ref<DropdownInstance>();
const confirming = ref(false);
const menuOpen = ref(false);
let revision = 0;
watch([() => props.recordId, () => props.source?.id, () => props.context], () => {
  revision++;
  if (menuOpen.value) dropdown.value?.handleClose();
}, { flush: 'sync' });
onBeforeUnmount(() => { revision++; });
function closeFromTrigger(event: KeyboardEvent) {
  const button = event.currentTarget as HTMLButtonElement;
  if (button.getAttribute('aria-expanded') !== 'true') return;
  event.preventDefault();
  event.stopPropagation();
  dropdown.value?.handleClose();
}
const choices = computed(() => {
  const items = props.items.filter(item => !item.hidden);
  const regular = items.filter(item => !item.danger);
  if (transfer.value?.available) regular.push({ label: '修改公司主体', run: () => transfer.value?.open() });
  return regular.concat(items.filter(item => item.danger));
});
const direct = computed(() => choices.value.slice(0, props.directCount)
  .filter((item, index) => index === 0 || !item.danger));
const more = computed(() => choices.value.slice(direct.value.length));
function unavailable(item: RowAction) {
  return !!(item.disabled || item.loading || !item.run || confirming.value);
}
async function choose(item: RowAction) {
  if (unavailable(item)) return;
  if (item.confirm) {
    const original = revision;
    const context = props.context;
    confirming.value = true;
    try {
      await ElMessageBox.confirm(item.confirm, context ? item.label + ' · ' + context : item.label, {
        type: item.danger ? 'error' : 'warning',
        confirmButtonText: item.danger ? item.label : '确认',
        cancelButtonText: '取消',
        confirmButtonClass: item.danger ? 'el-button--danger' : undefined,
      });
    } catch {
      return;
    } finally {
      confirming.value = false;
    }
    const current = choices.value.find(choice => choice.label === item.label);
    if (revision !== original || !current || unavailable(current)) return;
    return current.run?.();
  }
  return item.run?.();
}
</script>
