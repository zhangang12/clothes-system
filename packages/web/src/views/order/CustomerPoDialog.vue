<template>
 <el-dialog v-model="visible" width="840px" title="上传客户 PO" append-to-body destroy-on-close :close-on-click-modal="false" @closed="reset">
  <div class="upload-bar">
    <input ref="input" hidden type="file" accept=".xlsx,.pdf" @change="choose">
    <el-button type="primary" :loading="busy" @click="input?.click()">{{file?'更换文件':'选择 PO 原件'}}</el-button>
    <span>{{file?.name || '支持 Excel（.xlsx）和文字版 PDF，单份不超过 15 MB'}}</span>
    <el-button link type="primary" :disabled="busy" @click="visible=false;emit('manual')">手动选列</el-button>
  </div>
  <el-alert v-if="error" :title="error" type="warning" :closable="false"/>
  <template v-if="data">
    <div class="row"><strong>{{data.customer}} · {{groups.length}} 款</strong>
      <span>PO 币种 {{currencies}}</span>
      <el-select v-model="data.route" placeholder="请选择我司收款方式" style="width:210px">
        <el-option v-for="(val,k) in paymentRoutes" :key="k" :label="val" :value="k"/>
      </el-select>
      <el-input v-if="data.customer==='BDS'" v-model="bds" maxlength="100" placeholder="BDS 订单号" style="width:185px"/>
    </div>
    <p v-if="data.customer==='BDS'">BDS 订单号取自文件名，请核对后使用。</p>
    <p v-if="data.route && data.route!=='DIRECT'">本公司收取人民币，以国内开票金额为准。境外付款仅供核对。</p>
    <p v-if="data.customer==='RIACHUELO'">PI 按款提供总件数，未列出的尺码请在订单中补充。结算采用达泰出口、滔远成本。</p>
    <el-input v-if="groups.length>5" v-model="filter" clearable placeholder="搜索款号或 PO 号"/>
    <el-table :data="shown" border stripe max-height="345" highlight-current-row @row-click="select">
      <el-table-column width="54" label="选择"><template #default="{row}"><el-radio v-model="selected" :value="row.style" :aria-label="row.style" @change="select(row)"><span/></el-radio></template></el-table-column>
      <el-table-column prop="style" label="款号" min-width="170"/>
      <el-table-column label="PO 号 · 币种 · 单价" min-width="240">
        <template #default="{row}">
          <div v-for="price in row.prices" :key="price.po_no" class="po-price"><span>{{price.po_no}}</span><strong>{{price.currency}} {{price.unit_price}}</strong></div>
          <span v-if="row.error">{{row.numbers}} · 请核对</span>
        </template>
      </el-table-column>
      <el-table-column prop="total" label="件数" align="right" width="76"/>
      <el-table-column prop="date" label="交期" width="112"/>
    </el-table>
    <p v-if="conflict" class="warn">{{conflict}}</p>
    <p v-else-if="active">本次带入 {{active.style}}，共 {{active.total}} 件。{{repeat?'更新同号 PO 的数量、币种和单价，保留其他 PO。':'保留其他 PO 和原有附件。'}}</p>
    <p v-else>每张订单对应一款，请选择本次办理的款号。</p>
    <p v-if="active?.date==='多个交期'" class="warn">原件有多个交期，请在订单中核对约定交期。</p>
  </template>
  <template #footer><el-button @click="visible=false" :disabled="busy">取消</el-button>
   <el-button v-if="existing" type="primary" @click="openExisting">在原订单中填写</el-button>
   <el-button v-else type="primary" :loading="busy" :disabled="!active||!!conflict||!data?.route" @click="apply">{{repeat?'更新本 PO':'填入订单'}}</el-button>
  </template>
 </el-dialog>
