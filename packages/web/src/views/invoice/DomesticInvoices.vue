<template>
  <el-card v-loading="loading">
    <template #header>
      <div class="line">
        <strong>内销开票与收款 · 人民币</strong>
        <el-input v-model="keyword" style="max-width: 280px" clearable placeholder="发票号、购方、款号或 PO" />
        <input ref="picker" type="file" accept=".xls,.xlsx" hidden @change="selectFile" />
        <el-button type="primary" :loading="busy" :disabled="busy" @click="picker?.click()">导入开具发票原表</el-button>
      </div>
    </template>
    <p>人民币按价税合计收款，货款中已含的退税不另计。有美元应收时，由财务逐笔填写抵减金额。</p>
    <div class="summary">
      共 {{ rows.length }} 张　开票 ¥{{ sum('amount') }}　已收 ¥{{ sum('paid') }}　待收 ¥{{ sum('balance') }}
    </div>
    <el-table :data="rows.slice((page - 1) * 20, page * 20)" border stripe empty-text="暂无内销发票">
      <el-table-column label="发票号 / 开票日期" width="192"
        ><template #default="{ row }"
          >{{ row.invoice_no }}<br /><small>{{ day(row.issued_on) }}</small></template
        ></el-table-column
      >
      <el-table-column prop="buyer" label="国内购方" min-width="152" />
      <el-table-column label="关联订单" min-width="210"
        ><template #default="{ row }">
          <div v-for="id in row.orders" :key="id">{{ labels.get(id) || '关联失效，请核对' }}</div>
          <span v-if="!row.orders.length">待关联</span>
        </template></el-table-column
      >
      <el-table-column v-for="field in fields" :key="field.key" :label="field.label" width="118" align="right"
        ><template #default="{ row }"><span class="num-nowrap">{{ money(row[field.key]) }}</span></template></el-table-column
      >
      <el-table-column label="状态" width="96"
        ><template #default="{ row }">
          <el-tag size="small" :type="(!row.orders.length || row.invalid) ? 'info' : row.balance ? 'warning' : 'success'">{{
            !row.orders.length || row.invalid ? '待核对' : !row.balance ? '已收齐' : row.paid ? '部分收款' : '待收款'
          }}</el-tag>
        </template></el-table-column
      >
      <el-table-column label="操作" fixed="right" width="106"
        ><template #default="{ row }"
          ><el-button link type="primary" @click="open(row)">核对 / 收款</el-button></template
        ></el-table-column
      >
    </el-table>
    <div class="dom-pager">
      <el-pagination
        v-if="rows.length > 20"
        v-model:current-page="page"
        :page-size="20"
        :total="rows.length"
        layout="total,prev,pager,next"
      />
    </div>
  </el-card>
  <el-dialog
    v-model="preview"
    title="核对内销发票"
    width="min(1080px,96vw)"
    :close-on-click-modal="false"
    :show-close="!busy"
  >
    <p>
      共 {{ planned.length }} 张，可登记 {{ ready.length }} 张，跳过
      {{ planned.length - ready.length }} 张。未匹配的可在导入后手动关联。
    </p>
    <el-table :data="planned" max-height="48vh" border>
      <el-table-column prop="invoice_no" label="发票号" min-width="175" />
      <el-table-column prop="buyer" label="国内购方" min-width="150" />
      <el-table-column label="价税合计" align="right" width="124"
        ><template #default="{ row }">{{ money(row.cents / 100) }}</template></el-table-column
      >
      <el-table-column prop="remark" label="原表备注" min-width="155" />
      <el-table-column label="匹配结果" min-width="160"
        ><template #default="{ row }">{{
          row.issue || labels.get(row.orders[0]) || '待人工关联'
        }}</template></el-table-column
      >
    </el-table>
    <template #footer
      ><el-button :disabled="busy" @click="preview = false">取消</el-button
      ><el-button type="primary" :disabled="!ready.length" :loading="busy" @click="commit"
        >登记 {{ ready.length }} 张</el-button
      ></template
    >
  </el-dialog>
  <el-dialog v-model="detail" title="核对内销发票与收款" width="min(830px,96vw)" :close-on-click-modal="false">
    <template v-if="bill">
      <strong>{{ bill.buyer }}　{{ bill.invoice_no }}</strong>
      <p>原表备注　{{ bill.remark || '无' }}</p>
      <div class="line">
        <el-select
          multiple
          filterable
          clearable
          v-model="selected"
          :disabled="!!bill.paid || busy"
          style="flex: 1"
          placeholder="搜索出口合同号、款号、PO 或 BDS 订单号"
        >
          <el-option v-for="[id, label] of labels" :key="id" :value="id" :label="label" />
        </el-select>
        <el-button v-if="!bill.paid" :disabled="!dirty || busy" @click="saveOrders">保存关联</el-button>
      </div>
      <div class="summary">
        开票 ¥{{ money(bill.amount) }}　已收 ¥{{ money(bill.paid) }}　待收 ¥{{ money(bill.balance) }}
      </div>
      <el-table :data="bill.payments" border empty-text="暂无收款">
        <el-table-column v-if="bill.orders.length>1" type="expand" width="38">
          <template #default="{row}">
            <div v-for="a in row.order_allocations || []" :key="a.order_id" class="line">
              <span>{{ labels.get(+a.order_id) }}</span>
              <strong>¥{{ money(a.amount) }}</strong>
              <span v-if="a.offset_usd">抵减 USD {{ money(a.offset_usd) }}</span>
            </div>
            <p v-if="!row.order_allocations && !row.voided_at">原收款未按款分配，请核对后撤销并重新登记。</p>
          </template>
        </el-table-column>
        <el-table-column label="收款日期" width="125"
          ><template #default="{ row }">{{ day(row.received_on) }}</template></el-table-column
        >
        <el-table-column prop="bank_ref" label="银行流水号" min-width="160" />
        <el-table-column label="收款金额" align="right"
          ><template #default="{ row }">{{ money(row.amount) }}</template></el-table-column
        >
        <el-table-column label="出口合同号" min-width="130"><template #default="{row}">{{ allSources.find(x=>Number(x.export_invoice_id)===Number(row.export_invoice_id))?.invoice_no || '—' }}</template></el-table-column>
        <el-table-column label="抵减美元" align="right"><template #default="{row}">{{row.offset_usd?money(row.offset_usd):'—'}}</template></el-table-column>
        <el-table-column label="操作" width="100"
          ><template #default="{ row }">
            <span v-if="row.voided_at">已撤销</span>
            <el-popconfirm v-else title="撤销此笔收款并恢复待收余额？" @confirm="cancel(row.id)">
              <template #reference><el-button link type="danger" :disabled="busy">撤销</el-button></template>
            </el-popconfirm>
          </template></el-table-column
        >
      </el-table>
      <p v-if="dirty || !bill.orders.length || bill.invalid">请核对订单并保存关联，再登记收款。</p>
      <template v-else-if="bill.balance">
       <div v-if="targets.length" class="line" style="margin:12px 0">
        <el-select v-model="payment.export_invoice_id" clearable placeholder="仅收人民币，不抵减美元" style="flex:1" @change="resetOffsets">
         <el-option v-for="o in targets" :key="o.export_invoice_id" :value="+o.export_invoice_id" :label="o.invoice_no+' · 待收 USD '+money(o.outstanding)" />
        </el-select>
        <el-input-number v-if="bill.orders.length===1" v-model="payment.offset_usd" :disabled="!payment.export_invoice_id" :precision="2" :controls="false" :min="0.01" placeholder="本笔抵减美元" />
       </div>
       <p v-if="targets.length">按银行实际到账登记人民币。抵减美元仅减少应收，不增加银行收汇。纯内销请留空。</p>
       <template v-if="bill.orders.length>1">
         <p>按订单分配本次收款。同款多个 PO 合并填写，不涉及的订单填 0。</p>
         <el-table :data="shares" border size="small">
           <el-table-column label="款号及订单" min-width="205"><template #default="{row}">{{ labels.get(row.order_id) }}</template></el-table-column>
           <el-table-column label="分配人民币" width="148" align="right"><template #default="{row}">
             <el-input-number v-model="row.amount" :min="0" :precision="2" :controls="false" style="width:128px" />
           </template></el-table-column>
           <el-table-column v-if="payment.export_invoice_id" label="抵减美元" width="148" align="right"><template #default="{row}">
             <el-input-number v-model="row.offset_usd" :min="0" :precision="2" :controls="false" style="width:128px" />
           </template></el-table-column>
         </el-table>
         <p>本次合计 ¥{{ money(allocatedCny) }} <template v-if="payment.export_invoice_id">，抵减 USD {{ money(allocatedUsd) }}</template></p>
       </template>
       <div class="line">
        <el-date-picker
          v-model="payment.received_on"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="收款日期"
          style="width: 155px"
        />
        <el-input
          v-model.trim="payment.bank_ref"
          maxlength="100"
          placeholder="银行流水号"
          style="flex: 1; min-width: 136px"
        />
        <el-input-number
          v-if="bill.orders.length===1" v-model="payment.amount"
          :precision="2"
          :min="0.01"
          :max="bill.balance"
          :controls="false"
          placeholder="本次收款"
        />
        <el-button
          type="primary"
          :loading="busy"
          :disabled="!canReceive"
          @click="receive"
          >登记收款</el-button
        >
      </div>
      </template>
    </template>
    <template #footer><el-button @click="detail = false">关闭</el-button></template>
  </el-dialog>
