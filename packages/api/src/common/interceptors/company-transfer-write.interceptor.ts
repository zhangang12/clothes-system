import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { defer, lastValueFrom } from 'rxjs';

const documentControllers = new Set([
  'samples', 'quotes', 'orders', 'contracts', 'reconciliations', 'payments', 'settlements',
  'export-invoices', 'domestic-invoices', 'customs-docs', 'portal/contracts', 'company-scope', 'company-profiles',
]);

// Ordinary writes run concurrently. A transfer waits for in-flight document writes, including
// supplier actions, so a handler that read the old owner cannot save a new link after correction.
@Injectable()
export class CompanyTransferWriteInterceptor implements NestInterceptor {
  private previousTransfer = Promise.resolve();
  private readonly writers = new Set<Promise<void>>();

  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest();
    const resource = Reflect.getMetadata(PATH_METADATA, context.getClass());
    const transfer = resource === 'company-scope/:kind/:id' && context.getHandler().name === 'confirm';
    if (!transfer && (!documentControllers.has(resource) || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method))) {
      return next.handle();
    }
    return defer(() => this.schedule(transfer, () => lastValueFrom(next.handle(), { defaultValue: undefined })));
  }

  private async schedule<T>(transfer: boolean, action: () => Promise<T>): Promise<T> {
    const earlierTransfer = this.previousTransfer;
    const earlierWrites = transfer ? [...this.writers] : [];
    let release!: () => void;
    const finished = new Promise<void>(resolve => { release = resolve; });
    if (transfer) this.previousTransfer = finished;
    else this.writers.add(finished);
    try {
      await earlierTransfer;
      if (earlierWrites.length) await Promise.all(earlierWrites);
      return await action();
    } finally {
      this.writers.delete(finished);
      release();
    }
  }
}
