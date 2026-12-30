import { describe, expect, it } from 'vitest';
import { toRmbUpper } from './rmbUpper';

describe('toRmbUpper', () => {
  it('formats zero, whole yuan, jiao/fen, and large values correctly', () => {
    expect(toRmbUpper(0)).toBe('零元整');
    expect(toRmbUpper(100)).toBe('壹佰元整');
    expect(toRmbUpper(1005.5)).toBe('壹仟零伍元伍角整');
    expect(toRmbUpper(12345.67)).toBe('壹万贰仟叁佰肆拾伍元陆角柒分');
    expect(toRmbUpper(100000.05)).toBe('壹拾万元零伍分');
  });

  it('prefixes negative red-letter amounts with （负）', () => {
    expect(toRmbUpper(-1130)).toBe('（负）壹仟壹佰叁拾元整');
  });
});
