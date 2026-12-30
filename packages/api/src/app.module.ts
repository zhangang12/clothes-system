import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { CompanyScopeInterceptor } from './common/interceptors/company-scope.interceptor';
import { CompanyTransferWriteInterceptor } from './common/interceptors/company-transfer-write.interceptor';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { databaseConfig } from './config/database.config';
import { AuthModule } from './modules/auth/auth.module';
import { FactoryModule } from './modules/factory/factory.module';
import { CustomerModule } from './modules/customer/customer.module';
import { SampleModule } from './modules/sample/sample.module';
import { QuoteModule } from './modules/quote/quote.module';
import { OrderModule } from './modules/order/order.module';
import { ContractModule } from './modules/contract/contract.module';
import { PortalModule } from './modules/portal/portal.module';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module';
import { PaymentModule } from './modules/payment/payment.module';
import { SettlementModule } from './modules/settlement/settlement.module';
import { ExportTaxModule } from './modules/export-tax/export-tax.module';
import { FinanceModule } from './modules/finance/finance.module';
import { ExportInvoiceModule } from './modules/invoice/export-invoice.module';
import { ChangeLogModule } from './common/changelog/change-log.module';
import { StatsModule } from './modules/stats/stats.module';
import { CustomsDocModule } from './modules/customs-doc/customs-doc.module';
import { CompanyModule } from './modules/company/company.module';
import { DictModule } from './modules/dict/dict.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { ErrorLogModule } from './modules/error-log/error-log.module';
import { OpsModule } from './modules/ops/ops.module';
import { NumberingModule } from './common/services/numbering.module';
import { SysConfigModule } from './common/config/sys-config.module';
import { FileModule } from './common/services/file.module';
import { UploadModule } from './modules/upload/upload.module';

@Module({
  providers: [
    { provide: APP_INTERCEPTOR, useClass: CompanyTransferWriteInterceptor },
    { provide: APP_INTERCEPTOR, useClass: CompanyScopeInterceptor },
  ],
  imports: [
    // 配置模块
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),

    // 供应商门户登录只使用 global，管理端登录仍使用 login 和 global。
    ThrottlerModule.forRoot([
      { name: 'login', ttl: 60000, limit: 10 },
      { name: 'global', ttl: 60000, limit: 300 },
    ]),

    // 数据库
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: databaseConfig,
      inject: [ConfigService],
    }),

    // 公共服务
    NumberingModule,
    ChangeLogModule,
    SysConfigModule,
    FileModule,

    // 业务模块
    AuthModule,
    FactoryModule,
    CustomerModule,
    SampleModule,
    QuoteModule,
    OrderModule,
    ContractModule,
    PortalModule,
    ReconciliationModule,
    PaymentModule,
    SettlementModule,
    ExportInvoiceModule,
    ExportTaxModule,
    FinanceModule,
    StatsModule,
    CustomsDocModule,
    CompanyModule,
    UploadModule,
    DictModule,
    FeedbackModule,
    ErrorLogModule,
    OpsModule,
  ],
})
export class AppModule {}
