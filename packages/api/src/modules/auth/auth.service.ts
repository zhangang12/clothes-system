import { Injectable, UnauthorizedException, BadRequestException, NotFoundException, ForbiddenException, Inject, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Like, Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import Redis from 'ioredis';
import { MENU_REGISTRY, isAdminRole, UserRole } from '@i9/types';
import { SysUser } from './sys-user.entity';
import { SupplierAccount } from './supplier-account.entity';
import { Factory } from '../factory/factory.entity';
import { REDIS_CLIENT } from '../../common/services/numbering.service';
import { maskIdCard } from '../../common/masking/field-mask';
import { ID_CARD_MSG, ID_CARD_PATTERN } from './dto/account.dto';

export interface JwtPayload {
  sub: number;
  username: string;
  role: string;
  type: 'admin' | 'supplier';
  factory_id?: number;
  iat?: number; // jsonwebtoken 自动写入的签发时间（秒）；JwtStrategy 用它判断 token 是否早于最近一次改密
}

/**
 * B031：改密/重置密码不吊销已签发的 JWT（门户令牌 30 天）。不加列，用 Redis 记「最近一次改密时间（秒）」，
 * JwtStrategy 每请求比对 token.iat < 该时间 → 401。key 按账号类型分开（sys_user 与 supplier_account 的 id 会撞）。
 * TTL 取 31 天 ≥ 最长的 JWT 有效期，过期后再没有比它更早签发的有效 token，记录自然可丢。
 */
export const pwdTsKey = (type: 'admin' | 'supplier', id: number | string) => `auth:pwdts:${type}:${id}`;
export const PWD_TS_TTL_SEC = 31 * 24 * 3600;

// B116：用户不存在/停用时也跑一次 bcrypt.compare，让响应耗时与「密码错误」同量级，不给枚举用户名留时序侧信道。
// 任意合法格式的 bcrypt 哈希即可，永远不会与用户输入匹配。
const DUMMY_HASH = '$2a$10$NVzPb4aLIvIVUxzyPXpYIuD8rRx1bxXKWz1sqGnR4rCMQNOgZGMu2';

// 账号管理端点 @Roles(ADMIN, SUPERVISOR)；SUPERVISOR 权限视同 ADMIN（2026-07-22 用户拍板），
// 早前「主管限指派 5 种角色/不能碰管理账号」的防线已随该决策移除。
const MENU_KEYS = MENU_REGISTRY.map((m) => m.key);
/** 非法 key 过滤 + 管理级角色强制 NULL（恒全量菜单，防误配把自己锁死） */
function normMenuKeys(role: string, menuKeys?: string[] | null): string[] | null {
  if (isAdminRole(role) || menuKeys == null) return null;
  return menuKeys.filter((k) => MENU_KEYS.includes(k));
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectRepository(SysUser) private readonly userRepo: Repository<SysUser>,
    @InjectRepository(SupplierAccount) private readonly supplierRepo: Repository<SupplierAccount>,
    private readonly jwt: JwtService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** 记录改密时间（B031）。Redis 写失败只记日志不阻断改密：退化为旧行为（旧 token 用到自然过期），不能让人改不了密码。 */
  private async markPasswordChanged(type: 'admin' | 'supplier', id: number | string): Promise<void> {
    try {
      await this.redis.set(pwdTsKey(type, id), String(Math.floor(Date.now() / 1000)), 'EX', PWD_TS_TTL_SEC);
    } catch (e) {
      this.logger.warn(`记录改密时间失败(${type}#${id})，旧 token 将用到自然过期: ${(e as Error)?.message}`);
    }
  }

  async loginAdmin(username: string, password: string) {
    const user = await this.userRepo.findOne({ where: { username } });
    // B116：查无此人/已停用也照样比对一次（对 DUMMY_HASH），耗时与密码错误一致
    const valid = await bcrypt.compare(password, user?.password ?? DUMMY_HASH);
    if (!user || user.status !== 1 || !valid) throw new UnauthorizedException('用户名或密码错误');

    const payload: JwtPayload = {
      sub: user.id,
      username: user.username,
      role: user.role,
      type: 'admin',
    };
    return {
      access_token: this.jwt.sign(payload),
      role: user.role,
      real_name: user.real_name,
      menu_keys: user.menu_keys ?? null, // web 侧栏/路由按此过滤；账号管理改菜单后下次登录生效
    };
  }

  async loginSupplier(account: string, password: string) {
    const supplier = await this.supplierRepo.findOne({ where: { account } });
    // B116：同 loginAdmin
    const valid = await bcrypt.compare(password, supplier?.password ?? DUMMY_HASH);
    if (!supplier || supplier.status !== 1 || !valid) throw new UnauthorizedException('账号或密码错误');

    // 更新最后登录时间
    await this.supplierRepo.update(supplier.id, { last_login_at: new Date() });

    const payload: JwtPayload = {
      sub: supplier.id,
      username: supplier.account,
      role: 'supplier',
      type: 'supplier',
      factory_id: supplier.factory_id,
    };
    return {
      access_token: this.jwt.sign(payload, { expiresIn: '30d' }),
      factory_id: supplier.factory_id,
    };
  }

  // 供管理端创建供应商账号使用
  async hashPassword(plain: string): Promise<string> {
    return bcrypt.hash(plain, 10);
  }

  // 内部用户清单（客户机密授权选人 / 制版师下拉；不含密码等敏感列；可按角色过滤）
  async listUsers(role?: string) {
    return this.userRepo.find({
      where: { status: 1, ...(role && { role: role as any }) },
      select: ['id', 'username', 'real_name', 'role'],
      order: { id: 'ASC' },
    });
  }

  // ── 本人改密：内部用户与供应商共用，按 token 里的 type 分流，须先验原密码 ──
  async changePassword(user: { id: number; type: 'admin' | 'supplier' }, oldPwd: string, newPwd: string) {
    if (user.type === 'supplier') {
      const acc = await this.supplierRepo.findOne({ where: { id: user.id } });
      if (!acc || !(await bcrypt.compare(oldPwd, acc.password))) throw new BadRequestException('原密码不正确');
      if (await bcrypt.compare(newPwd, acc.password)) throw new BadRequestException('新密码不能与原密码相同');
      await this.supplierRepo.update(acc.id, { password: await bcrypt.hash(newPwd, 10) });
      await this.markPasswordChanged('supplier', acc.id); // B031：旧 token 立即失效（本次请求的 token 也在内，前端会回登录页）
    } else {
      const u = await this.userRepo.findOne({ where: { id: user.id } });
      if (!u || !(await bcrypt.compare(oldPwd, u.password))) throw new BadRequestException('原密码不正确');
      if (await bcrypt.compare(newPwd, u.password)) throw new BadRequestException('新密码不能与原密码相同');
      await this.userRepo.update(u.id, { password: await bcrypt.hash(newPwd, 10) });
      await this.markPasswordChanged('admin', u.id);
    }
    return { ok: true };
  }

  // ── 账号管理：内部用户 ──
  /**
   * #213 账号列表。keyword 同时匹配用户名/姓名/工号（身份证号，明文输入）。
   * 列表一律只返回脱敏的 employee_id_card_masked：明文只允许从 ADMIN 的编辑响应里出去，
   * 非管理员（SUPERVISOR 同权管理账号、但看身份证号不在其职责内）的任何响应都不含明文。
   */
  async adminListUsers(acting?: { role?: string }, keyword?: string) {
    const kw = String(keyword ?? '').trim();
    // #213 隐私边界：SUPERVISOR 与 ADMIN 同权管账号，但身份证号只允许 ADMIN 可见/维护；
    // keyword 若对主管也匹配 employee_id_card，就能逐位试探出明文（Privacy Oracle），故按角色收窄搜索列。
    const canSearchIdCard = acting?.role === UserRole.ADMIN;
    const where = kw
      ? [
          { username: Like(`%${kw}%`) },
          { real_name: Like(`%${kw}%`) },
          ...(canSearchIdCard ? [{ employee_id_card: Like(`%${kw}%`) }] : []),
        ]
      : undefined;
    const users = await this.userRepo.find({
      where,
      select: ['id', 'username', 'real_name', 'role', 'status', 'menu_keys', 'created_at', 'employee_id_card'],
      order: { id: 'ASC' },
    });
    return users.map((u: any) => {
      const { employee_id_card, ...row } = u; // 明文不许出列表，连 ADMIN 也不例外
      return { ...row, employee_id_card_masked: maskIdCard(employee_id_card) };
    });
  }

  /** 服务层再兜一次格式与大小写（接口直调/脚本不经过 ValidationPipe 时也不会把脏数据写库） */
  private normalizeIdCard(value: string | null | undefined): string | null {
    if (value == null) return null;
    const s = String(value).trim().toUpperCase();
    if (!s) return null;
    if (!ID_CARD_PATTERN.test(s)) throw new BadRequestException(ID_CARD_MSG);
    return s;
  }

  /** 只有 ADMIN 能维护工号（身份证号）；SUPERVISOR 管理账号同权，但敏感身份字段不放开（#213 方案A：仅管理员可维护） */
  private assertCanMaintainIdCard(acting: { role?: string } | undefined, hasValue: boolean) {
    if (hasValue && acting?.role !== UserRole.ADMIN) {
      throw new ForbiddenException('工号（身份证号）仅管理员可维护');
    }
  }

  /** 同一身份证号只能挂一个账号（列上只有普通索引，唯一性在应用层判；格式已由 DTO 规范化）。 */
  private async assertEmployeeIdCardFree(card: string | null | undefined, excludeId?: number) {
    const value = String(card ?? '').trim();
    if (!value) return;
    const other = await this.userRepo.findOne({ where: { employee_id_card: value }, select: ['id', 'username'] as any });
    if (other && Number(other.id) !== Number(excludeId ?? 0)) {
      throw new BadRequestException(`工号（身份证号）${value} 已被账号「${other.username}」使用`);
    }
  }

  /** 编辑接口的返回体：ADMIN 给明文（表单回显/保存确认），其它角色只给脱敏串 */
  private idCardPayload(card: string | null | undefined, acting: { role?: string } | undefined) {
    const plain = (card ?? null) as string | null;
    const masked = maskIdCard(plain);
    return acting?.role === UserRole.ADMIN ? { employee_id_card: plain, employee_id_card_masked: masked } : { employee_id_card_masked: masked };
  }

  async createUser(
    dto: { username: string; real_name: string; role: string; password: string; menuKeys?: string[] | null; employee_id_card?: string | null },
    acting: { role?: string },
  ) {
    const exists = await this.userRepo.findOne({ where: { username: dto.username } });
    if (exists) throw new BadRequestException(`用户名「${dto.username}」已存在`);
    const idCard = this.normalizeIdCard(dto.employee_id_card);
    this.assertCanMaintainIdCard(acting, !!idCard);
    await this.assertEmployeeIdCardFree(idCard);
    const u = await this.userRepo.save(this.userRepo.create({
      username: dto.username, real_name: dto.real_name, role: dto.role as any,
      password: await bcrypt.hash(dto.password, 10), status: 1,
      employee_id_card: idCard,
      menu_keys: normMenuKeys(dto.role, dto.menuKeys),
    } as any));
    return { id: (u as any).id, username: dto.username, ...this.idCardPayload(idCard, acting) };
  }

  async updateUser(
    id: number,
    dto: { real_name?: string; role?: string; status?: number; menuKeys?: string[] | null; employee_id_card?: string | null },
    acting: { id: number; role?: string },
  ) {
    const u = await this.userRepo.findOne({ where: { id } });
    if (!u) throw new NotFoundException('用户不存在');
    // #213：字段出现即视为要改（含 null/空串=清除）；只有 ADMIN 能写，其余角色哪怕传空也拒，避免"看起来能改"
    let idCard: string | null | undefined;
    if (dto.employee_id_card !== undefined) {
      this.assertCanMaintainIdCard(acting, true);
      idCard = this.normalizeIdCard(dto.employee_id_card);
      await this.assertEmployeeIdCardFree(idCard, id);
    }
    // 兜底：不允许把最后一个启用的管理员降权/停用，避免自锁系统
    const demotingAdmin = u.role === 'ADMIN' && ((dto.role && dto.role !== 'ADMIN') || dto.status === 0);
    if (demotingAdmin) {
      const admins = await this.userRepo.count({ where: { role: 'ADMIN' as any, status: 1 } });
      if (admins <= 1) throw new BadRequestException('这是最后一个启用的管理员，不能降权或停用');
    }
    if (id === acting.id && dto.status === 0) throw new BadRequestException('不能停用当前登录的自己');
    const nextRole = dto.role ?? u.role;
    await this.userRepo.update(id, {
      ...(dto.real_name !== undefined && { real_name: dto.real_name }),
      ...(dto.role !== undefined && { role: dto.role as any }),
      ...(dto.status !== undefined && { status: dto.status }),
      ...(dto.employee_id_card !== undefined && { employee_id_card: idCard }),
      ...(dto.menuKeys !== undefined && { menu_keys: normMenuKeys(nextRole, dto.menuKeys) }),
    });
    const savedCard = dto.employee_id_card !== undefined ? idCard : (u as any).employee_id_card;
    return { ok: true, ...this.idCardPayload(savedCard, acting) };
  }

  async resetUserPassword(id: number, newPwd: string, acting: { role?: string }) {
    const u = await this.userRepo.findOne({ where: { id } });
    if (!u) throw new NotFoundException('用户不存在');
    await this.userRepo.update(id, { password: await bcrypt.hash(newPwd, 10) });
    await this.markPasswordChanged('admin', id); // B031
    return { ok: true };
  }

  // ── 管理员：供应商门户账号管理 ──
  async adminListSuppliers() {
    // 带出工厂名，免得只显示 factory_id
    return this.supplierRepo.createQueryBuilder('s')
      .leftJoin(Factory, 'f', 'f.id = s.factory_id')
      .select([
        's.id AS id', 's.account AS account', 's.factory_id AS factory_id',
        'f.name AS factory_name', 's.status AS status', 's.last_login_at AS last_login_at', 's.created_at AS created_at',
      ])
      .orderBy('s.id', 'ASC')
      .getRawMany();
  }

  async resetSupplierPassword(id: number, newPwd: string) {
    const acc = await this.supplierRepo.findOne({ where: { id } });
    if (!acc) throw new NotFoundException('供应商账号不存在');
    await this.supplierRepo.update(id, { password: await bcrypt.hash(newPwd, 10) });
    await this.markPasswordChanged('supplier', id); // B031：供应商密码泄露后重置，30 天的旧门户令牌当场作废
    return { ok: true };
  }

  async updateSupplier(id: number, status: number) {
    const acc = await this.supplierRepo.findOne({ where: { id } });
    if (!acc) throw new NotFoundException('供应商账号不存在');
    await this.supplierRepo.update(id, { status });
    return { ok: true };
  }
}
