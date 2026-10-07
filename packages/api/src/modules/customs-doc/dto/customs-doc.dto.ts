import { ArrayMaxSize, IsArray, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Transform, Type } from 'class-transformer';

const idOrUndef = ({ value }: any) => (value === '' || value == null ? undefined : Number(value));

// #76 D 存档一版清关单据：三份文件至少一份（service 校验）
export class CreateCustomsDocDto {
  @IsString() @IsNotEmpty({ message: '请填写标题（一般是发票号）' }) @MaxLength(100) title: string;

  @IsOptional() @IsArray() @ArrayMaxSize(50)
  @Transform(({ value }) => (Array.isArray(value) ? value.map((v: any) => Number(v)) : value))
  @IsInt({ each: true }) @Min(1, { each: true })
  order_ids?: number[];

  @Transform(idOrUndef) @IsOptional() @IsInt() @Min(1) customer_id?: number;

  @IsOptional() @IsString() @MaxLength(500) packing_url?: string;
  @IsOptional() @IsString() @MaxLength(500) invoice_url?: string;
  @IsOptional() @IsString() @MaxLength(500) loading_url?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) total_qty?: number;
  @IsOptional() @IsString() @MaxLength(500) po_nos?: string;
  @IsOptional() @IsObject() snapshot?: Record<string, unknown>;
}

export class QueryCustomsDocDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) size?: number;
  @Transform(idOrUndef) @IsOptional() @IsInt() @Min(1) order_id?: number;
  @IsOptional() @IsString() @MaxLength(100) keyword?: string;
}
