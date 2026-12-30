/**
 * 将人民币金额（支持负数红字）转换为会计标准中文大写金额。
 */
const DIGITS = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
const RADICES = ['', '拾', '佰', '仟'];
const BIG_RADICES = ['', '万', '亿', '兆'];

export function toRmbUpper(amount: number | string | null | undefined): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return '零元整';

  const negative = num < 0;
  const totalFen = Math.round(Math.abs(num) * 100);
  if (totalFen === 0) return '零元整';

  const integerPart = Math.floor(totalFen / 100);
  const jiao = Math.floor((totalFen % 100) / 10);
  const fen = totalFen % 10;

  let intStr = '';
  if (integerPart > 0) {
    const s = String(integerPart);
    let zeroCount = 0;
    const len = s.length;
    for (let i = 0; i < len; i++) {
      const p = len - i - 1;
      const d = Number(s[i]);
      const q = Math.floor(p / 4);
      const m = p % 4;
      if (d === 0) {
        zeroCount++;
      } else {
        if (zeroCount > 0) {
          intStr += '零';
        }
        zeroCount = 0;
        intStr += DIGITS[d] + RADICES[m];
      }
      if (m === 0 && zeroCount < 4) {
        intStr += BIG_RADICES[q];
      }
    }
    intStr += '元';
  }

  let decStr = '';
  if (jiao === 0 && fen === 0) {
    decStr = '整';
  } else if (jiao > 0 && fen === 0) {
    decStr = `${DIGITS[jiao]}角整`;
  } else if (jiao === 0 && fen > 0) {
    decStr = `${integerPart > 0 ? '零' : ''}${DIGITS[fen]}分`;
  } else {
    decStr = `${DIGITS[jiao]}角${DIGITS[fen]}分`;
  }

  const body = intStr + decStr;
  return negative ? `（负）${body}` : body;
}
