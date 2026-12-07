import { computed, ref } from 'vue';
import type { UploaderFileListItem } from 'vant';
import { uploadApi } from '../api/upload';

export type InvoiceFile = UploaderFileListItem & { original?: string; company?: number };

export function useInvoiceOriginal(companyId: () => number | undefined) {
  const files = ref<InvoiceFile[]>([]);
  const hint = computed(() => {
    if (files.value.some(file => file.company !== companyId())) return '开票公司已变更，请移除原件后重新选择。';
    if (files.value.some(file => file.status === 'failed')) return '部分原件上传失败，请移除标有「上传失败」的文件后重新选择。';
    if (files.value.some(file => !file.original)) return '原件上传中，请等待上传完成。';
    return '';
  });
  const url = computed(() => hint.value ? '' : files.value.map(file => file.original).join(','));

  async function upload(item: InvoiceFile | InvoiceFile[]) {
    const batch = Array.isArray(item) ? item : [item];
    const company = companyId();
    for (const file of batch) {
      file.company = company;
      file.original = undefined;
      file.status = 'uploading';
      file.message = '等待上传';
    }
    for (const file of batch) {
      if (!files.value.includes(file)) continue;
      try {
        file.message = '上传中';
        if (!company || !file.file) throw new Error('请先选择合同和文件');
        const result = await uploadApi.upload(file.file, { invoiceCompany: company });
        if (!result.data.url) throw new Error('未取得附件地址');
        file.original = result.data.url;
        file.status = 'done';
        file.message = '';
      } catch {
        file.status = 'failed';
        file.message = '上传失败';
      }
    }
  }
  return { files, url, hint, upload };
}
