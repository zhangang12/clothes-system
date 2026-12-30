const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function currentFinanceMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function resolveFinancePeriod(raw: unknown): string {
  if (typeof raw === 'string' && PERIOD_RE.test(raw)) {
    return raw;
  }
  return currentFinanceMonth();
}

export function withFinancePeriod(
  routePath: string,
  period: string,
): { path: string; query: Record<string, string> } {
  const [path, qs] = routePath.split('?');
  const query: Record<string, string> = {};
  if (qs) {
    const sp = new URLSearchParams(qs);
    sp.forEach((v, k) => {
      query[k] = v;
    });
  }
  if (PERIOD_RE.test(period)) {
    query.period = period;
  }
  return { path, query };
}
