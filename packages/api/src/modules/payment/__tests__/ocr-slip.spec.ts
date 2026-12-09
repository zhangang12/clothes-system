import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { extname } from 'node:path';
import { PaymentController } from '../payment.controller';
import { ROLES_KEY } from '../../../common/decorators/roles.decorator';
import { PAYMENT_SLIP_ROLES, UserRole } from '@i9/types';

// #214：OCR 端点只负责白名单/临时文件生命周期，识别本身由 python 脚本（incoming 单测覆盖解析规则）
jest.mock('../../upload/invoice-ocr', () => ({
  readBankSlip: jest.fn(),
  readPaymentReceipt: jest.fn(),
}));
import { readBankSlip } from '../../upload/invoice-ocr';

const ocr = readBankSlip as unknown as jest.Mock;
const controller = () => new PaymentController({} as any, {} as any);
const slipFile = (overrides: any = {}) => ({
  fieldname: 'file', originalname: 'bank-slip.pdf', mimetype: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4 test'), size: 12, ...overrides,
});

describe('POST /payments/ocr-slip (#214 银行水单识别)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('权限与挂水单同一份 PAYMENT_SLIP_ROLES', () => {
    expect(Reflect.getMetadata(ROLES_KEY, PaymentController.prototype.ocrSlip)).toEqual([...PAYMENT_SLIP_ROLES]);
    expect(Reflect.getMetadata(ROLES_KEY, PaymentController.prototype.ocrSlip))
      .toEqual(expect.arrayContaining([UserRole.BUSINESS, UserRole.SHIPPING, UserRole.FINANCE, UserRole.ADMIN]));
  });

  it('PDF：写临时文件交给识别器，识别后删除临时文件，结果原样返回', async () => {
    const result = { bankSerialNo: 'NJ202612080001', txDate: '2026-12-08', amount: '12580.00' };
    let tempPath = '';
    ocr.mockImplementation(async (path: string) => {
      tempPath = path;
      expect(existsSync(path)).toBe(true); // OCR 进程读得到
      expect(extname(path)).toBe('.pdf');
      return result;
    });
    const out = await controller().ocrSlip(slipFile() as any);
    expect(out).toEqual(result);
    expect(ocr).toHaveBeenCalledTimes(1);
    expect(existsSync(tempPath)).toBe(false); // finally 里清掉了，不留孤儿文件
  });

  it('图片：png/jpeg/webp 白名单放行（MIME 有、扩展名没有时按 MIME 落后缀）', async () => {
    ocr.mockResolvedValue({ bankSerialNo: null, txDate: null, amount: null });
    for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
      let ext = '';
      ocr.mockImplementationOnce(async (path: string) => { ext = extname(path); return { bankSerialNo: null, txDate: null, amount: null }; });
      await expect(controller().ocrSlip(slipFile({ originalname: 'slip', mimetype: mime }) as any)).resolves.toBeDefined();
      expect(ext).not.toBe('');
    }
  });

  it('识别不到字段返回 null（不编造），message 由识别器给出时透传', async () => {
    ocr.mockResolvedValue({ bankSerialNo: null, txDate: null, amount: null, message: '识别服务正忙' });
    await expect(controller().ocrSlip(slipFile() as any)).resolves.toEqual({
      bankSerialNo: null, txDate: null, amount: null, message: '识别服务正忙',
    });
  });

  it('未选择文件 / 空文件 → 400', async () => {
    await expect(controller().ocrSlip(undefined as any)).rejects.toThrow(BadRequestException);
    await expect(controller().ocrSlip(slipFile({ buffer: Buffer.alloc(0) }) as any)).rejects.toThrow('请选择要识别的银行水单');
    expect(ocr).not.toHaveBeenCalled();
  });

  it('非图片/PDF（如 Word/Excel）→ 400，不触发识别', async () => {
    for (const file of [
      slipFile({ originalname: 'slip.docx', mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
      slipFile({ originalname: 'slip.xlsx', mimetype: 'application/vnd.ms-excel' }),
      slipFile({ originalname: 'slip.exe', mimetype: 'application/octet-stream' }),
    ]) {
      await expect(controller().ocrSlip(file as any)).rejects.toThrow('仅支持 PNG/JPG/WEBP 图片或 PDF');
    }
    expect(ocr).not.toHaveBeenCalled();
  });
});
