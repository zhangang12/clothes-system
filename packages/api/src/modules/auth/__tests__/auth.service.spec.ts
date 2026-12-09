import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { UnauthorizedException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AuthService } from '../auth.service';
import { SysUser } from '../sys-user.entity';
import { SupplierAccount } from '../supplier-account.entity';
import { Factory } from '../../factory/factory.entity';
import { REDIS_CLIENT } from '../../../common/services/numbering.service';
import { CreateUserDto, UpdateUserDto } from '../dto/account.dto';
import { maskIdCard } from '../../../common/masking/field-mask';

// Mock bcryptjs to keep unit tests fast and deterministic
jest.mock('bcryptjs', () => ({
  hash: jest.fn().mockImplementation((plain) => Promise.resolve(`hashed:${plain}`)),
  compare: jest.fn().mockImplementation((plain, hash) => Promise.resolve(hash === `hashed:${plain}`)),
}));

const mockUserRepo = { findOne: jest.fn(), update: jest.fn(), count: jest.fn(), find: jest.fn(), save: jest.fn(), create: jest.fn((x) => x) };
const mockSupplierRepo = { findOne: jest.fn(), update: jest.fn(), createQueryBuilder: jest.fn() };
const mockJwt = { sign: jest.fn().mockReturnValue('mock-token') };
const mockRedis = { set: jest.fn().mockResolvedValue('OK') };

