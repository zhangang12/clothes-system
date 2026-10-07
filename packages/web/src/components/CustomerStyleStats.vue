<template>
  <!-- #76 qiao「筛选客户名称，可统计出每个款的下单件数，单价和总价」 -->
  <el-card>
    <template #header>
      <div class="card-header">
        <span>客户款号统计（每款件数 / 单价 / 金额）</span>
        <el-button size="small" :icon="Download" :disabled="!result?.rows?.length" :loading="exporting" @click="doExport">导出 Excel</el-button>
      </div>
    </template>
    <div class="css-filters">
      <el-select v-model="customerId" filterable remote clearable :remote-method="searchCustomers" :loading="searching"
        placeholder="输入客户名称搜索" style="width:240px" @visible-change="(v: boolean) => v && !customerOptions.length && searchCustomers('')">
        <el-option v-for="c in customerOptions" :key="c.id" :label="c.name" :value="Number(c.id)">
          <span>{{ c.name }}</span><span class="css-sub"> {{ c.customer_no }}</span>
        </el-option>
      </el-select>
      <el-date-picker v-model="range" type="daterange" value-format="YYYY-MM-DD" range-separator="至"
        start-placeholder="建单日期起" end-placeholder="建单日期止" style="width:260px" />
      <el-select v-model="statuses" multiple collapse-tags clearable placeholder="全部状态" style="width:200px">
        <el-option v-for="(label, val) in ORDER_STATUS_LABEL" :key="val" :label="label" :value="val" />
      </el-select>
      <el-button type="primary" :loading="loading" :disabled="!customerId" @click="query">查询</el-button>
    </div>
    <template v-if="result">
      <el-table :data="result.rows" border stripe size="small" class="css-table" empty-text="这个条件下没有订单">
        <el-table-column prop="style_no" label="款号" min-width="140" />
        <el-table-column prop="style_name" label="款名" min-width="110" show-overflow-tooltip />
        <el-table-column prop="currency" label="币种" width="70" />
        <el-table-column prop="order_count" label="订单数" width="76" align="right" />
        <el-table-column label="件数" width="100" align="right">
          <template #default="{ row }">{{ fmtInt(row.qty) }}</template>
        </el-table-column>
        <el-table-column label="单价" width="150" align="right">
          <template #default="{ row }">
            <el-tooltip v-if="row.multi_price" :content="`各单单价 ${row.min_price} ~ ${row.max_price}，这里是按件数加权的均价`" placement="top">
              <span>均价 {{ row.unit_price }}</span>
            </el-tooltip>
            <span v-else>{{ row.unit_price }}</span>
          </template>
        </el-table-column>
        <el-table-column label="金额" width="130" align="right">
          <template #default="{ row }">{{ fmtMoney(row.amount) }}</template>
        </el-table-column>
        <el-table-column label="订单号" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">{{ row.order_nos.join('、') }}</template>
        </el-table-column>
      </el-table>
      <div v-if="result.totals.length" class="css-total">
        合计：<span v-for="t in result.totals" :key="t.currency" class="css-total-item">{{ t.currency }} {{ t.style_count }} 款 · {{ fmtInt(t.qty) }} 件 · {{ fmtMoney(t.amount) }}</span>
        <span class="css-sub">（{{ result.order_count }} 张订单）</span>
      </div>
      <div class="css-sub">单价取订单单价；一张订单的尺码表里有几个款时，按尺码表拆件数；不同币种分开合计。</div>
    </template>
  </el-card>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { Download } from '@element-plus/icons-vue';
import { ORDER_STATUS_LABEL } from '@i9/types';
import { statsApi } from '@/api/stats';
import { customerApi } from '@/api/customer';
import { errToast } from '@/api';
import { exportCustomerStyles } from '@/utils/customerStyleExcel';

const customerId = ref<number | undefined>(undefined);
const customerOptions = ref<any[]>([]);
const searching = ref(false);
const range = ref<[string, string] | null>(null);
const statuses = ref<string[]>([]);
const loading = ref(false);
const exporting = ref(false);
const result = ref<any>(null);
/** 查到结果时的条件（导出用它，免得查完又改了筛选、导出的抬头和表对不上） */
const lastQuery = ref<{ customerName: string; start?: string; end?: string; statusText: string } | null>(null);

// 客户下拉走远程搜索：客户接口一页最多 100 条，搜不到的客户也要能选（列表只给看得见的客户）
let searchSeq = 0;
async function searchCustomers(kw: string) {
  const mine = ++searchSeq;
  searching.value = true;
  try {
    const res: any = await customerApi.list({ keyword: kw || undefined, size: 50 } as any);
    if (mine === searchSeq) customerOptions.value = (res?.data ?? []) as any[];
  } catch { if (mine === searchSeq) customerOptions.value = []; }
  finally { if (mine === searchSeq) searching.value = false; }
}

async function query() {
  if (!customerId.value || loading.value) return;
  loading.value = true;
  try {
    const [start, end] = range.value ?? [];
    const res: any = await statsApi.customerStyles({
      customer_id: customerId.value, start: start || undefined, end: end || undefined,
      status: statuses.value.length ? statuses.value.join(',') : undefined,
    });
    result.value = res?.data ?? res;
    const c = customerOptions.value.find((x) => Number(x.id) === customerId.value);
    lastQuery.value = {
      customerName: c?.name ?? `客户#${customerId.value}`, start, end,
      statusText: statuses.value.length ? statuses.value.map((s) => (ORDER_STATUS_LABEL as any)[s] ?? s).join('、') : '全部',
    };
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '查询失败');
  } finally { loading.value = false; }
}

async function doExport() {
  if (!result.value || !lastQuery.value) return;
  exporting.value = true;
  try { await exportCustomerStyles({ ...lastQuery.value, rows: result.value.rows, totals: result.value.totals }); }
  catch (e: any) { errToast(e?.message ?? '导出失败'); }
  finally { exporting.value = false; }
}

const fmtInt = (v: number) => (Number(v) || 0).toLocaleString('en-US');
const fmtMoney = (v: number) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

defineExpose({ query, searchCustomers });
</script>

<style scoped>
.card-header { display: flex; justify-content: space-between; align-items: center; }
.css-filters { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
.css-table { margin-bottom: 8px; }
.css-total { font-size: 13px; margin-bottom: 4px; }
.css-total-item { margin-right: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
.css-sub { color: var(--el-text-color-secondary); font-size: 12px; }
</style>
