import { Body, Controller, Param, ParseIntPipe, Post, Req, UseGuards } from '@nestjs/common';
import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { UserRole } from '@i9/types';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { InternalUser, parseKind } from './company-document';
import { CompanyTransferService } from './company-transfer.service';

class TransferTarget {
  @IsInt() @Min(1) companyId: number;
  @IsOptional() @IsBoolean() keepOrderCompany?: boolean;
}

class ConfirmTransfer extends TransferTarget {
  @IsString() @IsNotEmpty() @MaxLength(128) version: string;
  @IsOptional() @IsString() @MaxLength(250) note?: string;
}

@Controller('company-scope/:kind/:id')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.BUSINESS, UserRole.FINANCE)
export class CompanyTransferController {
  constructor(private readonly service: CompanyTransferService) {}

  @Post('transfer-preview')
  async preview(@Req() req: { user: InternalUser }, @Param('kind') kind: string,
    @Param('id', ParseIntPipe) id: number, @Body() dto: TransferTarget) {
    const result = await this.service.preview(req.user, { kind: parseKind(kind), id }, dto.companyId, dto.keepOrderCompany);
    return {
      fromCompany: { id: result.fromCompanyId, name: result.fromCompanyName },
      toCompany: { id: result.toCompanyId, name: result.toCompanyName },
      documents: result.documents, blockers: result.blockers, version: result.token,
      canKeepOrderCompany: result.canKeepOrderCompany, retainedOrders: result.retainedOrders,
      retainedInvoices: result.retainedInvoices,
    };
  }

  @Post('transfer')
  async confirm(@Req() req: { user: InternalUser }, @Param('kind') kind: string,
    @Param('id', ParseIntPipe) id: number, @Body() dto: ConfirmTransfer) {
    const result = await this.service.apply(req.user, { kind: parseKind(kind), id }, dto.companyId, dto.version, dto.note?.trim(), dto.keepOrderCompany);
    return { count: result.documents.length };
  }
}
