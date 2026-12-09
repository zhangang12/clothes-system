import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsInt, IsOptional, IsString, MaxLength } from 'class-validator';

/** 批量手工挂接/解除进项发票行的出口合同号（§4.8）。 */
export class BindInvoiceContractDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsInt({ each: true })
  ids: number[];

  /** null / 不传 = 解除挂接（回到 UNMATCHED） */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  contractNo?: string | null;
}