describe('AuthService', () => {
  let service: AuthService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: getRepositoryToken(SysUser), useValue: mockUserRepo },
        { provide: getRepositoryToken(SupplierAccount), useValue: mockSupplierRepo },
        { provide: getRepositoryToken(Factory), useValue: {} },
        { provide: JwtService, useValue: mockJwt },
        { provide: REDIS_CLIENT, useValue: mockRedis },
      ],
    }).compile();
    service = module.get(AuthService);
    mockRedis.set.mockResolvedValue('OK');
  });

  describe('loginAdmin()', () => {
    it('UT-AUTH-01: returns token and role on valid credentials', async () => {
      mockUserRepo.findOne.mockResolvedValue({
        id: 1, username: 'admin', password: 'hashed:password123', role: 'ADMIN', real_name: '管理员', status: 1,
      });
      const result = await service.loginAdmin('admin', 'password123');
      expect(result.access_token).toBe('mock-token');
      expect(result.role).toBe('ADMIN');
      expect(result.real_name).toBe('管理员');
    });

    it('UT-AUTH-02: throws UnauthorizedException if user not found', async () => {
      mockUserRepo.findOne.mockResolvedValue(null);
      await expect(service.loginAdmin('nobody', 'pass')).rejects.toThrow(UnauthorizedException);
    });

    it('UT-AUTH-03: throws UnauthorizedException if user status is 0 (disabled)', async () => {
      mockUserRepo.findOne.mockResolvedValue({
        id: 1, username: 'admin', password: 'hashed:pass', status: 0,
      });
      await expect(service.loginAdmin('admin', 'pass')).rejects.toThrow(UnauthorizedException);
    });

    it('UT-AUTH-04: throws UnauthorizedException on wrong password', async () => {
      mockUserRepo.findOne.mockResolvedValue({
        id: 1, username: 'admin', password: 'hashed:correct', status: 1,
      });
      await expect(service.loginAdmin('admin', 'wrong')).rejects.toThrow(UnauthorizedException);
    });

    it('UT-AUTH-05: JWT payload includes correct type=admin', async () => {
      mockUserRepo.findOne.mockResolvedValue({
        id: 2, username: 'user', password: 'hashed:pass', role: 'BUSINESS', real_name: '业务员', status: 1,
      });
      await service.loginAdmin('user', 'pass');
      expect(mockJwt.sign).toHaveBeenCalledWith(expect.objectContaining({ type: 'admin', sub: 2 }));
    });
  });

  describe('loginSupplier()', () => {
    it('UT-AUTH-06: returns token and factory_id on valid credentials', async () => {
      mockSupplierRepo.findOne.mockResolvedValue({
        id: 10, account: 'factory_a', password: 'hashed:sup123', status: 1, factory_id: 5,
      });
      mockSupplierRepo.update.mockResolvedValue({});
      const result = await service.loginSupplier('factory_a', 'sup123');
      expect(result.access_token).toBe('mock-token');
      expect(result.factory_id).toBe(5);
    });

    it('UT-AUTH-07: throws UnauthorizedException if supplier not found', async () => {
      mockSupplierRepo.findOne.mockResolvedValue(null);
      await expect(service.loginSupplier('nobody', 'pass')).rejects.toThrow(UnauthorizedException);
    });

    it('UT-AUTH-08: throws UnauthorizedException if supplier disabled', async () => {
      mockSupplierRepo.findOne.mockResolvedValue({
        id: 1, account: 'sup', password: 'hashed:pass', status: 0, factory_id: 1,
      });
      await expect(service.loginSupplier('sup', 'pass')).rejects.toThrow(UnauthorizedException);
    });

    it('UT-AUTH-09: updates last_login_at after successful login', async () => {
      mockSupplierRepo.findOne.mockResolvedValue({
        id: 3, account: 'sup', password: 'hashed:pass', status: 1, factory_id: 2,
      });
      mockSupplierRepo.update.mockResolvedValue({});
      await service.loginSupplier('sup', 'pass');
      expect(mockSupplierRepo.update).toHaveBeenCalledWith(3, expect.objectContaining({ last_login_at: expect.any(Date) }));
    });

    it('UT-AUTH-10: JWT payload includes type=supplier and factory_id', async () => {
      mockSupplierRepo.findOne.mockResolvedValue({
        id: 4, account: 'sup2', password: 'hashed:pass', status: 1, factory_id: 7,
      });
      mockSupplierRepo.update.mockResolvedValue({});
      await service.loginSupplier('sup2', 'pass');
      expect(mockJwt.sign).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'supplier', factory_id: 7 }),
        expect.objectContaining({ expiresIn: '30d' }),
      );
    });
  });

  describe('hashPassword()', () => {
    it('UT-AUTH-11: returns bcrypt hash verifiable by compare', async () => {
      const hash = await service.hashPassword('mySecret');
      const bcrypt = require('bcryptjs');
      const valid = await bcrypt.compare('mySecret', hash);
      expect(valid).toBe(true);
    });
  });

  describe('changePassword()', () => {
    it('UT-AUTH-12: 内部用户原密码正确则更新为新哈希', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, password: 'hashed:old12345' });
      await service.changePassword({ id: 1, type: 'admin' }, 'old12345', 'new12345');
      expect(mockUserRepo.update).toHaveBeenCalledWith(1, { password: 'hashed:new12345' });
    });

    it('UT-AUTH-13: 原密码错误抛 BadRequest，不更新', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, password: 'hashed:correct1' });
      await expect(service.changePassword({ id: 1, type: 'admin' }, 'wrong123', 'new12345'))
        .rejects.toThrow(BadRequestException);
      expect(mockUserRepo.update).not.toHaveBeenCalled();
    });

    it('UT-AUTH-14: 新密码与原密码相同则拒绝', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, password: 'hashed:same1234' });
      await expect(service.changePassword({ id: 1, type: 'admin' }, 'same1234', 'same1234'))
        .rejects.toThrow(BadRequestException);
    });

    it('UT-AUTH-15: 供应商按 type 分流到 supplierRepo', async () => {
      mockSupplierRepo.findOne.mockResolvedValue({ id: 9, password: 'hashed:old12345' });
      await service.changePassword({ id: 9, type: 'supplier' }, 'old12345', 'new12345');
      expect(mockSupplierRepo.update).toHaveBeenCalledWith(9, { password: 'hashed:new12345' });
      expect(mockUserRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('updateUser()（最后管理员保护）', () => {
    it('UT-AUTH-16: 停用最后一个启用管理员被拒', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, role: 'ADMIN', status: 1 });
      mockUserRepo.count.mockResolvedValue(1);
      await expect(service.updateUser(1, { status: 0 }, { id: 99, role: 'ADMIN' })).rejects.toThrow(BadRequestException);
      expect(mockUserRepo.update).not.toHaveBeenCalled();
    });

    it('UT-AUTH-17: 还有其它管理员时可降权', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 2, role: 'ADMIN', status: 1 });
      mockUserRepo.count.mockResolvedValue(2);
      await service.updateUser(2, { role: 'BUSINESS' as any }, { id: 99, role: 'ADMIN' });
      expect(mockUserRepo.update).toHaveBeenCalledWith(2, { role: 'BUSINESS' });
    });

    it('UT-AUTH-18: 不能停用当前登录的自己', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 5, role: 'BUSINESS', status: 1 });
      await expect(service.updateUser(5, { status: 0 }, { id: 5, role: 'BUSINESS' })).rejects.toThrow(BadRequestException);
    });
  });

  describe('createUser()', () => {
    it('UT-AUTH-19: 用户名重复被拒', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, username: 'dup' });
      await expect(service.createUser({ username: 'dup', real_name: 'x', role: 'BUSINESS', password: 'pass1234' }, { role: 'ADMIN' }))
        .rejects.toThrow(BadRequestException);
    });

    it('UT-AUTH-20: 新用户密码入库为哈希', async () => {
      mockUserRepo.findOne.mockResolvedValue(null);
      mockUserRepo.save.mockResolvedValue({ id: 7 });
      await service.createUser({ username: 'newu', real_name: '新', role: 'FINANCE', password: 'pass1234' }, { role: 'ADMIN' });
      expect(mockUserRepo.save).toHaveBeenCalledWith(expect.objectContaining({ password: 'hashed:pass1234' }));
    });
  });

  describe('账号管理·主管(SUPERVISOR)与 ADMIN 同权（2026-07-22 用户拍板）', () => {
    const SUP = { id: 50, role: 'SUPERVISOR' };

    it('UT-AUTH-21: 主管可建任意角色（含 SHIPPING/ADMIN/SUPERVISOR）', async () => {
      mockUserRepo.findOne.mockResolvedValue(null);
      mockUserRepo.save.mockResolvedValue({ id: 8 });
      await service.createUser({ username: 'ship1', real_name: '船务', role: 'SHIPPING', password: 'pass1234' }, SUP);
      expect(mockUserRepo.save).toHaveBeenCalledWith(expect.objectContaining({ role: 'SHIPPING' }));
      await service.createUser({ username: 'adm1', real_name: '管', role: 'ADMIN', password: 'pass1234' }, SUP);
      expect(mockUserRepo.save).toHaveBeenCalledWith(expect.objectContaining({ role: 'ADMIN' }));
    });

    it('UT-AUTH-22: 主管可编辑/重置 ADMIN、SUPERVISOR 账号', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, role: 'ADMIN', status: 1 });
      await service.updateUser(1, { real_name: '改名' }, SUP);
      expect(mockUserRepo.update).toHaveBeenCalledWith(1, { real_name: '改名' });
      await service.resetUserPassword(1, 'new12345', SUP);
      expect(mockUserRepo.update).toHaveBeenCalledWith(1, { password: 'hashed:new12345' });
    });

    it('UT-AUTH-23: 主管可把他人提成管理角色', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 3, role: 'BUSINESS', status: 1 });
      await service.updateUser(3, { role: 'ADMIN' as any }, SUP);
      expect(mockUserRepo.update).toHaveBeenCalledWith(3, { role: 'ADMIN' });
    });

    it('UT-AUTH-24: 最后管理员保护对主管同样生效', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, role: 'ADMIN', status: 1 });
      mockUserRepo.count.mockResolvedValue(1);
      await expect(service.updateUser(1, { status: 0 }, SUP)).rejects.toThrow(BadRequestException);
      expect(mockUserRepo.update).not.toHaveBeenCalled();
    });

    it('UT-AUTH-25: 主管可正常管理非管理角色账号', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 4, role: 'BUSINESS', status: 1 });
      await service.updateUser(4, { role: 'SHIPPING' as any, status: 0 }, SUP);
      expect(mockUserRepo.update).toHaveBeenCalledWith(4, { role: 'SHIPPING', status: 0 });
      await service.resetUserPassword(4, 'new12345', SUP);
      expect(mockUserRepo.update).toHaveBeenCalledWith(4, { password: 'hashed:new12345' });
    });
  });

  describe('账号级菜单权限 menu_keys', () => {
    it('UT-AUTH-26: 管理级角色（ADMIN/SUPERVISOR）强制存 NULL（恒全菜单，防锁死）', async () => {
      mockUserRepo.findOne.mockResolvedValue(null);
      mockUserRepo.save.mockResolvedValue({ id: 9 });
      await service.createUser({ username: 'a1', real_name: 'x', role: 'ADMIN', password: 'pass1234', menuKeys: ['orders'] }, { role: 'ADMIN' });
      expect(mockUserRepo.save).toHaveBeenCalledWith(expect.objectContaining({ menu_keys: null }));
      await service.createUser({ username: 's1', real_name: 'x', role: 'SUPERVISOR', password: 'pass1234', menuKeys: ['orders'] }, { role: 'ADMIN' });
      expect(mockUserRepo.save).toHaveBeenCalledWith(expect.objectContaining({ menu_keys: null }));
    });

    it('UT-AUTH-27: 非法 key 被过滤，合法配置入库', async () => {
      mockUserRepo.findOne.mockResolvedValue(null);
      mockUserRepo.save.mockResolvedValue({ id: 10 });
      await service.createUser(
        { username: 'b1', real_name: 'x', role: 'SHIPPING', password: 'pass1234', menuKeys: ['orders', 'bogus-key', 'contracts'] },
        { role: 'SUPERVISOR' },
      );
      expect(mockUserRepo.save).toHaveBeenCalledWith(expect.objectContaining({ menu_keys: ['orders', 'contracts'] }));
    });

    it('UT-AUTH-28: updateUser 传 null 恢复角色默认；目标为 ADMIN 时强制 NULL', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 5, role: 'BUSINESS', status: 1 });
      await service.updateUser(5, { menuKeys: null }, { id: 99, role: 'ADMIN' });
      expect(mockUserRepo.update).toHaveBeenCalledWith(5, { menu_keys: null });
      mockUserRepo.findOne.mockResolvedValue({ id: 1, role: 'ADMIN', status: 1 });
      await service.updateUser(1, { menuKeys: ['orders'] }, { id: 99, role: 'ADMIN' });
      expect(mockUserRepo.update).toHaveBeenCalledWith(1, { menu_keys: null });
    });

    it('UT-AUTH-29: loginAdmin 响应带 menu_keys（无配置为 null）', async () => {
      mockUserRepo.findOne.mockResolvedValue({
        id: 6, username: 'u6', password: 'hashed:pass', role: 'SHIPPING', real_name: '船务', status: 1, menu_keys: ['orders'],
      });
      const r1 = await service.loginAdmin('u6', 'pass');
      expect(r1.menu_keys).toEqual(['orders']);
      mockUserRepo.findOne.mockResolvedValue({
        id: 7, username: 'u7', password: 'hashed:pass', role: 'BUSINESS', real_name: '业务', status: 1, menu_keys: null,
      });
      const r2 = await service.loginAdmin('u7', 'pass');
      expect(r2.menu_keys).toBeNull();
    });
  });

  // ── B116：登录接口用户名枚举（用户不存在/停用时也要跑一次 bcrypt.compare，耗时与密码错误一致）──
  describe('B116 登录耗时不暴露用户名是否存在', () => {
    const bcrypt = require('bcryptjs');

    it('B116 内部用户不存在：仍调用一次 bcrypt.compare，且拒绝', async () => {
      mockUserRepo.findOne.mockResolvedValue(null);
      await expect(service.loginAdmin('nobody', 'pass1234')).rejects.toThrow(UnauthorizedException);
      expect(bcrypt.compare).toHaveBeenCalledTimes(1);
    });

    it('B116 内部用户已停用：同样比对一次后拒绝（密码对也不放行）', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, username: 'x', password: 'hashed:pass1234', status: 0 });
      await expect(service.loginAdmin('x', 'pass1234')).rejects.toThrow(UnauthorizedException);
      expect(bcrypt.compare).toHaveBeenCalledTimes(1);
    });

    it('B116 供应商不存在：同样比对一次', async () => {
      mockSupplierRepo.findOne.mockResolvedValue(null);
      await expect(service.loginSupplier('nobody', 'pass1234')).rejects.toThrow(UnauthorizedException);
      expect(bcrypt.compare).toHaveBeenCalledTimes(1);
    });
  });

  // ── B031：改密/重置密码写入 Redis 改密时间戳（秒），TTL ≥ 最长 JWT 有效期（门户 30 天）──
  describe('B031 改密/重置写改密时间戳', () => {
    const TTL_31D = 31 * 24 * 3600;
    const nowSec = () => Math.floor(Date.now() / 1000);

    it('B031 本人改密（内部用户）→ auth:pwdts:admin:<id>', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, password: 'hashed:old12345' });
      await service.changePassword({ id: 1, type: 'admin' }, 'old12345', 'new12345');
      expect(mockRedis.set).toHaveBeenCalledTimes(1);
      const [key, ts, ex, ttl] = mockRedis.set.mock.calls[0];
      expect(key).toBe('auth:pwdts:admin:1');
      expect(Math.abs(Number(ts) - nowSec())).toBeLessThanOrEqual(2);
      expect(ex).toBe('EX');
      expect(ttl).toBeGreaterThanOrEqual(TTL_31D);
    });

    it('B031 本人改密（供应商）→ auth:pwdts:supplier:<id>', async () => {
      mockSupplierRepo.findOne.mockResolvedValue({ id: 9, password: 'hashed:old12345' });
      await service.changePassword({ id: 9, type: 'supplier' }, 'old12345', 'new12345');
      expect(mockRedis.set).toHaveBeenCalledWith('auth:pwdts:supplier:9', expect.any(String), 'EX', expect.any(Number));
    });

    it('B031 管理员重置内部用户 / 供应商密码同样写入', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 4, role: 'BUSINESS', status: 1 });
      await service.resetUserPassword(4, 'new12345', { role: 'ADMIN' });
      expect(mockRedis.set).toHaveBeenCalledWith('auth:pwdts:admin:4', expect.any(String), 'EX', expect.any(Number));
      mockSupplierRepo.findOne.mockResolvedValue({ id: 7 });
      await service.resetSupplierPassword(7, 'new12345');
      expect(mockRedis.set).toHaveBeenCalledWith('auth:pwdts:supplier:7', expect.any(String), 'EX', expect.any(Number));
    });

    it('B031 原密码错误不写时间戳；Redis 写失败不影响改密结果', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 1, password: 'hashed:correct1' });
      await expect(service.changePassword({ id: 1, type: 'admin' }, 'wrong123', 'new12345')).rejects.toThrow(BadRequestException);
      expect(mockRedis.set).not.toHaveBeenCalled();
      mockUserRepo.findOne.mockResolvedValue({ id: 1, password: 'hashed:old12345' });
      mockRedis.set.mockRejectedValue(new Error('ECONNREFUSED'));
      await expect(service.changePassword({ id: 1, type: 'admin' }, 'old12345', 'new12345')).resolves.toEqual({ ok: true });
      expect(mockUserRepo.update).toHaveBeenCalledWith(1, { password: 'hashed:new12345' });
    });
  });
});

