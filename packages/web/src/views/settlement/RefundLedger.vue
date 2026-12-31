<template>
  <el-divider content-position="left">退税到账及凭证</el-divider>
  <div class="toolbar">
    <span>预估退税　{{ fmt(record.estimated_refund) }}</span><strong>实到退税　{{ fmt(record.actual_refund) }}</strong>
    <el-tag v-if="status" size="small" :type="statusTag">{{ status }}</el-tag>
    <el-button v-if="editable && ['ESTIMATED','PARTIAL'].includes(record.refund_status)" size="small" @click="open(false)">登记退税到账</el-button>
    <el-button v-if="editable && remainingProof > 0" size="small" @click="open(true)">补挂历史凭证</el-button>
  </div>
  <el-table v-if="record.refunds?.length" :data="record.refunds" size="small" border>
    <el-table-column prop="received_date" label="到账日期" />
    <el-table-column label="凭证金额（元）" align="right"><template #default="{row}">{{ fmt(row.amount) }}</template></el-table-column>
    <el-table-column label="登记方式"><template #default="{row}">{{ row.mode === 'PROOF' ? '补挂凭证（不重复入账）' : '登记实到' }}</template></el-table-column>
    <el-table-column prop="bank_ref" label="银行流水号" /><el-table-column label="回单" align="center"><template #default="{row}"><el-button v-if="row.proof_url" link type="primary" @click="preview?.open(row.proof_url,'退税到账回单')">预览</el-button><span v-else>—</span></template></el-table-column>
  </el-table>
  <el-dialog v-model="visible" append-to-body destroy-on-close :title="historical ? '补挂历史退税凭证' : '登记退税到账'" width="min(520px,95vw)">
    <p v-if="historical">可补凭证 {{ fmt(remainingProof) }} 元。保存后实到金额保持原值。</p>
    <el-form label-position="top" @submit.prevent>
      <el-form-item v-if="contracts.length" label="自营出口合同号" required>
        <el-select v-model="contract" placeholder="按自营 PO 核对退税">
          <el-option v-for="n in contracts" :key="n" :value="n" :label="n" />
        </el-select>
      </el-form-item>
      <el-form-item label="本笔银行到账金额（元）" required><el-input-number v-model="form.amount" :controls="false" :min="0" :precision="4" style="width:100%"/></el-form-item>
      <el-form-item label="实际到账日期" required><el-date-picker v-model="form.received_date" type="date" value-format="YYYY-MM-DD" style="width:100%" /></el-form-item>
      <el-form-item label="银行流水号"><el-input v-model="form.bank_ref" maxlength="100" placeholder="银行流水号或到账回单须提供一项" /></el-form-item>
      <el-form-item label="到账回单"><FileUpload v-model="form.proof_url" sensitive drop-zone @busy="uploading=$event" :limit="1" accept="image/*,.pdf" list-type="text" /></el-form-item>
      <el-checkbox v-if="!historical" v-model="form.complete">本笔登记后，该结算单退税已收齐</el-checkbox>
    </el-form>
    <template #footer><el-button @click="visible=false">取消</el-button><el-button type="primary" :disabled="uploading" :loading="saving" @click="save">确认保存</el-button></template>
  </el-dialog>
  <FilePreviewDialog ref="preview" />
</template>
<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { settlementApi } from '@/api/settlement';
import { errToast } from '@/api';
import FileUpload from '@/components/FileUpload.vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
const props=defineProps<{record:any; editable:boolean}>(), emit=defineEmits<{changed:[]}>();
const contracts=computed<string[]>(()=>props.record.cross_options?.domestic?.direct_contracts || []);
const contract=ref('');
const historical=ref(false),visible=ref(false),saving=ref(false),uploading=ref(false);
const preview=ref<InstanceType<typeof FilePreviewDialog>>();
const fmt=(v:unknown)=>v==null?'—':Number(v).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:4});
const status=computed(()=>({ESTIMATED:'待核实到账',PARTIAL:'部分到账',RECEIVED:'已到账',NOT_APPLICABLE:'无需退税'} as Record<string,string>)[props.record.refund_status] || '');
const statusTag=computed<any>(()=>({ESTIMATED:'warning',PARTIAL:'primary',RECEIVED:'success',NOT_APPLICABLE:'info'} as Record<string,string>)[props.record.refund_status] || 'info');
const remainingProof=computed(()=>props.record.refund_status==='RECEIVED' ? Number((props.record.actual_refund-(props.record.refunds||[]).reduce((n:number,r:any)=>n+Number(r.amount),0)).toFixed(4)) : 0);
const blank=()=>({amount:undefined as number|undefined,received_date:'',bank_ref:'',proof_url:'',complete:false});
const form=reactive(blank());
let key='';
function open(proof:boolean) { contract.value=contracts.value.length===1?contracts.value[0]!:''; Object.assign(form,blank()); key=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join(''); historical.value=proof; uploading.value=false; visible.value=true; }
async function save() {
  if (saving.value || uploading.value) return;
  if (!(Number(form.amount)>0) || !form.received_date || (!form.bank_ref.trim() && !form.proof_url)) {ElMessage.warning('请填写实到金额、日期，并提供银行流水号或回单');return;}
  if(contracts.value.length && !contract.value) {ElMessage.warning('请选择自营出口合同号');return;}
  const bank_ref=contract.value ? form.bank_ref.trim()+' ['+contract.value+']' : form.bank_ref;
  if(bank_ref.length>100){ElMessage.warning('银行流水号与合同号合计超过 100 字，请核实。');return;}
  saving.value=true;
  try { await settlementApi.refundReceived(props.record.id,{...form,bank_ref,proof_url:form.proof_url || undefined,mode:historical.value?'PROOF':'ACTUAL',request_key:key});
    visible.value=false;emit('changed');ElMessage.success('已保存退税凭证'); }
  catch(e:any) {errToast(e?.response?.data?.msg || '退税凭证保存失败');} finally {saving.value=false;}
}
</script>
<style scoped>.toolbar{display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-bottom:12px}</style>
