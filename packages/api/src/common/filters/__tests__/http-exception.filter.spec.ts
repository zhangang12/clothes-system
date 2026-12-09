import 'reflect-metadata';
import { ArgumentsHost, BadRequestException, ForbiddenException, HttpException, HttpStatus, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { HttpExceptionFilter } from '../http-exception.filter';
import { ErrorLogService } from '../../../modules/error-log/error-log.service';

// 2026-12-09 #213 error_log 降噪：
//   400 业务校验 / 401 登录态 / 403 权限 / 404 不存在 都不该进系统报错记录（噪音），
//   只有 500 与非 HttpException 的未知异常才归档；去重聚合留在 ErrorLogService.record。
function hostOf(req: any): ArgumentsHost {
  const response = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => req,
    }),
  } as unknown as ArgumentsHost;
  return host;
}

function makeFilter(record = jest.fn().mockResolvedValue(undefined)) {
  const filter = new HttpExceptionFilter({ record } as unknown as ErrorLogService);
  (filter as any).logger = { error: jest.fn(), warn: jest.fn(), log: jest.fn() };
  return { filter, record };
}

const request = { method: 'POST', url: '/api/v1/payments/requests', originalUrl: '/api/v1/payments/requests?page_size=200',
  query: { page_size: '200' }, params: {}, body: { amount: 1 }, ip: '10.0.0.1', user: { id: 9, username: 'qiao' } };

describe('HttpExceptionFilter error_log 降噪 (#213)', () => {
  it.each([
    ['400 业务校验', new BadRequestException('page_size 不能超过 100')],
    ['401 登录密码错误', new UnauthorizedException('用户名或密码错误')],
    ['403 权限不足', new ForbiddenException('无权操作')],
    ['404 单据不存在', new NotFoundException('付款申请 #1 不存在')],
  ])('%s 不写 error_log，但响应照常返回', (_label, exception) => {
    const { filter, record } = makeFilter();
    const host = hostOf(request);
    filter.catch(exception as unknown, host);
    expect(record).not.toHaveBeenCalled();
    const response = host.switchToHttp().getResponse() as any;
    expect(response.status).toHaveBeenCalledWith((exception as HttpException).getStatus());
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ data: null }));
  });

  it('400 响应仍带业务码 1001、msg 用异常信息（降噪不改变交互语义）', () => {
    const { filter } = makeFilter();
    const host = hostOf(request);
    filter.catch(new BadRequestException('工厂不存在'), host);
    const response = host.switchToHttp().getResponse() as any;
    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 1001, msg: '工厂不存在' }));
  });

  it.each([
    ['500 HttpException', new HttpException({ message: '数据库连接失败' }, HttpStatus.INTERNAL_SERVER_ERROR), 5000],
    ['503 上游不可用', new HttpException('上游不可用', HttpStatus.SERVICE_UNAVAILABLE), 5030],
  ])('%s 写入 error_log', (_label, exception, code) => {
    const { filter, record } = makeFilter();
    const host = hostOf(request);
    filter.catch(exception as unknown, host);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST', path: '/api/v1/payments/requests?page_size=200', statusCode: (exception as HttpException).getStatus(),
      code, errorType: 'HttpException', message: expect.any(String), query: request.query, body: request.body,
      userId: 9, username: 'qiao', ip: '10.0.0.1',
    }));
    expect((host.switchToHttp().getResponse() as any).status).toHaveBeenCalledWith((exception as HttpException).getStatus());
  });

  it('非 HttpException 的未知异常（500 + 堆栈）归档并记 error 日志', () => {
    const { filter, record } = makeFilter();
    const host = hostOf(request);
    const error = new Error('Cannot read properties of undefined');
    filter.catch(error, host);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      statusCode: 500, code: 5000, errorType: 'Error', message: '服务器内部错误', stack: expect.stringContaining('Cannot read properties'),
    }));
    expect((filter as any).logger.error).toHaveBeenCalled();
    expect((host.switchToHttp().getResponse() as any).json).toHaveBeenCalledWith(expect.objectContaining({ code: 5000, msg: '服务器内部错误' }));
  });

  it('未注入 ErrorLogService 时（单测/独立使用）不因归档而抛错', () => {
    const filter = new HttpExceptionFilter();
    (filter as any).logger = { error: jest.fn(), warn: jest.fn(), log: jest.fn() }; // 未知异常会打 error 日志，测试里静音
    const host = hostOf(request);
    expect(() => filter.catch(new Error('boom'), host)).not.toThrow();
    expect((host.switchToHttp().getResponse() as any).status).toHaveBeenCalledWith(500);
  });
});
