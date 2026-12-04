import { computed, ref } from 'vue';
import type { UploaderFileListItem } from 'vant';
import { uploadApi } from '../api/upload';

type InvoiceFile = UploaderFileListItem & { original?: string; company?: number };

export function useInvoiceOriginal(companyId: () => number | undefined) {
  const files = ref<InvoiceFile[]>([]);
  const url = computed(() => files.value[0]?.company === companyId() ? files.value[0]?.original ?? '' : '');
  const hint = computed(() => {
    if (!files.value.length || url.value) return '';
    if (files.value[0].company !== companyId()) return '开票公司已变更，请重新选择原件。';
    return files.value[0].status === 'failed'
      ? '原件上传失败，请移除后重新选择文件。'
      : '原件上传中，请等待上传完成。';
  });

  async function upload(item: InvoiceFile | InvoiceFile[]) {
    const file = Array.isArray(item) ? item[0] : item;
    file.status = 'uploading';
    file.message = '上传中';
    try {
      const company = companyId();
      file.company = company;
      if (!company || !file.file) throw new Error('请先选择合同');
      const result = await uploadApi.upload(file.file, { invoiceCompany: company });
      if (!result.data.url) throw new Error('未取得附件地址');
      // 上传结果只属于本次所选的文件，移除或重选后旧请求不能回填。
      file.original = result.data.url;
      file.status = 'done';
      file.message = '';
    } catch {
      file.status = 'failed';
      file.message = '上传失败';
    }
  }
  return { files, url, hint, upload };
}
