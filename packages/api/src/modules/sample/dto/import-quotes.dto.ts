import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsInt, Min } from 'class-validator';

export class ImportQuotesDto {
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(100)
  @IsInt({ each: true }) @Min(1, { each: true })
  quoteIds: number[];
}
