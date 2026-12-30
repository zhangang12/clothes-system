import {
  Controller, Get, Post, Patch, Body, Param, Query, Res, Request, ParseIntPipe, UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '@i9/types';
import { FeedbackService } from './feedback.service';
import { CreateFeedbackDto } from './dto/create-feedback.dto';

const INTERNAL_ROLES = [
  UserRole.ADMIN, UserRole.BUSINESS, UserRole.FINANCE, UserRole.CASHIER,
  UserRole.PATTERNMAKER, UserRole.SUPERVISOR, UserRole.SAMPLE_MAKER, UserRole.SHIPPING,
];

@ApiTags('用户反馈')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@Controller('feedbacks')
export class FeedbackController {
  constructor(private readonly service: FeedbackService) {}

  @Post()
  @Roles(...INTERNAL_ROLES) // 任意内部登录用户可提交
  @ApiOperation({ summary: '提交反馈(问题描述+图片)' })
  create(@Body() dto: CreateFeedbackDto, @Request() req: any) {
    return this.service.create(dto, req.user.id, req.user.username);
  }

  @Get()
  // 改为按「反馈管理」菜单授权（2026-08-15）：管理员/主管恒可见；
  // 其他账号由管理员在「账号管理」里逐个勾选开通（业务提出要能查全量反馈，
  // 但不能因此把整套管理权限一起给出去）。写操作仍限管理员，见下方 markHandled。
  @MenuAccess('feedbacks')
  @ApiOperation({ summary: '反馈列表(管理员/已开通「反馈管理」菜单的账号)' })
  findAll(@Query() query: { page?: number; size?: number; status?: string }) {
    return this.service.findAll(query);
  }

  // ↓ 提交人自助:我的反馈 + 未读回复数 + 标记已读(全体内部用户,须在 :id 路由之前声明)
  @Get('mine')
  @Roles(...INTERNAL_ROLES)
  @ApiOperation({ summary: '我的反馈(含管理员回复)' })
  mine(@Query() query: { page?: number; size?: number }, @Request() req: any) {
    return this.service.mine(req.user.id, query);
  }

  @Get('mine/unread')
  @Roles(...INTERNAL_ROLES)
  @ApiOperation({ summary: '我的未读回复数(右下角红点)' })
  unread(@Request() req: any) {
    return this.service.unreadCount(req.user.id);
  }

  @Patch(':id/read')
  @Roles(...INTERNAL_ROLES)
  @ApiOperation({ summary: '标记某条回复已读(消红点,仅本人)' })
  markRead(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.markRead(id, req.user.id);
  }

  @Get('export')
  @MenuAccess('feedbacks')   // 与列表同档：都是「查」
  @ApiOperation({ summary: '导出 HTML(仅未处理)' })
  async export(@Res() res: Response) {
    const html = await this.service.exportHtml();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="feedbacks-${Date.now()}.html"`);
    res.send(html);
  }

  // 回复 / 标记已处理是**写**操作，仍只给管理员与主管——开通查询权限不等于能替别人结案
  @Patch(':id/handled')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: '标记已处理/未处理(可附回复)' })
  markHandled(
    @Param('id', ParseIntPipe) id: number,
    @Body('handled') handled?: boolean,
    @Body('reply') reply?: string,
  ) {
    return this.service.markHandled(id, handled !== false, reply);
  }
}
