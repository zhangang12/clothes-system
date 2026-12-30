import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FileService } from '../../common/services/file.service';
import { BankRefundStatement } from '../export-tax/bank-refund-statement.entity';
import { FinAccount } from './entities/fin-account.entity';
import { FinBankAccount } from './entities/fin-bank-account.entity';
import { FinBankDispatchLog } from './entities/fin-bank-dispatch-log.entity';
import { FinBankStatement } from './entities/fin-bank-statement.entity';
import { FinInvoiceOriginal } from './entities/fin-invoice-original.entity';
import { FinOpeningBalance } from './entities/fin-opening-balance.entity';
import { FinPayrollDeductRecon } from './entities/fin-payroll-deduct-recon.entity';
import { FinPayrollFixed } from './entities/fin-payroll-fixed.entity';
import { FinPayrollItem } from './entities/fin-payroll-item.entity';
import { FinPayrollRun } from './entities/fin-payroll-run.entity';
import { FinPeriod } from './entities/fin-period.entity';
import { FinRefundFilingBatch } from './entities/fin-refund-filing-batch.entity';
import { FinRefundFilingLine } from './entities/fin-refund-filing-line.entity';
import { FinReimbursement } from './entities/fin-reimbursement.entity';
import { FinReimbursementItem } from './entities/fin-reimbursement-item.entity';
import { FinReportSnapshot } from './entities/fin-report-snapshot.entity';
import { FinTaxInvoice } from './entities/fin-tax-invoice.entity';
import { FinVatTickBatch } from './entities/fin-vat-tick-batch.entity';
import { FinVoucher } from './entities/fin-voucher.entity';
import { FinVoucherLine } from './entities/fin-voucher-line.entity';
import { FinanceBankController } from './finance-bank.controller';
import { FinanceBankService } from './finance-bank.service';
import { FinanceLedgerController } from './finance-ledger.controller';
import { FinanceLedgerService } from './finance-ledger.service';
import { FinancePayrollController } from './finance-payroll.controller';
import { FinancePayrollService } from './finance-payroll.service';
import { FinancePeriodController } from './finance-period.controller';
import { FinancePeriodService } from './finance-period.service';
import { FinanceRefundController } from './finance-refund.controller';
import { FinanceRefundService } from './finance-refund.service';
import { FinanceReimbursementController } from './finance-reimbursement.controller';
import { FinanceReimbursementService } from './finance-reimbursement.service';
import { FinanceReportController } from './finance-report.controller';
import { FinanceReportService } from './finance-report.service';
import { FinanceSetupController } from './finance-setup.controller';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceTaxInvoiceController } from './finance-tax-invoice.controller';
import { FinanceTaxInvoiceService } from './finance-tax-invoice.service';
import { FinanceVoucherController } from './finance-voucher.controller';
import { FinanceVoucherService } from './finance-voucher.service';

@Module({
  imports: [
    MulterModule.registerAsync({
      inject: [FileService],
      useFactory: (files: FileService) => files.getMulterOptions('private'),
    }),
    TypeOrmModule.forFeature([
      FinAccount,
      FinBankAccount,
      FinPeriod,
      FinOpeningBalance,
      FinBankStatement,
      FinBankDispatchLog,
      FinVoucher,
      FinVoucherLine,
      FinTaxInvoice,
      FinInvoiceOriginal,
      FinVatTickBatch,
      FinRefundFilingBatch,
      FinRefundFilingLine,
      FinPayrollFixed,
      FinPayrollRun,
      FinPayrollItem,
      FinPayrollDeductRecon,
      FinReimbursement,
      FinReimbursementItem,
      FinReportSnapshot,
      BankRefundStatement,
    ]),
  ],
  controllers: [
    FinanceSetupController,
    FinanceVoucherController,
    FinanceBankController,
    FinanceLedgerController,
    FinanceTaxInvoiceController,
    FinanceRefundController,
    FinancePayrollController,
    FinanceReimbursementController,
    FinancePeriodController,
    FinanceReportController,
  ],
  providers: [
    FinanceSetupService,
    FinanceVoucherService,
    FinanceBankService,
    FinanceLedgerService,
    FinanceTaxInvoiceService,
    FinanceRefundService,
    FinancePayrollService,
    FinanceReimbursementService,
    FinancePeriodService,
    FinanceReportService,
  ],
  exports: [
    FinanceSetupService,
    FinanceVoucherService,
    FinanceBankService,
    FinanceLedgerService,
    FinanceTaxInvoiceService,
    FinanceRefundService,
    FinancePayrollService,
    FinanceReimbursementService,
    FinancePeriodService,
    FinanceReportService,
  ],
})
export class FinanceModule {}
