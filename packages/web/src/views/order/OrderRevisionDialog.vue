<template>
  <el-dialog
    v-model="visible"
    width="min(930px, 96vw)"
    append-to-body
    :close-on-click-modal="false"
    :title="historyMode ? '订单变更记录' : '核对订单变更'"
    destroy-on-close
  >
    <div v-if="historyMode && records.length" class="records">
      <el-select v-model="index" style="width: min(460px, 100%)">
        <el-option
          v-for="(item, i) in records"
          :key="item.id"
          :value="i"
          :label="fmtDateTime(item.created_at) + '　' + item.actor + '　' + stateName(item.state)"
        />
      </el-select>
      <span v-if="record?.reviewer">{{ record.reviewer }} · {{ fmtDateTime(record.reviewed_at) }}</span>
    </div>
    <div v-if="view" class="review">
      <el-alert
        v-if="!historyMode && view.approval"
        type="warning"
        :closable="false"
        title="本次变更需审批。审批通过前，订单和合同保持原样。"
      />
      <table v-fit-table>
        <thead>
          <tr>
            <th>变更项目</th>
            <th>原订单</th>
            <th>变更后</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in differences" :key="r[0]">
            <td>{{ r[0] }}</td>
            <td>{{ r[1] }}</td>
            <td>{{ r[2] }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="+view.progress.shipped || +view.progress.invoices || +view.progress.settlements">
        已出货 {{ view.progress.shipped }} 件，出口发票 {{ view.progress.invoices }} 张，结算单
        {{ view.progress.settlements }} 张。已发生的记录保持原值，请核对差额。
      </p>
      <template v-if="view.usage.length">
        <h4>用料变化</h4>
        <table v-fit-table>
          <thead>
            <tr>
              <th>材料</th>
              <th>原采购量</th>
              <th>新需求</th>
              <th>新采购量</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(u, i) in view.usage" :key="i">
              <td>{{ u.name }}</td>
              <td>{{ u.before }}</td>
              <td>{{ u.need }}</td>
              <td>{{ u.after }} {{ u.unit }} {{ u.after !== u.need ? '（保留人工调整）' : '' }}</td>
            </tr>
          </tbody>
        </table>
      </template>
      <h4>涉及合同 · {{ view.effects.length }} 份</h4>
      <p v-if="!view.effects.length">无需同步合同数量。订单单价和交期不会覆盖合同约定。</p>
      <template v-else>
        <p v-if="!historyMode">
          只同步勾选的合同数量和金额。已推送的合同将撤回至草稿，核对后需重新推送。其余合同保留原值。
        </p>
        <table v-fit-table>
          <thead>
            <tr>
              <th>合同编号</th>
              <th>数量变化</th>
              <th>处理方式</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in view.effects" :key="c.id">
              <td>
                {{ c.no }}<br /><small>{{ label(c.status) }}</small>
              </td>
              <td>
                <div v-for="l in c.changes" :key="l.id">
                  {{ l.name }}　{{ l.before }} → {{ l.after ?? '另核' }} {{ l.unit }}
                </div>
                <div v-for="s in c.suggestions" :key="s">{{ s }}</div>
              </td>
              <td v-if="!c.safe">保留原合同，另核差额</td>
              <td v-else-if="historyMode">{{ view.sync?.includes(c.id) ? action(c) : '保留原合同' }}</td>
              <td v-else>
                <el-checkbox v-model="chosen" :value="c.id">{{ action(c) }}</el-checkbox>
                <div>同步后金额 {{ Number(c.total).toFixed(2) }} {{ c.currency }}</div>
              </td>
            </tr>
          </tbody>
        </table>
      </template>
    </div>
    <el-empty v-else description="暂无变更记录" />
    <template #footer>
      <el-button :disabled="busy" @click="visible = false">{{ historyMode ? '关闭' : '返回修改' }}</el-button>
      <template v-if="historyMode && record?.state === 'PENDING'">
        <el-button :loading="busy" @click="review('cancel')">{{ canReview ? '退回变更' : '撤回变更' }}</el-button>
        <el-button v-if="canReview" :loading="busy" type="primary" @click="review('approve')">批准变更</el-button>
      </template>
      <el-button v-else-if="!historyMode && view" type="primary" :loading="busy" @click="submit">
        {{ view.approval ? '提交审批' : '确认保存'
        }}{{ chosen.length ? '并同步 ' + chosen.length + ' 份合同' : '' }}
      </el-button>
    </template>
  </el-dialog>
</template>
<script setup lang="ts">
import { vFitTable } from '@/utils/tableFit';
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { orderApi } from '@/api/order';
import { fmtDateTime } from '@/utils/format';
import { poAmounts, poPrice } from './customerPo';
const props = defineProps<{ orderId: number; canReview: boolean; factories?: any[] }>();
const emit = defineEmits<{ saved: [] }>();
const visible = ref(false),
  historyMode = ref(false),
  busy = ref(false),
  index = ref(0);
const chosen = ref<number[]>([]),
  records = ref<any[]>([]),
  plan = ref<any>(),
  payload = ref<any>();
const record = computed(() => records.value[index.value]);
const view = computed<any>(() => (historyMode.value ? record.value?.details : plan.value));
const stateName = (s: string) => ({ PENDING: '待审批', APPLIED: '已生效', CANCELLED: '已退回或撤回' })[s] || s;
const label = (s: string) =>
  ({
    DRAFT: '草稿',
    PUSHED: '已推送',
    STAMPED: '已盖章',
    SHIPPING: '出货中',
    RECONCILED: '已对账',
    COMPLETED: '已完成',
  })[s] || s;
const action = (c: any) => (c.status === 'PUSHED' ? '撤回推送并同步' : '同步草稿');
const keys: Record<string, string> = {
  customer_po: 'PO号', bds_order_no: 'BDS订单号',
  factory_id: '加工厂',
  currency: '币种',
  unit_price: '单品单价',
  qty_total: '大货总数量',
  total_amount: '订单金额',
  delivery_date: '约定交期',
  remark: '备注',
  att_po: '客人 PO 原件',
  att_artwork: '彩稿',
  att_sizechart: '尺寸表',
  att_board: '纸板',
  att_packing: '包装资料',
  att_filling: '填充量',
};
function cells(mx: any) {
  const result = new Map<string, number>();
  for (const r of mx?.rows ?? []) {
    (r.qtys ?? [r.qty]).forEach((n: any, i: number) => {
      const p = mx?.pos?.[i];
      const name = [
        p?.po_no || r.po || 'PO ' + (i + 1),
        p?.destination,
        p?.consignee,
        r.style_no || r.style,
        r.color,
        r.size,
        r.article,
      ]
        .filter(Boolean)
        .join(' / ');
      result.set(name, (result.get(name) || 0) + Number(n || 0));
    });
  }
  return result;
}
function show(k: string, v: any, row: any) {
  if (v == null || v === '') return '—';
  if (k === 'total_amount' || k === 'unit_price')
    return (
      row.currency + ' ' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
    );
  if (k === 'qty_total') return Number(v).toLocaleString('en-US') + ' 件';
  if (k === 'factory_id') return props.factories?.find((f: any) => Number(f.id) === Number(v))?.name || '#' + v;
  return v;
}
function priceSummary(order:any) {
  const byPo = new Map<string, string>();
  const prices = (order.matrix?.pos ?? []).map((p:any, i:number) => {
    const price = poPrice(p.unit_price === undefined ? order.unit_price : p.unit_price, p.currency ?? order.currency);
    byPo.set(p.po_no || '第 '+(i+1)+' 列', price.currency+' '+showPrice(price.unit_price));
    return price;
  });
  const rows = order.matrix?.rows ?? [];
  const totals = rows.every((r:any)=>Array.isArray(r.qtys) && r.qtys.length===prices.length)
    ? poAmounts(prices,rows).map(v=>v.currency+' '+v.amount).join(' / ') : '';
  return { byPo, total:totals || show('total_amount',order.total_amount,order) };
}
function showPrice(n:number|null) {
  return n===null ? '待核对' : n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4});
}
const differences = computed(() => {
  const { before: b, after: a } = view.value;
  const byPo = b.matrix?.pos?.length>1 || a.matrix?.pos?.length>1;
  const list = Object.keys(keys)
    .filter((k)=>!byPo || !['currency','unit_price','total_amount'].includes(k))
    .filter((k) =>
      ['unit_price', 'total_amount'].includes(k)
        ? Number(a[k]) !== Number(b[k]) || (a[k] == null) !== (b[k] == null)
        : a[k] !== b[k],
    )
    .map((k) => [keys[k], show(k, b[k], b), show(k, a[k], a)]);
  if (byPo) {
    const before = priceSummary(b), after = priceSummary(a);
    for (const po of new Set([...before.byPo.keys(), ...after.byPo.keys()])) {
      const prev = before.byPo.get(po), next = after.byPo.get(po);
      if (prev!==next) list.push(['PO '+po+' 单价',prev ?? '—',next ?? '—']);
    }
    if (before.total!==after.total) list.push(['订单金额',before.total,after.total]);
  }
  const old = cells(b.matrix),
    now = cells(a.matrix);
  for (const k of new Set([...old.keys(), ...now.keys()]))
    if (old.get(k) !== now.get(k)) list.push([k, old.get(k) ?? '—', now.get(k) ?? '—']);
  if (!list.length) list.push(['尺码数量表', '原分配', '更新 PO 列或行顺序']);
  return list;
});
function open(body: any, preview: any) {
  historyMode.value = false;
  chosen.value = [];
  payload.value = body;
  plan.value = preview;
  visible.value = true;
}
async function history() {
  try {
    records.value = (await orderApi.history(props.orderId)).data;
    index.value = 0;
    historyMode.value = true;
    visible.value = true;
  } catch (e: any) {
    ElMessage.error(e.response?.data?.msg || '变更记录加载失败');
  }
}
async function submit() {
  busy.value = true;
  try {
    const { data } = await orderApi.revise(props.orderId, {
      ...payload.value,
      token: plan.value.token,
      sync: chosen.value,
    });
    ElMessage.success(
      data.pending
        ? '已提交审批，原单暂未变化'
        : chosen.value.length
          ? '已更新订单和合同草稿，请核对后重新推送'
          : '订单已修改，合同保持原样',
    );
    visible.value = false;
    emit('saved');
  } catch (e: any) {
    ElMessage.error(e.response?.data?.msg || '变更未保存，请重新核对');
  } finally {
    busy.value = false;
  }
}
async function review(decision: 'approve' | 'cancel') {
  busy.value = true;
  try {
    await orderApi.review(props.orderId, record.value.id, decision);
    visible.value = false;
    ElMessage.success(decision === 'approve' ? '已批准变更，请核对合同推送情况' : '已取消变更，原订单保留');
    emit('saved');
  } catch (e: any) {
    ElMessage.error(e.response?.data?.msg || '变更处理失败');
  } finally {
    busy.value = false;
  }
}
defineExpose({ open, history });
</script>
<style scoped>
.review {
  display: grid;
  gap: 12px;
  max-height: 60vh;
  overflow: auto;
  padding: 2px;
}
.review table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 14px;
  color: #203653;
}
.review td,
.review th {
  border: 1px solid #e4e0d7;
  text-align: left;
  padding: 8px 12px;
  overflow-wrap: anywhere;
}
.review th {
  background: #f6f2ea;
}
.review td:last-child {
  color: #166658;
  font-weight: 500;
}
.review small {
  color: #6b7889;
}
.review p {
  margin: 0;
  color: #80521d;
  font-size: 14px;
  line-height: 1.6;
}
.review h4 {
  font-size: 16px;
  margin: 6px 0 0;
  color: #1e3a5f;
}
.records {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}
</style>
