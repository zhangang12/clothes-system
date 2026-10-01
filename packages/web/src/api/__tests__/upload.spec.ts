import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockPost = vi.fn().mockResolvedValue({ data: { url: '/api/v1/uploads/file?p=misc%2Fa.pdf' } });
vi.mock('../index', () => ({ http: { post: (...a: any[]) => mockPost(...a) } }));

import { uploadApi, UPLOAD_TIMEOUT_MS, uploadErrMsg, UploadOversizeError } from '../upload';
import { UPLOAD_MAX_BYTES, UPLOAD_413_MSG } from '@i9/types';

const fileOf = (name: string) => ({ name, size: 10 * 1024 * 1024 } as unknown as File);

describe('uploadApi 超时（B089）', () => {
  beforeEach(() => { mockPost.mockClear(); });

  it('B089 上传单独给更长超时——全局 15s 对 20MB 附件必报「上传失败」，服务端却可能已落盘', () => {
    expect(UPLOAD_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });

  it('B089 每次上传都把这个超时带上', async () => {
    await uploadApi.upload(fileOf('对账单.pdf'));
    expect(mockPost).toHaveBeenCalledWith('/uploads', expect.anything(),
      expect.objectContaining({ timeout: UPLOAD_TIMEOUT_MS }));
  });

  it('B089 敏感附件走 sensitive=1，超时同样放宽', async () => {
    await uploadApi.upload(fileOf('水单.pdf'), { sensitive: true });
    expect(mockPost).toHaveBeenCalledWith('/uploads?sensitive=1', expect.anything(),
      expect.objectContaining({ timeout: UPLOAD_TIMEOUT_MS }));
  });

  it('B089 Content-Type 仍是 multipart（别把 headers 覆盖掉）', async () => {
    await uploadApi.upload(fileOf('a.png'));
    expect(mockPost.mock.calls[0][2].headers['Content-Type']).toBe('multipart/form-data');
  });
});

/**
 * #164（2026-09-30 Helen：「订单管理里不能上传PDF附件」）：真因是 PDF 超过当时 20MB 的上限（10-01 提到 100MB），生产 9-30 订单 134 连续 4 次 413，
 * 页面只弹「网络错误」「上传失败」，看不出是文件太大。现在上传前就查大小，说清多大、上限多少，不发请求。
 */
describe('上传大小上限（#164）', () => {
  beforeEach(() => { mockPost.mockClear(); });
  const sized = (name: string, size: number) => ({ name, size } as unknown as File);

  it('超过上限（100MB）：不发请求，报错里写清文件名、大小和上限', async () => {
    const e = await uploadApi.upload(sized('大货纸板.pdf', 137.25 * 1024 * 1024)).catch((x) => x);
    expect(mockPost).not.toHaveBeenCalled();
    expect(e).toBeInstanceOf(UploadOversizeError);
    expect(e.message).toContain('大货纸板.pdf');
    expect(e.message).toContain('137.3 MB');
    expect(e.message).toContain('100 MB');
    expect(uploadErrMsg(e)).toBe(e.message);
  });

  it('正好等于上限放行（与后端 multer 同口径：超过才拒）', async () => {
    await uploadApi.upload(sized('a.pdf', UPLOAD_MAX_BYTES));
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('服务器回 413（nginx HTML / 后端英文）一律换成「文件太大」那句', () => {
    expect(uploadErrMsg({ response: { status: 413, data: '<html>413 Request Entity Too Large</html>' } })).toBe(UPLOAD_413_MSG);
    expect(uploadErrMsg({ response: { status: 413, data: { msg: 'File too large' } } })).toBe(UPLOAD_413_MSG);
  });

  it('其它失败照旧用后端原话，没有就用调用方给的兜底', () => {
    expect(uploadErrMsg({ response: { status: 400, data: { msg: '不支持的文件类型' } } })).toBe('不支持的文件类型');
    expect(uploadErrMsg(new Error('x'), '水单上传失败')).toBe('水单上传失败');
  });
});

describe('上限 100MB（10-01 老板拍板）', () => {
  it('上限是 100MB，超时够 100MB 走慢上行（≥ 8 分钟：2Mbps 传 100MB 约 7 分钟）', () => {
    expect(UPLOAD_MAX_BYTES).toBe(100 * 1024 * 1024);
    expect(UPLOAD_TIMEOUT_MS).toBeGreaterThanOrEqual(8 * 60_000);
  });
});
