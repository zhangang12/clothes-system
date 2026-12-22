import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { PaymentApprovalStatus, ReconcileType, UserRole } from '@i9/types';
import { PaymentService } from '../payment.service';
import { PaymentRequest } from '../payment-request.entity';
import { LinkPaymentContractDto } from '../dto/link-contract.dto';
import { readContractPrepaymentBalances } from '../contract-prepayment-balance';
import { attachSupplierInvoices } from '../supplier-invoice-view';
import { withCompany } from '../../../common/company-scope';

describe('#230/#231 非合同付款补关联合同', () => {
  const makePr = (over: Partial<PaymentRequest> = {}) => ({
    id: 85,
    pr_no: 'PR-NC-20261123-003',
    company_id: 1,
    type: ReconcileType.NO_CONTRACT,
    reconcile_id: null,
    contract_id: null,
    factory_id: 119,
    amount: 1439.9,
    prepay_offset: 0,
    actual_pay: 1439.9,
    paid_total: 0,
    approval_status: PaymentApprovalStatus.APPROVED,
    slip_url: null,
    invoice_no: '26322000008844278761',
    invoice_url: '/u/inv.pdf',
    related_style_no: '',
    created_by: 9,
    deleted: 0,
    ...over,
  }) as unknown as PaymentRequest;

  const buildService = (pr: PaymentRequest | null, contractRow: any, recLineRows: any[] = []) => {
    const queries: Array<{ sql: string; params: any[] }> = [];
    const manager: any = {
      findOne: jest.fn(async () => (pr ? { ...pr } : null)),
      save: jest.fn(async (_cls: any, entity: any) => entity),
      query: jest.fn(async (sql: string, params: any[] = []) => {
        queries.push({ sql, params });
        if (sql.includes('SELECT company_id FROM payment_request')) return pr ? [{ company_id: pr.company_id }] : [];
        if (sql.includes('FROM payment_request_line')) return recLineRows;
        if (sql.includes('FROM contract WHERE id = ?')) return contractRow ? [contractRow] : [];
        return [];
      }),
    };
    const dataSource: any = {
      transaction: jest.fn(async (_iso: any, cb?: any) => (typeof _iso === 'function' ? _iso(manager) : cb(manager))),
    };
    const svc = new PaymentService(
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, dataSource,
    );
    return { svc, manager, queries };
  };

  it('DTO 校验 contract_id 须为正整数', async () => {
    expect(await validate(plainToInstance(LinkPaymentContractDto, { contract_id: '268' }))).toHaveLength(0);
    expect(await validate(plainToInstance(LinkPaymentContractDto, { contract_id: 0 }))).not.toHaveLength(0);
    expect(await validate(plainToInstance(LinkPaymentContractDto, {}))).not.toHaveLength(0);
  });

  it('待付款与已付款的非合同申请补关联合同：保留原单号、状态、已付金额与发票，写入 contract_id/款号/审计日志并标记结算待重算', async () => {
    const contract = { id: 268, contract_no: 'HT-20260916-007', factory_id: 119, order_id: 55, style_nos: 'DTFW264043', status: 'DRAFT' };
    for (const status of [PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID]) {
      const pr = makePr({ approval_status: status, paid_total: status === PaymentApprovalStatus.PAID ? 1439.9 : 0 });
      const { svc, queries } = buildService(pr, contract);
      const res = await withCompany(1, () => svc.linkPaymentRequestContract(85, 268, { id: 9, role: UserRole.BUSINESS }));
      expect(res).toMatchObject({
        pr_no: 'PR-NC-20261123-003',
        type: ReconcileType.CONTRACT,
        contract_id: 268,
        contract_no: 'HT-20260916-007',
        approval_status: status,
        paid_total: pr.paid_total,
        invoice_no: '26322000008844278761',
        related_style_no: 'DTFW264043',
      });
      expect(queries.some((q) => q.sql.includes('INSERT INTO change_log') && q.params.includes('CONTRACT:HT-20260916-007(#268)'))).toBe(true);
      expect(queries.some((q) => q.sql.includes('UPDATE settlement SET needs_recalc = 1') && q.params[0] === 55)).toBe(true);
    }
  });

  it('权限与边界拦截：非经办业务 403、跨工厂 400、作废合同 400、已作废/已驳回/已是合同付款/已挂对账单 400、合同不存在 404', async () => {
    const contract = { id: 268, contract_no: 'HT-1', factory_id: 119, order_id: null, style_nos: null, status: 'DRAFT' };
    await expect(withCompany(1, () => buildService(makePr(), contract).svc.linkPaymentRequestContract(85, 268, { id: 99, role: UserRole.BUSINESS }))).rejects.toThrow(ForbiddenException);
    await expect(withCompany(1, () => buildService(makePr(), { ...contract, factory_id: 73 }).svc.linkPaymentRequestContract(85, 268, { id: 9, role: UserRole.BUSINESS }))).rejects.toThrow(BadRequestException);
    await expect(withCompany(1, () => buildService(makePr(), { ...contract, status: 'CANCELLED' }).svc.linkPaymentRequestContract(85, 268, { id: 9, role: UserRole.BUSINESS }))).rejects.toThrow(BadRequestException);
    await expect(withCompany(1, () => buildService(makePr(), null).svc.linkPaymentRequestContract(85, 268, { id: 9, role: UserRole.BUSINESS }))).rejects.toThrow(NotFoundException);
    await expect(withCompany(1, () => buildService(makePr({ type: ReconcileType.CONTRACT }), contract).svc.linkPaymentRequestContract(85, 268, { id: 1, role: UserRole.ADMIN }))).rejects.toThrow(BadRequestException);
    await expect(withCompany(1, () => buildService(makePr({ approval_status: PaymentApprovalStatus.VOIDED }), contract).svc.linkPaymentRequestContract(85, 268, { id: 1, role: UserRole.ADMIN }))).rejects.toThrow(BadRequestException);
    await expect(withCompany(1, () => buildService(makePr({ reconcile_id: 12 as any }), contract).svc.linkPaymentRequestContract(85, 268, { id: 1, role: UserRole.ADMIN }))).rejects.toThrow(BadRequestException);
    await expect(withCompany(1, () => buildService(makePr(), contract, [{ id: 1 }]).svc.linkPaymentRequestContract(85, 268, { id: 1, role: UserRole.ADMIN }))).rejects.toThrow(BadRequestException);
  });

  it('补关联合同后原 EXPENSE 明细行计入该合同已付余额，且供应商发票状态显示「直挂合同」', async () => {
    const db: any = {
      query: jest.fn(async (sql: string) => {
        if (sql.startsWith('WITH selected')) return [];
        if (sql.includes('FROM contract WHERE')) return [{ id: 268, contract_no: 'HT-268', currency: 'CNY', total_amount: '3984.3000', deposit_ratio: 0 }];
        if (sql.includes('FROM prepayment p')) return [];
        if (sql.includes('FROM payment_request p')) {
          return [{
            id: 85, pr_no: 'PR-NC-20261123-003', contract_id: 268, reconcile_id: null,
            amount: '1439.9000', prepay_offset: '0.0000', cash: '1439.9000',
            line_id: 117, line_rec: null, line_amount: '1439.9000', line_status: 'APPROVED', line_type: 'EXPENSE',
          }];
        }
        return [];
      }),
    };
    const report = await withCompany(1, () => readContractPrepaymentBalances(db, 119, [268]));
    expect(report.contracts[0]).toMatchObject({
      contract_id: 268,
      cash_paid_amount: 1439.9,
      remaining: 2544.4,
    });

    const reqs: any[] = [{ id: 85, type: 'CONTRACT', contract_id: 268, reconcile_id: null }];
    await attachSupplierInvoices({ query: jest.fn(async () => []) } as any, reqs);
    expect(reqs[0].supplier_invoice_status).toBe('直挂合同');
  });
});
