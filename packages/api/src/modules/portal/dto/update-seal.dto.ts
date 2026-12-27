import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

/** #236 供应商门户自助上传/更新本厂电子章（存 factory.seal_url，合同电子盖章后 PDF 落款自动贴章） */
export class UpdateSealDto {
  @ApiPropertyOptional({ description: '本厂电子章图片 URL（传空串或 null 表示清除）' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  seal_url?: string | null;
}
