/**
 * 【导出/打印差分】同一批真实单据（从本地后端取，生产备份副本）喂给导出/打印工具，把生成的内容落成 JSON：
 * 打印取写进新窗口的 HTML，Excel 用 exceljs 读回全部单元格，CSV 取正文。不触发下载、不开窗口。
 * 在批次前与当前两份代码里各跑一次，再比两份输出——差异只能是有意的修改。
 *   I9_E2E_API=http://127.0.0.1:3110/api/v1 I9_E2E_TOKENS=/path/tokens.json I9_E2E_OUT=/path/out.json \
 *     npx vitest run src/__e2e__/exports.e2e.spec.ts
 * 平时跳过；只认 127.0.0.1。
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';

const API = process.env.I9_E2E_API;
const TOKENS = process.env.I9_E2E_TOKENS;
const OUT = process.env.I9_E2E_OUT;
const enabled = !!(API && TOKENS && OUT && /127\.0\.0\.1|localhost/.test(API));

describe.skipIf(!enabled)('导出/打印：真实单据生成内容（本地真库）', () => {
  let get: (p: string) => Promise<any>;
  const captured: any[] = [];
  let lastHtml = '';
  let lastBlob: Blob | null = null;

  beforeAll(() => {
    const token = JSON.parse(readFileSync(TOKENS!, 'utf-8')).tokens['1'].token;
    get = async (p: string) => {
      const r = await fetch(API + p, { headers: { authorization: `Bearer ${token}` } });
      const j: any = await r.json();
      return j?.data ?? j;
    };
    // 打印：接住 window.open 写进去的 HTML
    vi.spyOn(window, 'open').mockImplementation(() => ({
      document: { open() {}, write(h: string) { lastHtml += h; }, close() {}, title: '' },
      focus() {}, print() {}, close() {}, addEventListener() {}, onload: null,
    }) as any);
    // 导出：接住生成的文件，不点下载链接
    (URL as any).createObjectURL = (b: Blob) => { lastBlob = b; return 'blob:e2e'; };
    (URL as any).revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  const readBlob = async (): Promise<any> => {
    const b = lastBlob; lastBlob = null;
    if (!b) return null;
    // jsdom 的 Blob 没有 arrayBuffer()，走 FileReader
    const buf: Buffer = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(Buffer.from(fr.result as ArrayBuffer));
      fr.onerror = () => rej(fr.error);
      fr.readAsArrayBuffer(b);
    });
    if (buf.slice(0, 2).toString() === 'PK') {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const sheets: any = {};
      wb.eachSheet((ws) => {
        const rows: string[] = [];
        ws.eachRow({ includeEmpty: false }, (row) => {
          const vals = (row.values as any[]).slice(1).map((v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify((v as any).richText ?? (v as any).result ?? (v as any).text ?? v) : String(v)));
          rows.push(vals.join(' | '));
        });
        sheets[ws.name] = rows;
      });
      return { xlsx: sheets };
    }
    return { text: buf.toString('utf-8') };
  };
  const run = async (kind: string, id: unknown, fn: () => unknown) => {
    lastHtml = ''; lastBlob = null;
    try {
      await fn();
      captured.push({ kind, id: String(id), html: lastHtml || undefined, file: await readBlob() });
    } catch (e: any) {
      captured.push({ kind, id: String(id), error: String(e?.message ?? e) });
    }
  };
  // 列表接口经 ResponseInterceptor 展开：数组直接在 data 里（分页信息另放）
  const rowsOf = (d: any): any[] => (Array.isArray(d) ? d : d?.items ?? []);
  const ids = async (p: string, n: number) => rowsOf(await get(p)).slice(0, n).map((r: any) => r.id);

  it('逐类生成', async () => {
    const { printContract } = await import('@/utils/contractPrint');
    const { exportContractExcel } = await import('@/utils/contractExcel');
    const { printOrder } = await import('@/utils/orderPrint');
    const { printQuote } = await import('@/utils/quotePrint');
    const { exportSampleExcel } = await import('@/utils/sampleExcel');
    const { exportPaymentRequestExcel, exportPrepaymentExcel } = await import('@/utils/paymentExcel');
    const { exportReconciliationExcel } = await import('@/utils/reconciliationExcel');
    const companies = await get('/company-profiles');
    const company = (Array.isArray(companies) ? companies : companies?.items ?? [])[0];

    for (const id of await ids('/contracts?page=1&size=25', 25)) {
      const d = await get(`/contracts/${id}`);
      const f = d?.factory_id ? await get(`/factories/${d.factory_id}`) : undefined;
      await run('合同打印', id, () => printContract(d, f, company));
      await run('合同Excel', id, () => exportContractExcel({ ...d, factory_name: f?.name }));
    }
    for (const id of await ids('/orders?page=1&size=20', 20)) {
      const d = await get(`/orders/${id}`);
      for (const mode of ['customer', 'factory', 'internal']) await run(`订单打印-${mode}`, id, () => printOrder(d, mode as any));
    }
    for (const id of await ids('/quotes?page=1&size=25', 25)) {
      const d = await get(`/quotes/${id}`);
      await run('报价打印-对外', id, () => printQuote(d, company, { withImages: true }));
      await run('报价打印-内部', id, () => printQuote(d, company, { internal: true, withFees: true }));
    }
    for (const id of await ids('/samples?page=1&size=15', 15)) {
      const d = await get(`/samples/${id}`);
      await run('样衣Excel', id, () => exportSampleExcel(d));
    }
    const prs = rowsOf(await get('/payments/requests?page=1&size=15'));
    for (const row of prs) {
      const records = await get(`/payments/requests/${row.id}/records`);
      await run('付款申请Excel', row.id, () => exportPaymentRequestExcel({ ...row, records: rowsOf(records) }));
    }
    for (const row of rowsOf(await get('/payments/prepayments?page=1&size=10'))) {
      await run('预付款Excel', row.id, () => exportPrepaymentExcel(row));
    }
    const recs = rowsOf(await get('/reconciliations?page=1&size=15'));
    for (const row of recs) {
      const d = await get(`/reconciliations/${row.id}`);
      await run('对账Excel', row.id, () => exportReconciliationExcel({ ...d, factory_name: row.factory_name }));
    }
    writeFileSync(OUT!, JSON.stringify(captured, null, 1));
    expect(captured.length).toBeGreaterThan(0);
  }, 600_000);

  it('列表全量导出：导出行数 = 列表总数', async () => {
    const { exportAll } = await import('@/utils/exportAll');
    const token = JSON.parse(readFileSync(TOKENS!, 'utf-8')).tokens['1'].token;
    const counts: any = {};
    for (const p of ['samples', 'quotes', 'orders', 'contracts', 'customers', 'factories']) {
      const fetchPage = async (page: number, size: number) => (await fetch(`${API}/${p}?page=${page}&size=${size}`, { headers: { authorization: `Bearer ${token}` } })).json();
      const total = (await fetchPage(1, 1)).total;
      lastBlob = null;
      const n = await exportAll(fetchPage as any, [{ key: 'id', title: 'ID' }], p);
      const csv = (await readBlob())?.text ?? '';
      counts[p] = { total, exported: n, csvRows: csv.split('\n').length - 1 };
    }
    writeFileSync(OUT!.replace(/\.json$/, '-lists.json'), JSON.stringify(counts, null, 1));
    for (const c of Object.values<any>(counts)) expect(c.exported).toBe(c.total);
  }, 300_000);
});
