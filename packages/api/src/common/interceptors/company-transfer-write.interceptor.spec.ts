import { Controller, ExecutionContext } from '@nestjs/common';
import { defer, lastValueFrom } from 'rxjs';
import { CompanyTransferWriteInterceptor } from './company-transfer-write.interceptor';

@Controller('portal/contracts') class PortalWrites {}
@Controller('company-scope/:kind/:id') class Transfers { confirm() {} }
@Controller('payments') class Payments {}

it('先完成在途的供应商写入，再办理主体更正，更正失败也会唤醒后续付款操作', async () => {
  const gate = new CompanyTransferWriteInterceptor();
  const events: string[] = [];
  let finishWrite!: () => void;
  const heldWrite = new Promise<void>(resolve => { finishWrite = resolve; });
  function post(controller: Function, handler: Function, work: () => Promise<void>) {
    const ctx = { getClass: () => controller, getHandler: () => handler,
      switchToHttp: () => ({getRequest: () => ({method: 'POST'})}) } as unknown as ExecutionContext;
    return lastValueFrom(gate.intercept(ctx, {handle: () => defer(work)}));
  }
  const supplier = post(PortalWrites, () => {}, async () => {
    events.push('供应商核对旧主体');
    await heldWrite;
    events.push('供应商保存对账');
  });
  const ordinary = post(Payments, () => {}, async () => { events.push('同时办理普通付款'); });
  const correction = post(Transfers, Transfers.prototype.confirm, async () => {
    events.push('重新核对范围');
    throw new Error('预览已过期');
  });
  const later = post(Payments, () => {}, async () => { events.push('后续付款'); });
  await ordinary;
  expect(events).toEqual(['供应商核对旧主体', '同时办理普通付款']);
  finishWrite();
  await expect(correction).rejects.toThrow('预览已过期');
  await Promise.all([supplier, later]);
  expect(events.slice(2)).toEqual(['供应商保存对账', '重新核对范围', '后续付款']);
});
