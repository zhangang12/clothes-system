import { http } from './index';
import { UPLOAD_MAX_BYTES, UPLOAD_413_MSG, uploadOversizeMsg } from '@i9/types';

export interface UploadResult {
  url: string;
  relativePath: string;
  originalName: string;
  size: number;
  mimeType: string;
}

/** 上传单独给更长的超时：走全局 15 秒，大 PDF/Excel 必报「上传失败」、而服务端其实可能已经落盘成孤儿文件（B089）。
 *  只放宽上传这一条请求，不动全局。10-01 上限提到 100MB 后放到 10 分钟：办公室上行 2Mbps 传 100MB 约 7 分钟。 */
export const UPLOAD_TIMEOUT_MS = 600_000;

/** 超限的上传错误：上传前就拦下，不发请求（#164） */
export class UploadOversizeError extends Error {}

/**
 * 上传失败给人看的原因（#164）：超限说清文件多大、上限多少；服务器回 413 同样说「太大」，
 * 不再是 nginx 那页 HTML 解出来的「网络错误 / 上传失败」。其余照旧用后端原话，没有就用 fallback。
 */
export function uploadErrMsg(e: any, fallback = '上传失败'): string {
  if (e instanceof UploadOversizeError) return e.message;
  if (e?.response?.status === 413) return UPLOAD_413_MSG;
  return e?.response?.data?.msg ?? fallback;
}

/** 上传前检查：超过上限直接拒，返回 UploadOversizeError；没超返回 null */
export function checkUploadSize(file: Pick<File, 'name' | 'size'>): UploadOversizeError | null {
  return file.size > UPLOAD_MAX_BYTES ? new UploadOversizeError(uploadOversizeMsg(file.name, file.size)) : null;
}

export const uploadApi = {
  // 复用后端 /api/v1/uploads 端点（图片/PDF/Excel，单个上限见 @i9/types 的 UPLOAD_MAX_MB）
  upload: (file: File, opts?: { sensitive?: boolean; paymentReceipt?: boolean }) => {
    const tooBig = checkUploadSize(file);
    if (tooBig) return Promise.reject(tooBig);
    const fd = new FormData();
    fd.append('file', file);
    return http.post<unknown, { data: UploadResult }>(opts?.paymentReceipt ? '/uploads/payment-receipt?sensitive=1' : opts?.sensitive ? '/uploads?sensitive=1' : '/uploads', fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: UPLOAD_TIMEOUT_MS,
    });
  },
};
