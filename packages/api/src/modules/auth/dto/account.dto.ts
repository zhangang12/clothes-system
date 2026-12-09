import { IsString, MinLength, MaxLength, Matches, IsOptional, IsIn, IsInt, IsArray } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRole, MENU_REGISTRY } from '@i9/types';

// 口令强度：≥8 位且同时含字母与数字。挡住 123456 / Admin@123 这类弱默认密码延续到用户自设。
// 导出给工厂建档的门户初始密码复用（B045）：全系统只此一份口令策略。
export const STRONG_PASSWORD = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;
export const STRONG_PASSWORD_MSG = '密码至少 8 位，且须同时包含字母和数字';
const STRONG = STRONG_PASSWORD;
const STRONG_MSG = STRONG_PASSWORD_MSG;

const MENU_KEYS = MENU_REGISTRY.map((m) => m.key);

// #213 工号（身份证号）：18 位，前 17 位数字、末位数字或 X（x 自动转大写）。
// 只做格式校验，不做校验码推算——历史/外籍工号未必满足 GB 11643 校验位，卡校验码会把真人挡在门外。
export const ID_CARD_PATTERN = /^\d{17}[\dX]$/;
export const ID_CARD_MSG = '工号（身份证号）须为 18 位：前 17 位数字，最后一位为数字或 X';
// 空串/空白视为「清空」→ null；末位 x 自动大写（响应里也只给大写，避免同号两种写法绕过唯一性判断）
export const normalizeIdCard = ({ value }: { value: unknown }) => {
  if (value == null) return value;
  const s = String(value).trim().toUpperCase();
  return s || null;
};

export class ChangePasswordDto {
  @ApiProperty({ description: '原密码' })
  @IsString()
  @MaxLength(100)
  old_password: string;

  @ApiProperty({ description: '新密码（≥8 位，含字母和数字）' })
  @IsString()
  @Matches(STRONG, { message: STRONG_MSG })
  new_password: string;
}

const INTERNAL_ROLES = [
  UserRole.ADMIN, UserRole.BUSINESS, UserRole.FINANCE,
  UserRole.PATTERNMAKER, UserRole.SUPERVISOR, UserRole.SAMPLE_MAKER, UserRole.SHIPPING,
];

export class CreateUserDto {
  @ApiProperty({ example: 'zhang_san' })
  @IsString()
  @Matches(/^[A-Za-z0-9_]{3,50}$/, { message: '用户名 3-50 位，仅限字母/数字/下划线' })
  username: string;

  @ApiProperty({ description: '真实姓名' })
  @IsString()
  @MaxLength(50)
  real_name: string;

  @ApiProperty({ enum: INTERNAL_ROLES })
  @IsIn(INTERNAL_ROLES, { message: '角色不合法' })
  role: UserRole;

  @ApiPropertyOptional({ description: '工号（身份证号，18 位；仅 ADMIN 可维护）' })
  @IsOptional()
  @Transform(normalizeIdCard)
  @IsString()
  @Matches(ID_CARD_PATTERN, { message: ID_CARD_MSG })
  employee_id_card?: string | null;

  @ApiProperty({ description: '初始密码（≥8 位，含字母和数字）' })
  @IsString()
  @Matches(STRONG, { message: STRONG_MSG })
  password: string;

  @ApiPropertyOptional({ description: '账号级菜单权限（key 数组）；不传/null=按角色默认', enum: MENU_KEYS, isArray: true })
  @IsOptional()
  @IsArray()
  @IsIn(MENU_KEYS, { each: true, message: '菜单 key 不合法' })
  menuKeys?: string[] | null;
}

export class UpdateUserDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(50)
  real_name?: string;

  @ApiPropertyOptional({ enum: INTERNAL_ROLES })
  @IsOptional() @IsIn(INTERNAL_ROLES, { message: '角色不合法' })
  role?: UserRole;

  @ApiPropertyOptional({ description: '1=启用 0=停用' })
  @IsOptional() @IsInt() @IsIn([0, 1])
  status?: number;

  @ApiPropertyOptional({ description: '工号（身份证号，18 位；仅 ADMIN 可传，传 null/空串清除）' })
  @IsOptional()
  @Transform(normalizeIdCard)
  @IsString()
  @Matches(ID_CARD_PATTERN, { message: ID_CARD_MSG })
  employee_id_card?: string | null;

  @ApiPropertyOptional({ description: '账号级菜单权限（key 数组）；null=恢复角色默认', enum: MENU_KEYS, isArray: true })
  @IsOptional()
  @IsArray()
  @IsIn(MENU_KEYS, { each: true, message: '菜单 key 不合法' })
  menuKeys?: string[] | null;
}

export class ResetPasswordDto {
  @ApiProperty({ description: '新密码（≥8 位，含字母和数字）' })
  @IsString()
  @Matches(STRONG, { message: STRONG_MSG })
  new_password: string;
}

export class UpdateSupplierDto {
  @ApiPropertyOptional({ description: '1=启用 0=停用' })
  @IsOptional() @IsInt() @IsIn([0, 1])
  status?: number;
}
