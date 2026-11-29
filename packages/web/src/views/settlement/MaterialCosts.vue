<template>
  <el-divider content-position="left">按款材料成本</el-divider>
  <p class="scope">
    同客户同款 · {{ report.order_count }} 张订单 · 成衣累计实际出货
    {{ report.shipped }} 件。金额取当前来源单据，分批结算时统一查看整款累计。
  </p>
  <el-descriptions :column="2" border size="small">
    <el-descriptions-item label="已确认材料额">{{ amount(report.confirmed) }}</el-descriptions-item>
    <el-descriptions-item label="预计材料额">{{
      report.incomplete ? '待核对' : amount(report.estimated)
    }}</el-descriptions-item>
    <el-descriptions-item label="已确认材料单件成本">{{
      report.shipped ? price(report.confirmed_per_piece) : '待出货'
    }}</el-descriptions-item>
    <el-descriptions-item label="预计材料单件成本">{{
      !report.shipped ? '待出货' : report.incomplete ? '待核对' : price(report.estimated_per_piece)
    }}</el-descriptions-item>
  </el-descriptions>
  <p v-if="report.incomplete" class="scope">部分来源待分配。已确认金额仅含可归属材料，预计单件成本待核对。</p>
  <el-table :data="report.rows" border size="small" empty-text="本款尚无订单材料行" style="margin-top: 10px">
    <el-table-column prop="order_no" label="订单号" min-width="130" />
    <el-table-column prop="name" label="用料" min-width="110" />
    <el-table-column prop="part" label="部位" min-width="78" />
    <el-table-column prop="color" label="颜色" min-width="75" />
    <el-table-column prop="supplier" label="供应商" min-width="100" />
    <el-table-column prop="status" label="进度" min-width="100" />
    <el-table-column v-for="c in columns" :key="c.key" :label="c.label" min-width="106" align="right">
      <template #default="{ row }">{{ amount(row[c.key]) }}</template>
    </el-table-column>
    <el-table-column label="合同 / 对账单" min-width="175"
      ><template #default="{ row }">{{
        [...row.contracts, ...row.statements].join('、') || '—'
      }}</template></el-table-column
    >
  </el-table>
  <p class="scope">已确认额取已审批的对账材料明细。预计额加计未对账合同余量。实付栏仅列凭证可直接归属的金额。</p>
  <template v-if="report.references.length">
    <p><b>费用、扣款及待分配来源</b></p>
    <el-table :data="report.references" border size="small">
      <el-table-column prop="kind" label="类别" width="105" />
      <el-table-column prop="doc" label="来源单号" min-width="145" />
      <el-table-column prop="description" label="归属说明" min-width="230" />
      <el-table-column prop="currency" label="币种" width="70" />
      <el-table-column label="来源金额" align="right" min-width="104"
        ><template #default="{ row }">{{
          row.amount == null ? '—' : Number(row.amount).toFixed(2)
        }}</template></el-table-column
      >
    </el-table>
  </template>
</template>
<script setup lang="ts">
defineProps<{ report: any }>();
const columns = [
  { key: 'contract_amount', label: '已签合同额' },
  { key: 'confirmed_amount', label: '确认对账额' },
  { key: 'estimated_amount', label: '预计材料额' },
  { key: 'paid_amount', label: '可归属实付' },
];
const amount = (v: number | null) => (v == null ? '—' : '¥' + Number(v).toFixed(2));
const price = (v: number | null) => (v == null ? '—' : '¥' + Number(v).toFixed(4) + ' / 件');
</script>
<style scoped>
.scope {
  margin: 8px 0;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
</style>
