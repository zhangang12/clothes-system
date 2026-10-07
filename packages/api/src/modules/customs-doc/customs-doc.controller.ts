import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Query, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { CustomsDocService } from './customs-doc.service';
import { CreateCustomsDocDto, QueryCustomsDocDto } from './dto/customs-doc.dto';

// #76 D 清关单据存档。清关工具在「AI 工具集」菜单下，存档的读写跟着同一道菜单授权
@ApiTags('清关单据存档')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@Controller('customs-docs')
export class CustomsDocController {
  constructor(private readonly service: CustomsDocService) {}

  @Post()
  @MenuAccess('ai-tools')
  @ApiOperation({ summary: '存档一版清关单据（箱单/发票/装柜计划文件 + 参数快照）' })
  create(@Body() dto: CreateCustomsDocDto, @Request() req: any) {
    return this.service.create(dto, req.user.id);
  }

  @Get()
  @MenuAccess('ai-tools')
  @ApiOperation({ summary: '清关单据存档列表（可按订单反查）' })
  findAll(@Query() q: QueryCustomsDocDto) {
    return this.service.findAll(q);
  }

  @Get(':id')
  @MenuAccess('ai-tools')
  @ApiOperation({ summary: '清关单据存档详情（含参数快照）' })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  @Delete(':id')
  @MenuAccess('ai-tools')
  @ApiOperation({ summary: '删除存档（存档人或管理员）' })
  remove(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.remove(id, req.user);
  }
}
