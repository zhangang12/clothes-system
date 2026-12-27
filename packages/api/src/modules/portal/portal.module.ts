import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PortalController, PortalProfileController } from './portal.controller';
import { PortalService } from './portal.service';
import { SupplierAccount } from '../auth/supplier-account.entity';
import { Contract } from '../contract/contract.entity';
import { ContractMaterial } from '../contract/contract-material.entity';
import { ContractShipment } from '../contract/contract-shipment.entity';
import { ContractShipmentItem } from '../contract/contract-shipment-item.entity';
import { ContractPortalLog } from '../contract/contract-portal-log.entity';
import { Reconciliation } from '../reconciliation/reconciliation.entity';
import { ReconciliationShipment } from '../reconciliation/reconciliation-shipment.entity';
import { PaymentRequest } from '../payment/payment-request.entity';
import { OrderMain } from '../order/order-main.entity';
import { OrderMaterial } from '../order/order-material.entity';
import { OrderSizeMatrix } from '../order/order-size-matrix.entity';
import { Factory } from '../factory/factory.entity';
import { CompanyProfile } from '../company/company-profile.entity';

@Module({
  imports: [TypeOrmModule.forFeature([
    SupplierAccount, Contract, ContractMaterial, ContractShipment, ContractShipmentItem, ContractPortalLog, OrderMain, OrderMaterial, OrderSizeMatrix, Reconciliation, ReconciliationShipment, PaymentRequest, Factory, CompanyProfile,
  ])],
  controllers: [PortalController, PortalProfileController],
  providers: [PortalService],
  exports: [PortalService],
})
export class PortalModule {}
