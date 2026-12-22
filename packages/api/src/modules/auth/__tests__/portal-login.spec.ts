import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerGuard, ThrottlerStorageService } from '@nestjs/throttler';
import { AuthController } from '../auth.controller';
import type { AuthService } from '../auth.service';

describe('供应商门户登录', () => {
  it('保留密码原文，仅清理粘贴到账号两端的空白', () => {
    const loginSupplier = jest.fn();
    new AuthController({ loginSupplier } as unknown as AuthService)
      .portalLogin({ username: '　s001 ', password: ' Abc123 ' });
    expect(loginSupplier).toHaveBeenCalledWith('s001', ' Abc123 ');
  });

  const storage = new ThrottlerStorageService();
  const guard = new ThrottlerGuard([
    { name: 'login', ttl: 60000, limit: 10 },
    { name: 'global', ttl: 60000, limit: 300 },
  ], storage, new Reflector());
  beforeAll(() => guard.onModuleInit());
  afterAll(() => storage.onApplicationShutdown());

  function attempt(ip: string, handler: 'portalLogin' | 'login' = 'portalLogin') {
    const req = { ip };
    const context = {
      getClass: () => AuthController,
      getHandler: () => AuthController.prototype[handler],
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ header: jest.fn() }) }),
    } as unknown as ExecutionContext;
    return guard.canActivate(context);
  }

  it('同一网络连续登录门户超过 10 次仍可通过，管理端仍限制为每分钟 10 次', async () => {
    const ip = '192.0.2.1';
    for (let i = 0; i < 10; i++) {
      await expect(attempt(ip)).resolves.toBe(true);
      await expect(attempt(ip, 'login')).resolves.toBe(true);
    }
    await expect(attempt(ip, 'login')).rejects.toThrow(ThrottlerException);
    await expect(attempt(ip)).resolves.toBe(true);
  });

  it('门户保留每分钟 300 次的通用流量保护', async () => {
    for (let i = 1; i <= 300; i++) {
      await expect(attempt('127.0.0.1')).resolves.toBe(true);
    }
    await expect(attempt('127.0.0.1')).rejects.toThrow(ThrottlerException);
  });
});
