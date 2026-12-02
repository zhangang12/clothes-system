<template>
  <div class="supplier-invoices">
    <p v-if="!groups.length">{{ payment.supplier_invoice_status || '尚未登记' }}</p>
    <section v-for="(g, idx) in groups" :key="idx">
      <strong v-if="!filesOnly">{{ g.invoice_no || '未登记票号' }}</strong>
      <strong v-else-if="g.files.length">{{ g.sources.map((s:any) => s.reconcile_no).join('、') }}</strong>
      <span v-if="!filesOnly && !g.files.length">· {{ g.invoice_no ? '仅登记票号，原件待补' : '尚未登记' }}</span>
      <div v-for="(url, k) in g.files" :key="url">
        原件 {{ k + 1 }}　
        <el-link type="primary" @click="preview?.open(url, '供应商发票 ' + (g.invoice_no || ''))">
          预览
        </el-link>
        <el-link type="primary" class="download" @click="downloadFile(url)">下载原件</el-link>
      </div>
      <div v-for="s in (filesOnly ? [] : g.sources)" :key="s.rid" class="source">
        {{ s.reconcile_no }}　对账金额 {{ s.currency || '' }}
        {{ Number(s.total_amount).toFixed(2) }}　归属业务员 {{ s.owner_name || '—' }}
      </div>
    </section>
    <p v-if="filesOnly && groups.length && !groups.some((g:any)=>g.files.length)">原件待补</p>
    <FilePreviewDialog ref="preview" />
  </div>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import { signedUrl } from '@/utils/secureFile';
import { fileNameOf } from '@/utils/filePreview';
const props = defineProps<{ payment: any; filesOnly?: boolean }>();
const preview = ref<InstanceType<typeof FilePreviewDialog>>();
const groups = computed(() => props.payment.supplier_invoices ?? []);
async function downloadFile(raw: string) {
  try {
    const u = new URL(await signedUrl(raw), window.location.href);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('原件地址无效');
    const response = await fetch(u.href);
    if (!response.ok) throw new Error('读取发票原件失败');
    const url = URL.createObjectURL(await response.blob()),
      link = document.createElement('a');
    link.href = url;
    link.download = fileNameOf(raw) || '供应商发票';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e: any) {
    ElMessage.error(e?.message || '下载失败');
  }
}
</script>
<style scoped>
.supplier-invoices section {
  margin: 4px 0 10px;
}
.source {
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.download {
  margin-left: 12px;
}
</style>
