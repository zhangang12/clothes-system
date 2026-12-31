import { describe, expect, it } from 'vitest';
import {
  fmtQty,
  fmtRatio,
  fmtUnitPrice,
  fmtCurrency,
  logActionLabel,
  formatLogOperator,
  fmtLocalDate,
  fmtLocalDateTime,
} from '../format';

describe('portal format 工具', () => {
  it('去除数量、比例与单价的多余尾零', () => {
    expect(fmtQty('500.0000')).toBe('500');
    expect(fmtQty('12.5000')).toBe('12.5');
    expect(fmtQty('')).toBe('0');
    expect(fmtRatio('30.00')).toBe('30%');
    expect(fmtRatio('12.50')).toBe('12.5%');
    expect(fmtUnitPrice('12.5000')).toBe('12.50');
    expect(fmtUnitPrice('12.3456')).toBe('12.3456');
  });

  it('按币种输出对应符号与千分位金额', () => {
    expect(fmtCurrency(12345.6, 'CNY')).toBe('¥12,345.60');
    expect(fmtCurrency('200', 'USD')).toBe('$200.00');
    expect(fmtCurrency(10, 'EUR')).toBe('€10.00');
    expect(fmtCurrency(10, 'GBP')).toBe('GBP 10.00');
  });

  it('完整映射门户操作日志枚举并隐藏纯数字内部用户编号', () => {
    expect(logActionLabel('SHIP_APPROVE')).toBe('发货审批通过');
    expect(logActionLabel('SHIP_REJECT')).toBe('发货驳回');
    expect(logActionLabel('PAPER_STAMP')).toBe('补传纸质盖章件');
    expect(logActionLabel('RETURN_RECONCILIATION')).toBe('对账单退回重对');
    expect(formatLogOperator('3', 'INTERNAL')).toBe('内部业务/审批');
    expect(formatLogOperator('supplier1', 'SUPPLIER')).toBe('supplier1');
  });

  it('本地化格式化 ISO 时间并保留纯日期字符串', () => {
    expect(fmtLocalDate('2026-12-30')).toBe('2026-12-30');
    expect(fmtLocalDate('')).toBe('—');
    expect(fmtLocalDateTime('')).toBe('—');
    expect(fmtLocalDateTime('2026-12-30T08:30:00.000Z')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });
});
