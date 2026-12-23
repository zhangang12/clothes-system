<template>
  <el-dialog
    v-model="visible"
    width="min(940px, 96vw)"
    append-to-body
    :close-on-click-modal="false"
    :show-close="!busy"
    :close-on-press-escape="!busy"
    title="核对已订材料变更与合同同步"
    destroy-on-close
  >
    <div v-if="plan" class="sync-review">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="本次修改涉及已生成采购合同的材料行。订单用料会按最新值保存并写入变更日志；下方可选择是否同步更新未签章的采购合同。"
      />

      <h4>已订材料改动 · {{ plan.changed_materials.length }} 行</h4>
      <table v-fit-table>
        <thead>
          <tr>
            <th>材料名称</th>
            <th>关联合同</th>
            <th>变更前后</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="m in plan.changed_materials" :key="m.id">
            <td>{{ m.item_name }}</td>
            <td>{{ m.contracts?.join('、') || '—' }}</td>
            <td>
              <div v-for="c in m.changes" :key="c.field">
                {{ c.label }}：{{ c.before }} → <b>{{ c.after }}</b>
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      <h4>涉及采购合同 · {{ plan.effects.length }} 份</h4>
      <p v-if="!plan.effects.length" class="muted-tip">
        本次修改未涉及采购合同的数量或单价变化，确认后仅更新订单用料与生产通知单。
      </p>
      <template v-else>
        <p class="muted-tip">
          勾选「同步」将按订单最新耗用/单价更新合同明细与总额；已推送但未盖章的合同会自动撤回为草稿并标记改版，核对后需重新推送工厂盖章。已盖章、已发货、已对账或已付款的合同受保护保留原记录。
        </p>
        <table v-fit-table>
          <thead>
            <tr>
              <th>合同编号</th>
              <th>数量 / 单价变化</th>
              <th>处理方式</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in plan.effects" :key="c.id">
              <td>
                <div>{{ c.no }}</div>
                <small class="status-sub">{{ statusLabel(c.status) }}</small>
              </td>
              <td>
                <div v-for="l in c.changes" :key="l.id" class="change-line">
                  <span>{{ l.name }}</span>
                  <span v-if="l.after == null || l.before !== l.after">
                    　数量 {{ l.before }} → <b>{{ l.after ?? '另核' }}</b> {{ l.unit }}
                    <span v-if="l.after != null && l.after !== l.before" :class="l.after > l.before ? 'delta-up' : 'delta-down'">
                      （{{ l.after > l.before ? '+' : '' }}{{ fmtDelta(l.after - l.before) }}）
                    </span>
                  </span>
                  <span v-if="l.priceAfter != null && l.priceBefore != null && Math.abs(l.priceAfter - l.priceBefore) > 1e-6">
                    　单价 {{ fmtPrice(l.priceBefore) }} → <b>{{ fmtPrice(l.priceAfter) }}</b>
                  </span>
                </div>
                <div v-for="s in c.suggestions" :key="s" class="suggestion-line">{{ s }}</div>
              </td>
              <td v-if="!c.safe" class="protected-cell">
                <el-tag type="warning" size="small">保留原合同</el-tag>
                <div class="protected-tip">已生效合同或需手工核对，原合同保持不变；如需增补请去该合同建「补料合同」</div>
              </td>
              <td v-else>
                <el-checkbox v-model="chosen" :value="c.id">{{ actionLabel(c) }}</el-checkbox>
                <div class="total-line">同步后金额 {{ Number(c.total).toFixed(2) }} {{ c.currency || 'CNY' }}</div>
              </td>
            </tr>
          </tbody>
        </table>
      </template>
    </div>

    <template #footer>
      <el-button :disabled="busy" @click="visible = false">返回修改</el-button>
      <el-button v-if="plan" type="primary" :loading="busy" @click="submit">
        确认保存{{ chosen.length ? '并同步 ' + chosen.length + ' 份合同' : '（仅更新订单）' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { ElMessage } from 'element-plus';
import { vFitTable } from '@/utils/tableFit';
import { orderApi } from '@/api/order';

const props = defineProps<{ orderId: number }>();
const emit = defineEmits<{ saved: [result: any] }>();

const visible = ref(false);
const busy = ref(false);
const plan = ref<any>(null);
const chosen = ref<number[]>([]);
let pendingMaterials: Array<Record<string, unknown>> = [];
let pendingExpectEmpty = false;

const statusLabel = (s: string) =>
  ({
    DRAFT: '草稿',
    PUSHED: '已推送（未盖章）',
    STAMPED: '已盖章',
    SHIPPING: '出货中',
    RECONCILED: '已对账',
    COMPLETED: '已完成',
  })[s] || s;

const actionLabel = (c: any) => (c.status === 'PUSHED' ? '撤回推送并同步合同' : '同步更新草稿合同');
const fmtDelta = (n: number) => String(Number(n.toFixed(4)));
const fmtPrice = (n: number) => Number(n).toFixed(4).replace(/\.?0+$/, '');

function open(materials: Array<Record<string, unknown>>, expectEmpty: boolean, data: any) {
  pendingMaterials = materials;
  pendingExpectEmpty = expectEmpty;
  plan.value = data;
  // 默认勾选所有可安全同步的未签合同，用户也可主动取消仅改订单
  chosen.value = (data?.effects ?? []).filter((e: any) => e.safe).map((e: any) => Number(e.id));
  visible.value = true;
}

async function submit() {
  if (busy.value || !plan.value?.token) return;
  busy.value = true;
  try {
    const res: any = await orderApi.updateMaterials(props.orderId, pendingMaterials, pendingExpectEmpty, {
      token: plan.value.token,
      sync: chosen.value,
    });
    const data = res?.data ?? res;
    if (data?.needs_confirm) {
      plan.value = data;
      chosen.value = (data?.effects ?? []).filter((e: any) => e.safe).map((e: any) => Number(e.id));
      ElMessage.warning('订单材料或合同状态已变化，请重新核对后确认');
      return;
    }
    visible.value = false;
    emit('saved', data);
  } catch (e: any) {
    if (e?.response?.status === 409) {
      try {
        const refreshed: any = await orderApi.updateMaterials(props.orderId, pendingMaterials, pendingExpectEmpty, { preview: true });
        const d = refreshed?.data ?? refreshed;
        if (d?.needs_confirm) {
          plan.value = d;
          chosen.value = (d?.effects ?? []).filter((x: any) => x.safe).map((x: any) => Number(x.id));
        }
      } catch { /* ignore */ }
      ElMessage.warning(e?.response?.data?.msg || '订单材料或相关合同已有变化，请重新核对');
    } else {
      ElMessage.error(e?.response?.data?.msg || '保存失败');
    }
  } finally {
    busy.value = false;
  }
}

defineExpose({ open });
</script>

<style scoped>
.sync-review { display: grid; gap: 12px; }
.sync-review h4 { margin: 4px 0 0; font-size: 14px; color: var(--el-text-color-primary); }
.sync-review table { width: 100%; border-collapse: collapse; font-size: 13px; }
.sync-review th, .sync-review td { border: 1px solid var(--el-border-color-lighter); padding: 7px 10px; text-align: left; vertical-align: top; }
.sync-review th { background: var(--el-fill-color-light); font-weight: 600; }
.muted-tip { margin: 0; font-size: 13px; color: var(--el-text-color-secondary); }
.status-sub { color: var(--el-text-color-secondary); }
.change-line { line-height: 1.6; }
.delta-up { color: var(--el-color-danger); font-weight: 600; }
.delta-down { color: var(--el-color-success); font-weight: 600; }
.suggestion-line { color: var(--el-color-warning-dark-2); font-size: 12px; margin-top: 2px; }
.protected-cell { max-width: 260px; }
.protected-tip { font-size: 12px; color: var(--el-text-color-secondary); margin-top: 4px; line-height: 1.45; }
.total-line { font-size: 12px; color: var(--el-text-color-secondary); margin-top: 2px; }
</style>
