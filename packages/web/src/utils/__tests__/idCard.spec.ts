import { describe, it, expect } from 'vitest';
import { ID_CARD_RE, isValidIdCard, maskIdCard, normalizeIdCard } from '../idCard';

describe('#213 工号（身份证号）工具', () => {
  it('18 位校验：末位数字或 X（小写 x 自动大写），位数/字符不合法都拒', () => {
    expect(ID_CARD_RE.test('320104199001011234')).toBe(true);
    expect(isValidIdCard('320104199001011234')).toBe(true);
    expect(isValidIdCard('32010419900101123X')).toBe(true);
    // 用户手输小写 x：规范化后应通过
    expect(isValidIdCard('32010419900101123x')).toBe(true);
    // 17 位 / 19 位 / 中间含字母 / 空 都不合法
    expect(isValidIdCard('32010419900101123')).toBe(false);
    expect(isValidIdCard('3201041990010112345')).toBe(false);
    expect(isValidIdCard('32010419900101123a')).toBe(false);
    expect(isValidIdCard('')).toBe(false);
    expect(isValidIdCard(null)).toBe(false);
  });

  it('normalizeIdCard：去空格并把小写 x 转大写 X', () => {
    expect(normalizeIdCard(' 320104 19900101123x ')).toBe('32010419900101123X');
    expect(normalizeIdCard(undefined)).toBe('');
  });

  it('maskIdCard：前 4 后 4，中间全星号（与后端 employee_id_card_masked 同口径）', () => {
    expect(maskIdCard('320104199001011234')).toBe('3201**********1234');
    expect(maskIdCard('32010419900101123X')).toBe('3201**********123X');
    expect(maskIdCard('')).toBe('');
    expect(maskIdCard(null)).toBe('');
  });
});
