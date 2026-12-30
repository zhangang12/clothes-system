import { BadRequestException, CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { DataSource } from 'typeorm';
import { Observable } from 'rxjs';
import { CompanyProfile } from '../../modules/company/company-profile.entity';
import { withCompany } from '../company-scope';

@Injectable()
export class CompanyScopeInterceptor implements NestInterceptor {
  constructor(private readonly db: DataSource) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest();
    if (request.user?.type !== 'admin') return next.handle();
    // Company maintenance and the shared classification queue have their own permissions.
    const resource = Reflect.getMetadata(PATH_METADATA, context.getClass());
    const printProfile = resource === 'company-profiles' && context.getHandler().name === 'printProfile';
    const signFile = resource === 'uploads' && context.getHandler().name === 'sign' && /(?:export-invoices|supplier-invoices|check-documents)/.test(String(request.query?.p || ''));
    if (!printProfile && !signFile && !['samples', 'quotes', 'orders', 'contracts', 'reconciliations', 'payments', 'settlements',
      'export-invoices', 'domestic-invoices', 'export-tax', 'customs-docs', 'stats', 'change-logs', 'company-assignments', 'company-scope/:kind/:id', 'factories', 'customers',
      'finance/setup', 'finance/bank', 'finance/tax-invoices', 'finance/refund', 'finance/payroll', 'finance/reimbursements', 'finance/vouchers', 'finance/ledger', 'finance/period', 'finance/reports'].includes(resource)) return next.handle();
    const header = request.headers['x-company-profile-id'];
    if (header !== undefined && (typeof header !== 'string' || !/^[1-9]\d*$/.test(header) || !Number.isSafeInteger(Number(header)))) {
      throw new BadRequestException('请选择有效的本司主体');
    }
    const row = await this.db.getRepository(CompanyProfile).findOne({
      where: header === undefined ? { deleted: 0 } : { id: Number(header), deleted: 0 },
      order: { is_default: 'DESC', id: 'ASC' }, select: ['id'],
    });
    if (!row) throw new BadRequestException('请先在基础资料中维护或重新选择本司主体');
    return new Observable(subscriber => withCompany(Number(row.id), () => next.handle().subscribe(subscriber)));
  }
}
