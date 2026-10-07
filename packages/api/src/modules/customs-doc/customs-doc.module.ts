import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CustomsDoc, CustomsDocOrder } from './customs-doc.entity';
import { CustomsDocService } from './customs-doc.service';
import { CustomsDocController } from './customs-doc.controller';

@Module({
  imports: [TypeOrmModule.forFeature([CustomsDoc, CustomsDocOrder])],
  controllers: [CustomsDocController],
  providers: [CustomsDocService],
})
export class CustomsDocModule {}
