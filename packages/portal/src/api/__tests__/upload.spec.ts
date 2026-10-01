import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockPost = vi.fn().mockResolvedValue({ data: { url: '/api/v1/uploads/file?p=private%2Fa.pdf' } });
vi.mock('../index', () => ({ http: { post: (...a: any[]) => mockPost(...a) } }));
const mockToast = vi.fn();
vi.mock('vant', () => ({ showToast: (o: any) => mockToast(o) }));

import { uploadApi, UPLOAD_TIMEOUT_MS } from '../upload';
import { UPLOAD_MAX_BYTES } from '@i9/types';

const sized = (name: string, size: number) => ({ name, size } as unknown as File);

/**
 * #164（2026-09-30）：后台订单附件超上限被拒却只说「上传失败」（10-01 上限提到 100MB）。门户的发票、发货附件、盖章照片、反馈图片
 * 都走这一个 upload，同样上传前查大小、说清多大；超时也与后台对齐（B089 只修了后台）。
 */
describe('门户上传（#164 / B089）', () => {
  beforeEach(() => { mockPost.mockClear(); mockToast.mockClear(); });

  it('超过上限（100MB）：不发请求，弹提示写清文件名、大小和上限', async () => {
    const e = await uploadApi.upload(sized('发票.pdf', 125 * 1024 * 1024), { sensitive: true }).catch((x) => x);
    expect(mockPost).not.toHaveBeenCalled();
    expect(e).toBeInstanceOf(Error);
    const msg = mockToast.mock.calls[0][0].message;
    expect(msg).toContain('发票.pdf');
    expect(msg).toContain('125.0 MB');
    expect(msg).toContain('100 MB');
  });

  it('不超限照常上传，并带上长超时（全局 15 秒对大 PDF 必失败）', async () => {
    await uploadApi.upload(sized('发票.pdf', UPLOAD_MAX_BYTES), { sensitive: true });
    expect(UPLOAD_TIMEOUT_MS).toBeGreaterThanOrEqual(8 * 60_000); // 100MB 走 2Mbps 上行约 7 分钟
    expect(mockPost).toHaveBeenCalledWith('/uploads?sensitive=1', expect.anything(),
      expect.objectContaining({ timeout: UPLOAD_TIMEOUT_MS }));
    expect(mockToast).not.toHaveBeenCalled();
  });
});
