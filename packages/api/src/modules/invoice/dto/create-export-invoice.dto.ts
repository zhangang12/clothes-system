import {
  ArrayNotEmpty, IsArray, IsNotEmpty, IsNumber, IsOptional, IsPositive, IsString,
  IsInt, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

/** 业务日期统一 YYYY-MM-DD（B127：只判非空不判格式，非法日期写 DATE 列直接 500） */
export const DATE_STR_RE = /^\d{4}-\d{2}-\d{2}$/;

// 出口发票款项行（一票多款）。字段对齐前端 ExportInvoiceView.form.items：
// order_id 由下拉选择，未选/清空时前端不发或发空串——空串归 undefined，别让 @IsNumber 把整单打成 400
export class ExportInvoiceItemDto {
  // 仅可引用正在修改的这张票中的原行，不能由客户端提供原始号码。
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER)
  source_item_id?: number;

  @Transform(({ value }) => (value === '' || value == null ? undefined : Number(value)))
  @IsOptional()
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER)
  order_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(60) // 对齐 export_invoice_item.style_no 列宽
  style_no?: string;

  @IsOptional() @IsString() @MaxLength(100)
  po_no?: string | null;

  @IsOptional() @IsString() @MaxLength(100)
  bds_order_no?: string | null;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2147483647)
  quantity?: number | null;

  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() @Max(99999999999.9999)
  unit_price?: number | null;

  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(99999999999.9999)
  freight?: number | null;

  @ValidateIf((line, value) => value != null || line.quantity == null || line.unit_price == null)
  @Type(() => Number)
  @IsNumber()
  @IsPositive({ message: '款项金额须大于 0' }) // B136 同类：金额无下限会把总额算成 0/负数，分摊时除出 Infinity
  amount: number;
}

// 登记出口发票（B047：此前是 interface，运行时零校验——漏填出口合同号 NOT NULL 500、超 50 字 Data too long 500）
export class OrderCompanyDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER)
  order_company_id?: number;
}

export class InvoiceOrderQueryDto extends OrderCompanyDto {
  @IsOptional() @IsString() @MaxLength(100) keyword?: string;
}

export class CreateExportInvoiceDto extends OrderCompanyDto {
  @IsOptional() @IsString() @MaxLength(512) source_url?: string;
  @IsString()
  @IsNotEmpty({ message: '请填写出口合同号' })
  @MaxLength(50, { message: '出口合同号不能超过 50 个字符' }) // 对齐 export_invoice.invoice_no VARCHAR(50)
  invoice_no: string;

  // 前端未填时发空串，跳过格式校验（service 里空串归 NULL）
  @IsOptional()
  @ValidateIf((o) => !!o.invoice_date)
  @Matches(DATE_STR_RE, { message: '发票日期格式须为 YYYY-MM-DD' })
  invoice_date?: string;

  @IsOptional()
  @ValidateIf((_dto, value) => value !== '')
  @Matches(DATE_STR_RE, { message: 'ETD 船期格式须为 YYYY-MM-DD' })
  etd?: string | null;

  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(99.99)
  deposit_rate?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(5)
  currency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100) // 对齐 customer_name 列宽
  customer_name?: string;

  // #76 E：可选客户；不选时按款项行订单的客户带出
  @Transform(({ value }) => (value === '' || value == null ? undefined : Number(value)))
  @IsOptional()
  @IsNumber()
  customer_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;

  @IsArray()
  @ArrayNotEmpty({ message: '请至少填写一行款项(款号+金额)' })
  @ValidateNested({ each: true })
  @Type(() => ExportInvoiceItemDto)
  items: ExportInvoiceItemDto[];
}

export class UpdateExportInvoiceDto extends CreateExportInvoiceDto {
  @Matches(/^[a-f0-9]{64}$/, { message: '请重新打开发票后修改' })
  edit_version: string;
}
