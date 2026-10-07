import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { CustomerStyleStatsService } from './customer-style-stats.service';
import { QueryCustomerStylesDto } from './dto/query-customer-styles.dto';

// #76 qiao「筛选客户名称，可统计出每个款的下单件数，单价和总价」。
// 与「订单维度统计」同一道菜单授权（能看见报表菜单的人才能调）；机密客户另按客户授权过滤
@ApiTags('报表统计')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@Controller('stats')
export class CustomerStyleStatsController {
  constructor(private readonly service: CustomerStyleStatsService) {}

  @Get('customer-styles')
  @MenuAccess('reports')
  @ApiOperation({ summary: '客户 × 款号统计：每款件数、单价、金额（#76）' })
  customerStyles(@Query() q: QueryCustomerStylesDto, @Request() req: any) {
    return this.service.customerStyles(q, req.user);
  }
}
