import { IsNumber, IsOptional, IsString, IsDateString, Min, Max, MaxLength, Matches, IsInt, IsArray, ArrayMaxSize, ArrayMinSize, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class ContractAllocationDto {
  @IsInt() @Min(1)
  contract_id: number;

  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(99999999999.9999)
  amount: number;
}

export class ConfirmContractAllocationsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200)
  @ValidateNested({ each: true }) @Type(() => ContractAllocationDto)
  contract_allocations: ContractAllocationDto[];

  @IsString() @MaxLength(255) @Matches(/\S/, { message: '请填写历史合同分摊的核实依据' })
  note: string;
}

export class CreatePrepaymentDto {
  @IsNumber()
  factory_id: number;

  @IsOptional()
  @IsNumber()
  contract_id?: number;

  // #135 一笔预付挂多张合同（daisy：主标几十款一起付）。传了就以它为准，contract_id 取第一张
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @Type(() => Number)
  @IsNumber({}, { each: true })
  contract_ids?: number[];

  @IsOptional() @IsArray() @ArrayMaxSize(200)
  @ValidateNested({ each: true }) @Type(() => ContractAllocationDto)
  contract_allocations?: ContractAllocationDto[];

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001) @Max(99999999999.9999)
  amount: number;

  @IsDateString()
  pay_date: string;

  @IsOptional()
  @IsString()
  remark?: string;

  // 相关款号(预付登记归集,P3#40/补充C2)
  @IsOptional() @IsString() @MaxLength(60) style_no?: string;

  // 银行水单（#134）：建档时可带，也可事后挂
  @IsOptional() @IsString() @MaxLength(500) slip_url?: string;

  // #214 水单 OCR 预填的银行流水号（人工可改）
  @IsOptional() @IsString() @MaxLength(100) bank_serial_no?: string;

  // 对账单附件（#145）：图片/PDF/Excel，多份逗号分隔
  @IsOptional() @IsString() @MaxLength(1000) statement_url?: string;

  // 发票（#170）：发票号 + 附件（图片/PDF，多份逗号分隔），也可登记后补传
  @IsOptional() @IsString() @MaxLength(100) invoice_no?: string;
  @IsOptional() @IsString() @MaxLength(1000) invoice_url?: string;
}
