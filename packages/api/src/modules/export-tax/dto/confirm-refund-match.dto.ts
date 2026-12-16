import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsPositive, IsString,
  Matches, MaxLength, ValidateNested,
} from 'class-validator';

export class SettlementAllocationItemDto {
  @IsInt()
  @IsPositive()
  settlementId: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount: number;

  /** 是否标记本单退税办结，默认 true */
  @IsOptional()
  @IsBoolean()
  complete?: boolean;
}

export class ContractMatchItemDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  contractNo: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  matchedAmount: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  declaredAmount?: number;

  /** 空或不传 = 仅核销、标记「待回写」结算单 */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SettlementAllocationItemDto)
  settlementAllocations?: SettlementAllocationItemDto[];
}

/** 确认单票或 1 对多合并核销（§4.5(3) / §4.8）；支持多笔银行退库水单合并核销。 */
export class ConfirmRefundMatchDto {
  /** 旧字段：单笔银行退库流水ID（向后兼容，与 bankStatementIds 统一归一化去重） */
  @IsOptional()
  @IsInt()
  @IsPositive()
  bankStatementId?: number;

  /** 多笔银行退库水单合并核销（1~10 笔整数ID） */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsInt({ each: true })
  @IsPositive({ each: true })
  bankStatementIds?: number[];

  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  filingSignature?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ContractMatchItemDto)
  items: ContractMatchItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}
