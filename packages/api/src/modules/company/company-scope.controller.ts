import { Body, Controller, DefaultValuePipe, Get, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CompanyQueueService } from './company-queue.service';
import { InternalUser, parseKind } from './company-document';

class AssignCompanyDto {
  @IsInt() @Min(1) companyId: number;
  @IsOptional() @IsString() @MaxLength(250) note?: string;
}

@Controller('company-scope')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CompanyScopeController {
  constructor(private readonly queue: CompanyQueueService) {}

  @Get('options')
  options() { return this.queue.options(); }

  @Get('pending')
  list(@Req() req: { user: InternalUser }, @Query('kind') kind: string, @Query('keyword') keyword: string,
       @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
       @Query('size', new DefaultValuePipe(20), ParseIntPipe) size: number) {
    return this.queue.list(req.user, kind ? parseKind(kind) : undefined, keyword, page, size);
  }

  @Get('pending/:kind/:id')
  detail(@Req() req: { user: InternalUser }, @Param('kind') kind: string, @Param('id', ParseIntPipe) id: number) {
    return this.queue.detail(req.user, { kind: parseKind(kind), id });
  }

  @Post('pending/:kind/:id/assign')
  assign(@Req() req: { user: InternalUser }, @Param('kind') kind: string, @Param('id', ParseIntPipe) id: number, @Body() dto: AssignCompanyDto) {
    return this.queue.assign(req.user, { kind: parseKind(kind), id }, dto.companyId, dto.note?.trim());
  }
}


@Controller('company-assignments')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CompanyAssignmentController {
  constructor(private readonly queue: CompanyQueueService) {}

  @Get(':kind/:id')
  history(@Req() req: { user: InternalUser }, @Param('kind') kind: string, @Param('id', ParseIntPipe) id: number) {
    return this.queue.history(req.user, { kind: parseKind(kind), id });
  }
}
