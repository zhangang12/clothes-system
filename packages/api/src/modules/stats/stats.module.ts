import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StatsController } from './stats.controller';
import { StatsService } from './stats.service';
import { SampleGarment } from '../sample/sample-garment.entity';
import { Quotation } from '../quote/quotation.entity';
import { OrderMain } from '../order/order-main.entity';
import { Settlement } from '../settlement/settlement.entity';
import { CustomerModule } from '../customer/customer.module';
import { CustomerStyleStatsController } from './customer-style-stats.controller';
import { CustomerStyleStatsService } from './customer-style-stats.service';

@Module({
  imports: [TypeOrmModule.forFeature([SampleGarment, Quotation, OrderMain, Settlement]), CustomerModule],
  controllers: [StatsController, CustomerStyleStatsController],
  providers: [StatsService, CustomerStyleStatsService],
})
export class StatsModule {}
