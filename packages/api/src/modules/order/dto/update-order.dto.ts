import { ValidPoPricing } from '../order-po-pricing';
import { PartialType } from '@nestjs/swagger';
import { ArrayUnique, IsBoolean, IsInt, IsOptional, IsArray, IsNotEmpty, IsObject, Validate, IsString, Length, MaxLength, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { CreateOrderDto, CreateOrderMaterialDto } from './create-order.dto';

// B006：PUT /orders/:id 原来用 `Partial<CreateOrderDto>` 接 body——TS 的 Partial<> 编译后 metatype 是 Object，
// 全局 ValidationPipe 对 Object 直接跳过，whitelist/forbidNonWhitelisted/类型校验整体失效（字符串金额、
// 非法枚举、超长文本直接落到 MySQL 变 500 或写脏数据）。PartialType 继承 CreateOrderDto 的全部校验/转换元数据，
// 并把每个字段置为可选（先例 contract/dto/update-contract.dto.ts）。前端 OrderEditView.buildDto 发的字段
// 全部在 CreateOrderDto 里（新建走同一份 buildDto），不存在「缺字段导致 400」。
export class UpdateOrderDto extends PartialType(CreateOrderDto) {
  // 打开时用料为空，保存前在订单锁内复核，防止覆盖他人刚补入的材料。
  @IsOptional() @IsBoolean() expect_empty_materials?: boolean;
}

// PATCH /orders/:id/matrix 原来是内联类型 `{ matrix_data: Record<string, unknown> }`，同样被管道跳过
export class UpdateMatrixDto {
  @ApiProperty({ description: '尺码数量搭配矩阵 JSON（{pos:[…], rows:[…]}）' })
  @IsObject()
  @Validate(ValidPoPricing)
  matrix_data: Record<string, unknown>;
}

// 非草稿（未结清）订单保存材料明细：支持修改未订行与已订行；改到已订行时先返回合同影响预览与确认 token，确认时可勾选同步未签合同
export class UpdateOrderMaterialsDto {
  @IsOptional() @IsBoolean() expect_empty_materials?: boolean;
  @IsOptional() @IsBoolean() preview?: boolean;
  @IsOptional() @IsString() @Length(64, 64) token?: string;
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) sync?: number[];

  @ApiProperty({ type: [CreateOrderMaterialDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateOrderMaterialDto)
  materials: CreateOrderMaterialDto[];
}

// 10-28 #176 Nina（老板拍板 A）：已生成合同/生产中的订单单独改客户 PO（其余抬头仍锁）。
// 列宽 255 与建单 DTO 同口径；去首尾空格后不能为空（编辑页这一栏本就必填）
export class UpdateCustomerPoDto {
  @ApiProperty({ description: '客户PO号（多个用逗号分隔）' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: '客户PO号不能为空' })
  @MaxLength(255)
  customer_po: string;
}