</template>
<script setup lang="ts">
import {computed,ref} from 'vue';
import {useRouter} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import {orderApi} from '@/api/order';
import {uploadApi} from '@/api/upload';
import {bdsNumber,paymentRoutes,importedPoPrices,type CustomerPo} from './customerPo';
const props=defineProps<{styleNo:string;id?:number;pos:any[]}>();
const emit=defineEmits<{apply:[v:CustomerPo];manual:[]}>();
const visible=defineModel<boolean>({default:false});
const input=ref<HTMLInputElement>(),file=ref<File>(),busy=ref(false),error=ref(''),filter=ref(''),data=ref<CustomerPo>(),selected=ref(''),bds=ref(''),existing=ref<any>(),conflict=ref('');
const router=useRouter();
const norm=(s:string)=>String(s||'').trim().toUpperCase();
const currencies=computed(()=>[...new Set(data.value?.lines.map(l=>l.currency || data.value?.currency || '待核对'))].join('、'));
const groups=computed(()=>[...new Set(data.value?.lines.map(l=>l.style))].map(style=>{
 const lines=data.value!.lines.filter(l=>l.style===style);
 const dates=[...new Set(lines.map(l=>l.date))];
 let prices:Array<{po_no:string;unit_price:number|null;currency:string}>=[],error='';
 try{prices=[...importedPoPrices(lines,data.value!.currency).values()];}
 catch(e){error=(e as Error).message;}
 return {style,lines,total:lines.reduce((a,r)=>a+r.qty,0),numbers:[...new Set(lines.map(l=>l.poNo))].join('、'),
  prices,error,date:dates.length===1?dates[0]:'多个交期'};
}));
const shown=computed(()=>groups.value.filter(g=>norm(g.style+' '+g.numbers).includes(norm(filter.value))));
const active=computed(()=>shown.value.find(g=>g.style===selected.value));
const repeat=computed(()=>active.value?.lines.some(l=>props.pos.some(p=>norm(p.po_no)===norm(l.poNo))));
let seq=0;
function reset(){seq++;selected.value=error.value=conflict.value=bds.value=filter.value='';file.value=data.value=existing.value=undefined;}
async function choose(){
 const f=input.value?.files?.[0];if(!f||busy.value)return;
 input.value!.value='';reset();file.value=f;
 if(f.size>15*1024*1024){error.value='文件超过 15 MB，请拆分后上传。';return;}
 const n=seq;busy.value=true;
 try{
  const res=(await orderApi.previewPo(f)).data;
  if(n!==seq)return;
  if(!res?.lines?.length){error.value=res?.error||'无法识别，请改用手动选列。';return;}
  data.value=res;bds.value=res.customer==='BDS'?bdsNumber(f.name):'';
  const initial=groups.value.find(r=>norm(r.style)===norm(props.styleNo))??(groups.value.length===1?groups.value[0]:undefined);
  if(initial)await select(initial);
 }catch{error.value='文件未能识别，请核对原件。';}finally{busy.value=false;}
}
async function select(g:any){
 const n=++seq;existing.value=undefined;selected.value=g.style;conflict.value='';
 if(props.styleNo && norm(g.style)!==norm(props.styleNo)){conflict.value='所选款号与当前订单不一致，请选择相同款号。';return;}
 if(g.error){conflict.value=g.error;return;}
 if(props.id)return;
 conflict.value='正在核对已有订单…';
 try{
  const res=await orderApi.list({keyword:g.style,size:100});
  if(n!==seq)return;
  const same=res.data.filter((o:any)=>norm(o.style_no)===norm(g.style)&&o.status!=='VOID');
  if(same.length===1)existing.value=same[0];
  conflict.value=same.length>1?'已有多张同款订单，请在原订单中核对后上传。':same.length?'本公司已有 '+same[0].order_no+'，请沿用原订单。':'';
 }catch{if(n===seq)conflict.value='无法核对已有订单，请重新选择款号。';}
}
async function original(){
 const res:any=await uploadApi.upload(file.value!,{sensitive:true});
 const url=(res.data??res)?.url;
 if(!url)throw new Error('原件保存失败');
 return {...data.value!,lines:active.value!.lines,url,bds:bds.value.trim()};
}
async function openExisting(){
 if(!active.value||busy.value||!data.value?.route)return;
 try{await ElMessageBox.confirm('打开原订单并预填本款，核对后再保存。当前未保存的内容将保留在新建页。','沿用原订单');}catch{return;}
 busy.value=true;
 try{
   const id=existing.value.id;
   const po=await original();
   sessionStorage.setItem('pending-customer-po-'+id,JSON.stringify(po));
   visible.value=false;
   await router.push({name:'OrderEdit',params:{id},query:{po:String(Date.now())}});
 }finally{busy.value=false;}
}
async function apply(){
 if(!active.value||busy.value||conflict.value)return;
 busy.value=true;
 try{emit('apply',await original());visible.value=false;}finally{busy.value=false;}
}
</script>
<style scoped>
.upload-bar,.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.po-price{display:flex;justify-content:space-between;gap:8px}.po-price strong{white-space:nowrap;font-variant-numeric:tabular-nums}
.upload-bar span{flex:1;overflow-wrap:anywhere}
.row{margin:16px 0 8px}
p{font-size:13px;margin:8px 0 12px;color:#50647b}.warn{color:#ac5622}
</style>
