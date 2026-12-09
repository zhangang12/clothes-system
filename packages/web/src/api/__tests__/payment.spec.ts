import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockPost = vi.fn().mockResolvedValue({ data: { bankSerialNo: 'SN1', txDate: '2026-12-01', amount: '3000.00' } });
const mockPatch = vi.fn().mockResolvedValue({ data: {} });
vi.mock('../index', () => ({
  http: { post: (...a: any[]) => mockPost(...a), patch: (...a: any[]) => mockPatch(...a), get: vi.fn() },
}));

import { paymentSlipApi, paymentRequestApi, prepaymentApi, SLIP_OCR_TIMEOUT_MS } from '../payment';

const fileOf = () => new File(['x'], 'slip.png', { type: 'image/png' });

/**
 * #214（2026-12-08 qiao「付款里上传的银行水单可以直接读取银行流水号、日期及金额」）前端接口契约。
 * 后端：POST /payments/ocr-slip（multipart 字段 file）→ { bankSerialNo, txDate, amount }（识别不到为 null）。
 */
describe('#214 POST /payments/ocr-slip 契约', () => {
  beforeEach(() => { mockPost.mockClear(); });

  it('multipart 字段名 file + 接口路径 + 本地 OCR 长超时（不能用全局 15s）', async () => {
    const res: any = await paymentSlipApi.ocr(fileOf());
    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockPost.mock.calls[0];
    expect(url).toBe('/payments/ocr-slip');
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get('file')).toBeInstanceOf(File);
    expect(config.headers['Content-Type']).toBe('multipart/form-data');
    expect(config.timeout).toBe(SLIP_OCR_TIMEOUT_MS);
    expect(SLIP_OCR_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
    expect(res.data).toMatchObject({ bankSerialNo: 'SN1', txDate: '2026-12-01', amount: '3000.00' });
  });
});

describe('#214 水单流水号 bank_serial_no 透传（DTO 为 snake_case，禁止 forbidNonWhitelisted 400）', () => {
  beforeEach(() => { mockPatch.mockClear(); });

  it('传水单带流水号：body 同时含 slip_url 与 bank_serial_no', async () => {
    await paymentRequestApi.attachSlip(7, '/u/s.png', 'SN-9');
    expect(mockPatch).toHaveBeenCalledWith('/payments/requests/7/slip', { slip_url: '/u/s.png', bank_serial_no: 'SN-9' });
  });

  it('不带流水号时不发该字段（后端 undefined 语义=保留原值，不会被清空）', async () => {
    await paymentRequestApi.attachSlip(7, '/u/s.png');
    expect(mockPatch).toHaveBeenCalledWith('/payments/requests/7/slip', { slip_url: '/u/s.png' });
  });

  it('财务付款 markPaid 与预付款换水单同样透传', async () => {
    await paymentRequestApi.markPaid(8, '/u/p.png', 'SN-10');
    expect(mockPatch).toHaveBeenCalledWith('/payments/requests/8/paid', { slip_url: '/u/p.png', bank_serial_no: 'SN-10' });
    await prepaymentApi.attachSlip(9, '/u/pre.png', 'SN-11');
    expect(mockPatch).toHaveBeenCalledWith('/payments/prepayments/9/slip', { slip_url: '/u/pre.png', bank_serial_no: 'SN-11' });
  });
});
