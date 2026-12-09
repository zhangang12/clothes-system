import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, ValidateNested } from 'class-validator';
import { SettlementAllocationItemDto } from './confirm-refund-match.dto';

/** 事后一键补回写结算单（§4.5(4) / §4.8）。 */
export class SyncMatchSettlementDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SettlementAllocationItemDto)
  settlementAllocations: SettlementAllocationItemDto[];
}