// ── #213 工号（身份证号）：保存 / 脱敏 / 唯一性 / ADMIN 明文边界 ──
describe('AuthService #213 工号（身份证号）', () => {
  const ADMIN = { id: 1, role: 'ADMIN' };
  const SUP = { id: 50, role: 'SUPERVISOR' };
  const ID = '320115199001011234';
  const MASKED = '3201**********1234';

  let service: AuthService;
  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: getRepositoryToken(SysUser), useValue: mockUserRepo },
        { provide: getRepositoryToken(SupplierAccount), useValue: mockSupplierRepo },
        { provide: getRepositoryToken(Factory), useValue: {} },
        { provide: JwtService, useValue: mockJwt },
        { provide: REDIS_CLIENT, useValue: mockRedis },
      ],
    }).compile();
    service = module.get(AuthService);
  });

  describe('DTO 校验', () => {
    const check = (cls: any, body: any) =>
      validate(plainToInstance(cls, body), { whitelist: true, forbidNonWhitelisted: true });
    const base = { username: 'user1', real_name: '张三', role: 'BUSINESS', password: 'pass1234' };

    it('18 位数字/末位 X 通过；x 自动转大写；空串视为清空(null)', async () => {
      expect(await check(CreateUserDto, { ...base, employee_id_card: ID })).toHaveLength(0);
      expect(await check(CreateUserDto, { ...base, employee_id_card: '32011519900101123x' })).toHaveLength(0);
      const inst: any = plainToInstance(CreateUserDto, { ...base, employee_id_card: ' 32011519900101123x ' });
      expect(inst.employee_id_card).toBe('32011519900101123X');
      const cleared: any = plainToInstance(UpdateUserDto, { employee_id_card: '' });
      expect(cleared.employee_id_card).toBeNull();
    });

    it('位数/字符不对 → 400 校验失败', async () => {
      for (const bad of ['32011519900101123', '3201151990010112345', '32011519900101123A', '3201151990010112X4', 'abc']) {
        expect(await check(CreateUserDto, { ...base, employee_id_card: bad })).not.toHaveLength(0);
      }
      for (const bad of ['123', '32011519900101123Y']) {
        expect(await check(UpdateUserDto, { employee_id_card: bad })).not.toHaveLength(0);
      }
      expect(await check(UpdateUserDto, { employee_id_card: null })).toHaveLength(0);
    });

    it('maskIdCard 保留前 4 后 4，中间按原长度打码', () => {
      expect(maskIdCard(ID)).toBe(MASKED);
      expect(maskIdCard('32011519900101123X')).toBe('3201**********123X');
      expect(maskIdCard('')).toBeNull();
      expect(maskIdCard(null)).toBeNull();
    });
  });

  describe('adminListUsers 列表脱敏与搜索', () => {
    const rows = [
      { id: 1, username: 'qiao', real_name: '乔', role: 'FINANCE', status: 1, menu_keys: null, employee_id_card: ID },
      { id: 2, username: 'nina', real_name: '妮', role: 'BUSINESS', status: 1, menu_keys: null, employee_id_card: null },
    ];

    it('列表项只有 employee_id_card_masked，任何角色都没有明文', async () => {
      mockUserRepo.find.mockResolvedValue(rows);
      for (const acting of [ADMIN, SUP, undefined]) {
        const out: any[] = await service.adminListUsers(acting as any);
        expect(out[0]).toMatchObject({ id: 1, username: 'qiao', employee_id_card_masked: MASKED });
        expect(out[0]).not.toHaveProperty('employee_id_card');
        expect(out[1]).toMatchObject({ employee_id_card_masked: null });
      }
    });

    it('SUPERVISOR 不能按工号搜索：where 不含 employee_id_card，防逐位试探明文', async () => {
      mockUserRepo.find.mockResolvedValue(rows);
      await service.adminListUsers(SUP, '320115');
      const arg = mockUserRepo.find.mock.calls[0][0];
      expect(arg.where.map((w: any) => Object.keys(w)[0])).toEqual(['username', 'real_name']);
      expect(arg.where.some((w: any) => 'employee_id_card' in w)).toBe(false);
    });

    it('keyword 同时匹配用户名/姓名/工号三列（仅 ADMIN）', async () => {
      mockUserRepo.find.mockResolvedValue(rows);
      await service.adminListUsers(ADMIN, '320115');
      const arg = mockUserRepo.find.mock.calls.at(-1)![0];
      expect(arg.select).toEqual(expect.arrayContaining(['employee_id_card']));
      expect(arg.where).toHaveLength(3);
      expect(arg.where.map((w: any) => Object.keys(w)[0])).toEqual(['username', 'real_name', 'employee_id_card']);
      expect(arg.where[2].employee_id_card.value).toBe('%320115%');
      // 无 keyword → 不拼 where（保持原列表行为）
      await service.adminListUsers(ADMIN);
      expect(mockUserRepo.find.mock.calls.at(-1)![0].where).toBeUndefined();
    });
  });

  describe('createUser / updateUser 保存与权限', () => {
    it('ADMIN 新建可带工号：入库、响应含明文+脱敏', async () => {
      mockUserRepo.findOne.mockResolvedValue(null);
      mockUserRepo.save.mockResolvedValue({ id: 7 });
      const res: any = await service.createUser(
        { username: 'newu', real_name: '新', role: 'FINANCE', password: 'pass1234', employee_id_card: ID }, ADMIN);
      expect(mockUserRepo.save).toHaveBeenCalledWith(expect.objectContaining({ employee_id_card: ID }));
      expect(res).toMatchObject({ id: 7, employee_id_card: ID, employee_id_card_masked: MASKED });
      // 非 ADMIN 响应只能拿到脱敏（超管建号不带工号）
      mockUserRepo.save.mockResolvedValue({ id: 8 });
      const res2: any = await service.createUser(
        { username: 'newu2', real_name: '新2', role: 'BUSINESS', password: 'pass1234' }, SUP);
      expect(res2.employee_id_card).toBeUndefined();
      expect(res2.employee_id_card_masked).toBeNull();
    });

    it('SUPERVISOR 不能维护工号（新建/编辑都 403）', async () => {
      await expect(service.createUser(
        { username: 'x', real_name: 'x', role: 'BUSINESS', password: 'pass1234', employee_id_card: ID }, SUP))
        .rejects.toThrow(ForbiddenException);
      mockUserRepo.findOne.mockResolvedValue({ id: 3, role: 'BUSINESS', status: 1, employee_id_card: null });
      await expect(service.updateUser(3, { employee_id_card: ID }, SUP)).rejects.toThrow(ForbiddenException);
      expect(mockUserRepo.update).not.toHaveBeenCalled();
    });

    it('唯一性：同一身份证号被别的账号占用 → 400 明确提示；本人改自己的不报冲突', async () => {
      mockUserRepo.findOne
        .mockResolvedValueOnce({ id: 3, role: 'BUSINESS', status: 1 })               // updateUser 目标用户
        .mockResolvedValueOnce({ id: 9, username: 'existing', employee_id_card: ID }); // 唯一性查询
      await expect(service.updateUser(3, { employee_id_card: ID }, ADMIN))
        .rejects.toThrow('已被账号「existing」使用');
      expect(mockUserRepo.update).not.toHaveBeenCalled();
      // 唯一性查询返回的是自己 → 放行
      mockUserRepo.findOne
        .mockResolvedValueOnce({ id: 3, role: 'BUSINESS', status: 1 })
        .mockResolvedValueOnce({ id: 3, username: 'self', employee_id_card: ID });
      await service.updateUser(3, { employee_id_card: ID }, ADMIN);
      expect(mockUserRepo.update).toHaveBeenCalledWith(3, { employee_id_card: ID });
    });

    it('ADMIN 编辑返回明文（表单回显）；清空（null）落库为 NULL', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 3, role: 'BUSINESS', status: 1, employee_id_card: ID });
      const res: any = await service.updateUser(3, { employee_id_card: '32011519900101123x' }, ADMIN);
      expect(mockUserRepo.update).toHaveBeenCalledWith(3, { employee_id_card: '32011519900101123X' });
      expect(res).toMatchObject({ ok: true, employee_id_card: '32011519900101123X', employee_id_card_masked: '3201**********123X' });
      mockUserRepo.findOne.mockResolvedValue({ id: 3, role: 'BUSINESS', status: 1, employee_id_card: ID });
      const res2: any = await service.updateUser(3, { employee_id_card: null }, ADMIN);
      expect(mockUserRepo.update).toHaveBeenCalledWith(3, { employee_id_card: null });
      expect(res2).toMatchObject({ employee_id_card: null, employee_id_card_masked: null });
    });

    it('非 ADMIN 的编辑响应也绝不含明文（只回显脱敏）', async () => {
      mockUserRepo.findOne.mockResolvedValue({ id: 4, role: 'BUSINESS', status: 1, employee_id_card: ID });
      const res: any = await service.updateUser(4, { real_name: '改名' }, SUP);
      expect(res).toMatchObject({ ok: true, employee_id_card_masked: MASKED });
      expect(res).not.toHaveProperty('employee_id_card');
    });
  });
});

