import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { FinPayrollDeductKind } from '@i9/types';

export class PayrollFixedRowDto {
  @IsString()
  @MaxLength(30)
  empNo: string;

  @IsString()
  @MaxLength(60)
  empName: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  idCard?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  department?: string;

  @IsNumber()
  @Min(0)
  baseSalary: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  fixedAllowance?: number;

  @IsNumber()
  @Min(0)
  estNetSalary: number;

  @IsOptional()
  @IsIn([0, 1])
  enabled?: number;
}

export class SavePayrollFixedRosterDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PayrollFixedRowDto)
  items: PayrollFixedRowDto[];
}

export class CashierConfirmRowDto {
  @IsString()
  @MaxLength(30)
  empNo: string;

  @IsString()
  @MaxLength(60)
  empName: string;

  @IsNumber()
  @Min(0)
  netPaidAmount: number;
}

export class CashierConfirmPayrollDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CashierConfirmRowDto)
  items: CashierConfirmRowDto[];
}

export class VerifyPayrollPaidDto {
  @IsInt()
  bankStatementId: number;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  summary?: string;
}

export class SocialFundIitRowDto {
  @IsString()
  @MaxLength(30)
  empNo: string;

  @IsNumber()
  @Min(0)
  pensionPersonal: number;

  @IsNumber()
  @Min(0)
  medicalPersonal: number;

  @IsNumber()
  @Min(0)
  unemployPersonal: number;

  @IsNumber()
  @Min(0)
  fundPersonal: number;

  @IsNumber()
  @Min(0)
  iitAmount: number;

  @IsNumber()
  @Min(0)
  socialUnitAmount: number;

  @IsNumber()
  @Min(0)
  fundUnitAmount: number;
}

export class SaveSocialFundIitDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: '税款所属期格式应为 YYYY-MM' })
  taxPeriod: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SocialFundIitRowDto)
  items: SocialFundIitRowDto[];
}

export class VerifyBankDeductItemDto {
  @IsIn(['SOCIAL_MEDICAL', 'HOUSING_FUND', 'IIT'])
  deductKind: FinPayrollDeductKind;

  @IsInt()
  bankStatementId: number;
}

export class VerifyPayrollBankDeductDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => VerifyBankDeductItemDto)
  items: VerifyBankDeductItemDto[];
}
