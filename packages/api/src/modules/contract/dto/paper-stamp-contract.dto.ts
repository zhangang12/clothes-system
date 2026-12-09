import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * PC 端补传纸质盖章件（2026-12-09 单票核对业务闭环 §2.1）。
 * 字段沿用合同表既有列名口径（contract.stamp_paper_url VARCHAR(500)），
 * 与合同编辑 DTO 的 snake_case 一致；字段在此显式声明，全局 whitelist 不会剔除。
 * 只接受本站上传路径（service 层再校验 /uploads/ 或 /api/v1/uploads/ 前缀，拒绝外部链接）。
 */
export class PaperStampContractDto {
  @ApiProperty({ description: '纸质盖章件上传地址（本站上传，≤500 字符）', maxLength: 500 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  stamp_paper_url: string;

  @ApiPropertyOptional({ description: '补录说明（线下签约情况等，选填）', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;
}
