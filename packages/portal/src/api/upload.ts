import { showToast } from 'vant';
import { http } from './index';
import { UPLOAD_MAX_BYTES, uploadOversizeMsg } from '@i9/types';

export interface UploadResult {
  url: string;
  relativePath: string;
  originalName: string;
  size: number;
  mimeType: string;
}

/** 上传单独给 10 分钟超时：与后台同口径（B089；10-01 上限提到 100MB）。全局 15 秒对大 PDF 走慢上行必失败，服务端却可能已落盘 */
export const UPLOAD_TIMEOUT_MS = 600_000;

export const uploadApi = {
  // 复用后端 /api/v1/uploads 端点（供应商 JWT 通过 JwtAuthGuard）
  upload: (file: File, opts?: { sensitive?: boolean; invoiceCompany?: number }) => {
    // #164：超过上限上传前就拦，说清文件多大、上限多少（各处上传框失败时只在缩略图上写「上传失败」，原因靠这条提示）
    if (file.size > UPLOAD_MAX_BYTES) {
      const msg = uploadOversizeMsg(file.name, file.size);
      showToast({ message: msg, duration: 4000 });
      return Promise.reject(new Error(msg));
    }
    const fd = new FormData();
    fd.append('file', file);
    const url = opts?.invoiceCompany ? '/uploads/supplier-invoice/' + opts.invoiceCompany : opts?.sensitive ? '/uploads?sensitive=1' : '/uploads';
    return http.post<unknown, { data: UploadResult }>(url, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: UPLOAD_TIMEOUT_MS,
    });
  },
  /** #236 上传本厂电子章（走专用图片通道，不落 private/，便于两端合同 PDF 直接贴章） */
  uploadSeal: (file: File) => {
    if (file.size > UPLOAD_MAX_BYTES) {
      const msg = uploadOversizeMsg(file.name, file.size);
      showToast({ message: msg, duration: 4000 });
      return Promise.reject(new Error(msg));
    }
    const fd = new FormData();
    fd.append('file', file);
    return http.post<unknown, { data: { url: string } }>('/uploads/supplier-seal', fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: UPLOAD_TIMEOUT_MS,
    });
  },
};
