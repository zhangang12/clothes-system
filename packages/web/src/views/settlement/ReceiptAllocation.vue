<template>
  <el-button type="warning" plain size="small" @click="open">核对收汇分摊</el-button>
  <el-dialog v-model="visible" title="按水单分摊至本批结算" width="min(960px,96vw)" append-to-body destroy-on-close>
    <div v-loading="loading" class="body">
      <el-alert v-if="error" :title="error" type="error" :closable="false"><el-button @click="open">重新读取</el-button></el-alert>
      <template v-if="preview">
        <p>{{ record.settlement_no }} · {{ record.currency }}。本批金额可以分次登记，保存时重新核对剩余额度。</p>
        <el-alert v-if="preview.historical" type="warning" :closable="false" title="本单已有旧版发票分摊记录。请逐笔按原件核对，本次保存将替换本单原有发票分摊。" />
        <el-checkbox v-if="preview.invoiceAmount" v-model="preview.syncAmount">同时补入本订单发票金额 {{ preview.invoiceAmount }} {{ record.currency }}</el-checkbox>
        <el-alert v-if="manual" type="info" :closable="false" title="本单有手工收汇记录。请先核对水单，避免将同一笔收汇重复分摊。" />
        <el-table :data="preview.rows" size="small" border empty-text="本订单尚无同币种的出口收汇">
          <el-table-column prop="invoice_no" label="出口合同号" min-width="125" />
          <el-table-column prop="receipt_date" label="水单日期" width="103" />
          <el-table-column prop="amount" label="本订单份额" align="right"><template #default="{row}">{{ Number(row.amount ?? 0).toFixed(2) }}</template></el-table-column>
          <el-table-column prop="other" label="其他结算已计" align="right"><template #default="{row}">{{ Number(row.other ?? 0).toFixed(2) }}</template></el-table-column>
          <el-table-column prop="current" label="本单已计" align="right"><template #default="{row}">{{ Number(row.current ?? 0).toFixed(2) }}</template></el-table-column>
          <el-table-column label="可再分摊" align="right"><template #default="{row}">{{ Number(Math.max(0,row.available-row.current).toFixed(2)).toFixed(2) }}</template></el-table-column>
          <el-table-column label="本批分摊总额" width="160"><template #default="{row}">
            <span v-if="row.legacy">请先核对 {{ row.legacy }} 的历史分摊</span>
            <el-input-number v-else v-model="row.selected" :min="0" :max="row.available" :precision="4" :controls="false" style="width:100%" />
          </template></el-table-column>
        </el-table>
      </template>
    </div>
    <template #footer><el-button @click="visible=false">取消</el-button><el-button type="primary" :disabled="!preview || !preview.rows.length" :loading="saving" @click="save">保存本批分摊</el-button></template>
  </el-dialog>
</template>
<script setup lang="ts">
import { ref, computed } from 'vue';
import { ElMessage } from 'element-plus';
import { settlementApi } from '@/api/settlement';
import { errToast } from '@/api';
const props=defineProps<{record:any}>(), emit=defineEmits<{changed:[]}>();
const visible=ref(false), loading=ref(false), saving=ref(false),error=ref(''),preview=ref<any>(null);
const manual=computed(()=>props.record.receipts?.some((r:any)=>r.source==='MANUAL'));
async function open() {
  visible.value=true;loading.value=true;preview.value=null;error.value='';
  try {const {data}=await settlementApi.receiptAllocation(props.record.id);
    preview.value={...data,syncAmount:!!data.invoiceAmount,rows:data.rows.map((r:any)=>({...r,selected:r.current || (props.record.shipment_ids || data.historical || manual.value ? 0 : r.available)}))};
  } catch(e:any){error.value=e?.response?.data?.msg || '读取收汇份额失败';} finally{loading.value=false;}
}
async function save() {
  if (saving.value || !preview.value) return; saving.value=true;
  try {await settlementApi.pullInvoiceReceipts(props.record.id,{...(preview.value.syncAmount ? {sync_invoice_amount:true}:{}),revision:preview.value.revision,lines:preview.value.rows.map((r:any)=>({source_receipt_id:r.source_receipt_id,amount:r.selected || 0}))});
    visible.value=false;emit('changed');ElMessage.success('已保存本批收汇分摊');}
  catch(e:any){errToast(e?.response?.data?.msg || '保存失败'); if(e?.response?.status===409) await open();}
  finally{saving.value=false;}
}
</script><style scoped>.body{min-height:90px}.body>*{margin-bottom:12px}</style>
