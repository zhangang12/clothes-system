// #213（2026-12-08 qiao「工号直接用身份证号」）：身份证号作为「工号」登记在 sys_user.employee_id_card。
// 全系统仍只用 username / real_name 做登录与展示，这里只负责管理员维护时的人数校验与列表脱敏。
// 注意：不做校验位/地区码校验——历史员工身份证可能是旧号码，校验位算法会误伤；只校验 18 位形态。

/** 18 位身份证号（末位可为 X；不校验校验位/出生日期，见文件头说明） */
export const ID_CARD_RE = /^\d{17}[\dX]$/;

/** 规范化输入：去首尾空格/中间空格、末位 x 转大写 X（用户手输小写 x 也应该能存） */
export function normalizeIdCard(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, '').replace(/x/g, 'X');
}

/** 是否合法工号（身份证号）：空串视为「未填」返回 false */
export function isValidIdCard(value: unknown): boolean {
  return ID_CARD_RE.test(normalizeIdCard(value));
}

/**
 * 列表脱敏：前 4 位 + 中间星号 + 后 4 位（如 3201**********1234）。
 * 后端已返回 employee_id_card_masked 时直接用它；这里只作为兜底，防止任何明文身份证落进列表/日志。
 */
export function maskIdCard(value: unknown): string {
  const s = normalizeIdCard(value);
  if (!s) return '';
  if (s.length <= 8) return s.slice(0, 1) + '*'.repeat(Math.max(s.length - 2, 1)) + s.slice(-1);
  return s.slice(0, 4) + '*'.repeat(s.length - 8) + s.slice(-4);
}
