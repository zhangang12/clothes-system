import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

export interface PageData<T> {
  items: T[];
  total: number;
  page?: number;
  size?: number;
}

@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<T> {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((data) => {
        // 分页数据自动展开 total
        if (data && typeof data === 'object' && 'items' in data && 'total' in data) {
          // 分页分支保留 items→data / total / page / size 的既有前端契约；
          // 其余附加字段（如三源对账的 summary 汇总卡）原样透传到响应顶层，
          // 避免调用方为了一个汇总字段再发一次请求（2026-12-09 出口退税方案 §4.5）。
          const { items, total, page, size, ...rest } = data as PageData<unknown> & Record<string, unknown>;
          return {
            code: 0,
            msg: 'ok',
            data: items,
            total,
            page,
            size,
            ...rest,
          };
        }
        return {
          code: 0,
          msg: 'ok',
          data,
        };
      }),
    );
  }
}
