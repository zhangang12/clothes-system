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

  function attempt(peer: string, client: string) {
    const req = { ip: peer, socket: { remoteAddress: peer }, headers: { 'x-real-ip': client } };
    const context = {
      getClass: () => AuthController,
      getHandler: () => AuthController.prototype.portalLogin,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ header: jest.fn() }) }),
    } as unknown as ExecutionContext;
    return guard.canActivate(context);
  }

  it('同一代理后的不同工厂分别限流，同一来源第 11 次仍拒绝', async () => {
    const proxy = '::ffff:127.0.0.1';
    for (let i = 0; i < 10; i++) await expect(attempt(proxy, '192.0.2.1')).resolves.toBe(true);
    await expect(attempt(proxy, '192.0.2.1')).rejects.toThrow(ThrottlerException);
    await expect(attempt(proxy, '192.0.2.2')).resolves.toBe(true);
  });

  it('直连来源不得用自填转发头更换额度', async () => {
    for (let i = 0; i < 10; i++) await expect(attempt('192.0.2.3', '192.0.2.10')).resolves.toBe(true);
    await expect(attempt('192.0.2.3', '192.0.2.11')).rejects.toThrow(ThrottlerException);
  });

  it('即使每次来源都不同，代理入口仍有每分钟 300 次总限额', async () => {
    for (let i = 1; i <= 300; i++) {
      await expect(attempt('127.0.0.1', '2001:db8::' + i)).resolves.toBe(true);
    }
    await expect(attempt('127.0.0.1', '2001:db8::301')).rejects.toThrow(ThrottlerException);
  });
});
