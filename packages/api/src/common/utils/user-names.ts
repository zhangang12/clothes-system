import { DataSource } from 'typeorm';

/** 单据留存的内部账号显示名，兼容没有姓名或经办账号已移除的历史单据。 */
export async function userNames(db: DataSource, ids: Array<number | null | undefined>): Promise<Map<number, string>> {
  const wanted = [...new Set(ids.filter((id) => id != null).map(Number))];
  if (!wanted.length) return new Map();
  const users: Array<{ id: number; nm: string }> = await db.query(
    "SELECT id, COALESCE(NULLIF(real_name, ''), username) nm FROM sys_user WHERE id IN (?)", [wanted],
  );
  return new Map(users.map((u) => [Number(u.id), u.nm]));
}