</template>
<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { http, errToast } from '@/api';
import { d10 as day } from '@/utils/docExcel';

type Bill = {
  id: number;
  invoice_no: string;
  buyer: string;
  remark: string;
  orders: number[];
  amount: number;
  balance: number;
  paid: number;
  invalid: boolean;
  payments: any[];
};
type Draft = { invoice_no: string; buyer: string; remark: string; issue: string; orders: number[]; cents: number };
const fields = [
  { key: 'amount', label: '价税合计' },
  { key: 'paid', label: '已收金额' },
  { key: 'balance', label: '待收余额' },
];
const money = (n: number) => Number(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const loading = ref(false),
  busy = ref(false),
  page = ref(1),
  keyword = ref(''),
  picker = ref<HTMLInputElement>();
const preview = ref(false),
  detail = ref(false),
  planned = ref<Draft[]>([]),
  bills = ref<Bill[]>([]),
  labels = ref(new Map<number, string>());
const selected = ref<number[]>([]),
  bill = ref<Bill>(),
  payment = reactive({ export_invoice_id:undefined as number|undefined,offset_usd:undefined as number|undefined,bank_ref: '', received_on: '', amount: undefined as number | undefined });
const allSources=ref<any[]>([]);
const shares=ref<{order_id:number; amount:number; offset_usd:number}[]>([]);
const allocatedCny=computed(()=>shares.value.reduce((n,r)=>n+Math.round((r.amount||0)*100),0)/100);
const allocatedUsd=computed(()=>shares.value.reduce((n,r)=>n+Math.round((r.offset_usd||0)*100),0)/100);
function resetOffsets() {
  payment.offset_usd=undefined;
  for(const s of shares.value)s.offset_usd=0;
}
const canReceive=computed(()=>{
  if(!bill.value || !payment.received_on || !payment.bank_ref)return false;
  if(bill.value.orders.length===1)return !!payment.amount && (!payment.export_invoice_id || !!payment.offset_usd);
  return allocatedCny.value>0 && allocatedCny.value<=bill.value.balance && (!payment.export_invoice_id || allocatedUsd.value>0)
    && shares.value.every(r=>r.amount!=null && (r.amount || !r.offset_usd));
});
const targets=computed(()=>[...new Map(allSources.value.filter(x=>selected.value.includes(+x.order_id)&&x.currency==='USD'&&+x.outstanding>0.01).map(x=>[+x.export_invoice_id,x])).values()]);
const dirty = computed(() => selected.value.join(',') !== bill.value?.orders.join(','));
const ready = computed(() => planned.value.filter((b) => !b.issue));
let source: File | undefined,
  revision = '';
const rows = computed(() =>
  bills.value.filter((b) =>
    [b.invoice_no, b.buyer, b.remark, ...b.orders.map((id) => labels.value.get(id))]
      .join(' ')
      .toLowerCase()
      .includes(keyword.value.trim().toLowerCase()),
  ),
);
const sum = (key: 'amount' | 'paid' | 'balance') =>
  money(rows.value.reduce((n, r) => n + Math.round(Number(r[key]) * 100), 0) / 100);
watch(keyword, () => {
  page.value = 1;
});
const url = '/domestic-invoices';
const report = (e: any) => errToast(e?.response?.data?.msg || '操作失败，请刷新后核对');
async function load() {
  loading.value = true;
  try {
    const { data } = await http.get<unknown, any>(url);
    allSources.value=data.sources;
    const options = new Map<number, Set<string>>();
    for (const o of data.sources) {
      const v = options.get(+o.order_id) || new Set<string>();
      for (const key of [o.invoice_no, o.style_no, o.po_no, o.bds_order_no, o.order_no]) if (key) v.add(key);
      options.set(+o.order_id, v);
    }
    labels.value = new Map([...options].map(([id, v]) => [id, [...v].join(' · ')]));
    bills.value = data.bills;
    if (detail.value && bill.value) {
      const current = bills.value.find((b) => b.id === bill.value?.id);
      if (current) open(current);
      else detail.value = false;
    }
  } catch (e) {
    report(e);
    detail.value = false;
  } finally {
    loading.value = false;
  }
}
function open(row: Bill) {
  bill.value = row;
  selected.value = [...row.orders];
  shares.value = row.orders.map(order_id=>({order_id,amount:0,offset_usd:0}));
  detail.value = true;
  Object.assign(payment, {export_invoice_id:undefined,offset_usd:undefined, bank_ref: '', received_on: '', amount: undefined });
}
async function act(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  try {
    await fn();
  } catch (e) {
    report(e);
  } finally {
    busy.value = false;
  }
}
function form(file: File) {
  const data = new FormData();
  data.append('file', file);
  return data;
}
function selectFile() {
  const file = picker.value?.files?.[0];
  if (!file || !picker.value) return;
  picker.value.value = '';
  void act(async () => {
    const { data } = await http.post<unknown, any>(url + '/preview', form(file), { timeout: 120000 });
    planned.value = data.items;
    revision = data.revision;
    source = file;
    preview.value = true;
  });
}
function commit() {
  void act(async () => {
    if (!source) return;
    const data = form(source);
    data.append('revision', revision);
    const result = await http.post<unknown, any>(url + '/import', data, { timeout: 120000 });
    preview.value = false;
    source = undefined;
    page.value = 1;
    keyword.value = '';
    ElMessage.success('已登记 ' + result.data.count + ' 张内销发票');
    await load();
  });
}
function saveOrders() {
  void act(async () => {
    const b = bill.value!;
    await http.patch(url + '/' + b.id + '/orders', { orders: selected.value, previous: b.orders });
    await load();
  });
}
function receive() {
  void act(async () => {
    const data:any={...payment};
    if(bill.value!.orders.length>1){
      data.amount=allocatedCny.value;
      data.offset_usd=allocatedUsd.value;
      data.order_allocations=shares.value;
    }
    if(!payment.export_invoice_id){delete data.export_invoice_id;delete data.offset_usd;}
    await http.post(url + '/' + bill.value!.id + '/receipts', data);
    ElMessage.success('收款已登记');
    await load();
  });
}
function cancel(id: number) {
  void act(async () => {
    await http.patch(url + '/' + bill.value!.id + '/receipts/' + id + '/void');
    ElMessage.success('已撤销该笔收款');
    await load();
  });
}
onMounted(load);
</script>
<style scoped>
.line {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 12px 0;
}
.line strong {
  margin-right: auto;
}
p,
small {
  color: var(--el-text-color-secondary);
}
.summary {
  font-variant-numeric: tabular-nums;
  background: var(--el-color-primary-light-9);
  color: var(--indigo);
  padding: 10px 14px;
  border-radius: var(--r);
  margin: 14px 0;
}
.dom-pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}
</style>
