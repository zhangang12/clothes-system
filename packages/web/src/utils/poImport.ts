/**
 * #76 qiao「上传 PO-客人源文件（备注：每个客人的 PO 版本都不相同）」→ 订单的「尺码数量搭配」。
 *
 * 不给每家客户单独写解析程序：第一次导入某个客户的 PO 时，人工指定哪一列是款号/颜色/尺码/数量……，
 * 系统按客户记住（存表头文字，不存列号——客人改版挪了列也照样认得出）；之后同一客户的 PO 自动认出。
 * 支持两种摆法：
 *   long：一行一个尺码（有「尺码」列和「数量」列）——清关工具照着做的 BDS 那种；
 *   wide：尺码横排在表头上（S / M / L … 各一列，格子里是件数）。
 *
 * 与清关工具（utils/customsDocs.ts）的区别：那边认不出列的表直接丢掉、也不记列对应；这里每张表都留着，
 * 认不出就让人手工指定。那边的代码不动。
 */

export type PoField = 'poNo' | 'style' | 'styleName' | 'color' | 'article' | 'size' | 'qty' | 'price' | 'destination';
export type PoLayout = 'long' | 'wide';

export const PO_FIELD_ORDER: PoField[] = ['poNo', 'style', 'styleName', 'color', 'article', 'size', 'qty', 'price', 'destination'];
export const PO_FIELD_LABELS: Record<PoField, string> = {
  poNo: 'PO 号', style: '款号', styleName: '款名', color: '颜色', article: '洗标号/Article',
  size: '尺码', qty: '数量', price: '单价', destination: '目的地',
};

/** 存到客户上的样子：字段 → 表头文字（与后端 SavePoMappingDto 同形） */
export interface SavedPoMapping {
  layout: PoLayout;
  cols: Partial<Record<PoField, string>>;
  sizeHeaders?: string[];
}

/** 落到某张表上的样子：表头行（0 起）+ 字段 → 列号（0 起）；wide 另有尺码列 */
export interface SheetMapping {
  headerRow: number;
  layout: PoLayout;
  cols: Partial<Record<PoField, number>>;
  sizeCols: number[];
}

export interface PoSheet { name: string; rows: string[][]; truncated: boolean }

export interface PoImportLine {
  poNo: string; style: string; styleName: string; color: string; article: string;
  size: string; qty: number; price: number; destination: string;
  /** 源文件第几行（Excel 的 1 起行号） */
  srcRow: number;
}

export interface SkipStat { reason: string; count: number; samples: string[] }

export const PO_MAX_ROWS = 5000;
export const PO_MAX_COLS = 80;
export const PO_MAX_BYTES = 15 * 1024 * 1024;

/** 表头比对用：去首尾空白、压缩中间空白、不分大小写 */
export const normHead = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const txt = (v: unknown): string => String(v ?? '').trim();
/** 数字取值：允许 "1,234"、" 50 "；非数字回 0 */
const num = (v: unknown): number => {
  const n = Number(String(v ?? '').replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

// 关键词：中文 + 英文 + 南美客户常见的西语/葡语表头。只做「第一次的猜测」，猜错由人改，改完按客户记住。
// 「Article」不自动认：有的客人拿它当款号，有的当洗标号，猜哪个都可能错。
const KEYS: Record<PoField, RegExp> = {
  poNo: /定单号|订单号|^po\s*(no\.?|#|number|号)?$|^p\.\s?o\.?\s*(no\.?|#)?$|purchase\s*order|^pedido$|^orden( de compra)?$/i,
  styleName: /款名|品名|style\s*name|^description$|^descri[cç][aã]o$|^descripci[oó]n$/i,
  article: /洗标号|洗标|care\s*label/i,
  style: /款号|款式编号|^style$|^style\s*(code|no\.?|#|number|ref\.?)$|^model$|^modelo$|^referencia$|^ref\.?$/i,
  color: /颜色|色号|colou?r|^cor$/i,
  size: /尺码|尺寸|^size$|^talla$|^tamanho$|^tam\.?$/i,
  qty: /数量|件数|qty|quantity|^pcs$|^cantidad$|^quantidade$|^qtde\.?$/i,
  price: /单价|unit\s*price|^price$|^fob|^precio|^pre[cç]o/i,
  destination: /目的地|^destination$|^dest\.?$|^destino$/i,
};
// 认列的先后：款名先于款号（「Style Name」也含 style），洗标号先于款号
const DETECT_ORDER: PoField[] = ['poNo', 'styleName', 'article', 'style', 'color', 'size', 'qty', 'price', 'destination'];

/** 像尺码的列头：字母码、巴西 P/M/G/GG、数字码、童装 2Y/4T、6-12M 这类 */
export const SIZE_HEADER_RE = /^(xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|[2-6]xl|pp|p|g|gg|eg|egg|xg|xgg|u|un|os|one ?size|\d{1,3}(\.5)?|\d{1,2}[ymt]|\d{1,2}-\d{1,2}[ym]?|\d{2,3}\/\d{2,3})$/i;

const HEAD_SCAN_ROWS = 30;

/** 自动猜：在前 30 行里找表头，long 要款号+尺码+数量，wide 要款号 + 至少 2 个像尺码的列头。猜不出回 null */
export function autoDetect(rows: string[][]): SheetMapping | null {
  let best: { score: number; m: SheetMapping } | null = null;
  const limit = Math.min(rows.length, HEAD_SCAN_ROWS);
  for (let r = 0; r < limit; r++) {
    const cells = (rows[r] ?? []).map(normHead);
    const cols: Partial<Record<PoField, number>> = {};
    const taken = new Set<number>();
    for (const f of DETECT_ORDER) {
      const idx = cells.findIndex((c, i) => !!c && !taken.has(i) && KEYS[f].test(c));
      if (idx >= 0) { cols[f] = idx; taken.add(idx); }
    }
    const hits = Object.keys(cols).length;
    let cand: { score: number; m: SheetMapping } | null = null;
    if (cols.style !== undefined && cols.size !== undefined && cols.qty !== undefined) {
      cand = { score: 100 + hits, m: { headerRow: r, layout: 'long', cols, sizeCols: [] } };
    } else if (cols.style !== undefined) {
      const sizeCols = cells.map((c, i) => (!taken.has(i) && SIZE_HEADER_RE.test(c) ? i : -1)).filter((i) => i >= 0);
      if (sizeCols.length >= 2) {
        // 横排时「数量」列多半是合计列，不能当某个尺码的件数
        const { qty: _q, size: _s, ...rest } = cols;
        cand = { score: 50 + hits + sizeCols.length / 100, m: { headerRow: r, layout: 'wide', cols: rest, sizeCols } };
      }
    }
    if (cand && (!best || cand.score > best.score)) best = cand;
  }
  return best?.m ?? null;
}

/** 按记住的表头文字在这张表上找回列：表头行可以上下挪、列可以左右挪。找不到必需列回 null */
export function applySaved(rows: string[][], saved: SavedPoMapping | null | undefined): SheetMapping | null {
  if (!saved?.cols) return null;
  let best: { score: number; m: SheetMapping } | null = null;
  const limit = Math.min(rows.length, HEAD_SCAN_ROWS);
  for (let r = 0; r < limit; r++) {
    const cells = (rows[r] ?? []).map(normHead);
    const cols: Partial<Record<PoField, number>> = {};
    for (const [f, text] of Object.entries(saved.cols) as [PoField, string][]) {
      const idx = cells.indexOf(normHead(text));
      if (idx >= 0) cols[f] = idx;
    }
    if (cols.style === undefined) continue;
    let sizeCols: number[] = [];
    if (saved.layout === 'long') {
      if (cols.size === undefined || cols.qty === undefined) continue;
    } else {
      sizeCols = (saved.sizeHeaders ?? []).map((h) => cells.indexOf(normHead(h))).filter((i) => i >= 0);
      if (!sizeCols.length) continue;
    }
    const score = Object.keys(cols).length + sizeCols.length;
    if (!best || score > best.score) best = { score, m: { headerRow: r, layout: saved.layout, cols, sizeCols } };
  }
  return best?.m ?? null;
}

/** 表上的列对应 → 要记住的表头文字。表头格是空的列记不住（按文字找不回来），列进 unsavable 让界面说一声 */
export function toSaved(rows: string[][], m: SheetMapping): { saved: SavedPoMapping; unsavable: PoField[] } {
  const head = rows[m.headerRow] ?? [];
  const cols: Partial<Record<PoField, string>> = {};
  const unsavable: PoField[] = [];
  for (const [f, idx] of Object.entries(m.cols) as [PoField, number][]) {
    const t = txt(head[idx]);
    if (t) cols[f] = t; else unsavable.push(f);
  }
  const saved: SavedPoMapping = { layout: m.layout, cols };
  if (m.layout === 'wide') saved.sizeHeaders = [...new Set(m.sizeCols.map((i) => txt(head[i])).filter(Boolean))];
  return { saved, unsavable };
}

/** 这张表的列对应够不够导入：缺什么，用中文说 */
export function mappingProblems(m: SheetMapping | null): string[] {
  if (!m) return ['没认出表头，请指定表头在第几行和各列'];
  const out: string[] = [];
  if (m.cols.style === undefined) out.push('请指定「款号」列');
  if (m.layout === 'long') {
    if (m.cols.size === undefined) out.push('请指定「尺码」列');
    if (m.cols.qty === undefined) out.push('请指定「数量」列');
  } else if (!m.sizeCols.length) out.push('请勾选哪些列是尺码');
  return out;
}

const TOTAL_RE = /^(total|grand\s*total|sub\s*total|合计|小计|总计)/i;

/**
 * 按列对应把一张表读成明细行。读不进来的行按原因归类（**必须让人看见**：列认错时表现为大量行被跳过，不摊出来就是静默丢数据）。
 * 款号空着、但这一行有件数的，当作上一款的续行：沿用上一行的款号/款名/颜色/PO 号等，并计入 filledDown 让界面说一声。
 */
export function parseLines(rows: string[][], m: SheetMapping): { lines: PoImportLine[]; skipped: SkipStat[]; filledDown: number } {
  const lines: PoImportLine[] = [];
  const skip = new Map<string, SkipStat>();
  const note = (reason: string, rowNo: number, why: string) => {
    let s = skip.get(reason);
    if (!s) { s = { reason, count: 0, samples: [] }; skip.set(reason, s); }
    s.count++;
    if (s.samples.length < 3) s.samples.push(`第 ${rowNo} 行${why ? `：${why}` : ''}`);
  };
  const at = (r: string[], f: PoField) => (m.cols[f] === undefined ? '' : txt(r[m.cols[f]!]));
  const head = rows[m.headerRow] ?? [];
  let prev: PoImportLine | null = null;
  let filledDown = 0;

  for (let i = m.headerRow + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const rowNo = i + 1;
    const nonEmpty = r.map(txt).filter(Boolean);
    if (!nonEmpty.length) continue; // 空行不算「丢」，也不打扰人
    if (TOTAL_RE.test(nonEmpty[0]) || TOTAL_RE.test(at(r, 'style'))) { note('合计行', rowNo, nonEmpty[0].slice(0, 30)); continue; }
    // 整行合并单元格（条款、备注）：exceljs 会在每一格都返回同一句话
    if (nonEmpty.length > 1 && new Set(nonEmpty).size === 1) { note('说明/条款行', rowNo, nonEmpty[0].slice(0, 30)); continue; }

    let style = at(r, 'style');
    const base = {
      poNo: at(r, 'poNo'), styleName: at(r, 'styleName'), color: at(r, 'color'), article: at(r, 'article'),
      price: num(at(r, 'price')), destination: at(r, 'destination'),
    };
    // 这一行的件数：long 一个；wide 每个尺码列一个
    let pieces: { size: string; qty: number }[];
    if (m.layout === 'long') {
      const size = at(r, 'size');
      const qtyRaw = at(r, 'qty');
      const qty = num(qtyRaw);
      if (!(qty > 0)) {
        if (style || size) note(qtyRaw ? '数量不是正数' : '数量为空', rowNo, `${style || '（款号空）'} / ${size || '（尺码空）'}${qtyRaw ? ` / 读到「${qtyRaw}」` : ''}`);
        else note('说明/条款行', rowNo, nonEmpty[0].slice(0, 30));
        continue;
      }
      if (!size) { note('尺码为空', rowNo, style || nonEmpty[0].slice(0, 20)); continue; }
      pieces = [{ size, qty }];
    } else {
      pieces = m.sizeCols.map((c) => ({ size: txt(head[c]), qty: num(r[c]) })).filter((p) => p.qty > 0 && p.size);
      if (!pieces.length) {
        if (style) note('这一行没有件数', rowNo, style);
        else note('说明/条款行', rowNo, nonEmpty[0].slice(0, 30));
        continue;
      }
    }
    if (!style) {
      if (!prev) { note('款号为空', rowNo, nonEmpty.slice(0, 3).join(' / ').slice(0, 40)); continue; }
      style = prev.style;
      base.styleName ||= prev.styleName;
      base.color ||= prev.color;
      base.article ||= prev.article;
      base.poNo ||= prev.poNo;
      base.destination ||= prev.destination;
      if (!base.price) base.price = prev.price;
      filledDown++;
    }
    for (const p of pieces) {
      const line: PoImportLine = { ...base, style, size: p.size, qty: p.qty, srcRow: rowNo };
      lines.push(line);
      prev = line;
    }
  }
  const skipped = [...skip.values()].sort((a, b) => b.count - a.count);
  return { lines, skipped, filledDown };
}

export interface MatrixPo { po_no: string; destination: string; consignee: string }
export interface MatrixRow { style_no: string; color: string; article: string; size: string; qtys: number[] }

/**
 * 明细行 → 订单尺码表：一个 PO 一列，一行 = 款·色·洗标号·尺码。
 * 没有 PO 号的行用 defaultPo（界面上让人填）；同一格出现多次的件数相加，dupMerged 记下合并了几行。
 */
export function toMatrix(lines: PoImportLine[], opts: { defaultPo: string; styles?: Set<string> }):
  { pos: MatrixPo[]; rows: MatrixRow[]; dupMerged: number; total: number } {
  const use = opts.styles ? lines.filter((l) => opts.styles!.has(l.style)) : lines;
  const poIdx = new Map<string, number>();
  const pos: MatrixPo[] = [];
  const rowIdx = new Map<string, number>();
  const rows: MatrixRow[] = [];
  const seen = new Set<string>();
  let dupMerged = 0;
  let total = 0;
  for (const l of use) {
    const po = l.poNo || opts.defaultPo.trim();
    if (!poIdx.has(po)) { poIdx.set(po, pos.length); pos.push({ po_no: po, destination: l.destination, consignee: '' }); }
    const pi = poIdx.get(po)!;
    if (!pos[pi].destination && l.destination) pos[pi].destination = l.destination;
    const key = [l.style, l.color, l.article, l.size].join('\u0001');
    if (!rowIdx.has(key)) { rowIdx.set(key, rows.length); rows.push({ style_no: l.style, color: l.color, article: l.article, size: l.size, qtys: [] }); }
    const row = rows[rowIdx.get(key)!];
    const cell = `${key}\u0001${pi}`;
    if (seen.has(cell)) dupMerged++; else seen.add(cell);
    row.qtys[pi] = (row.qtys[pi] ?? 0) + l.qty;
    total += l.qty;
  }
  for (const r of rows) r.qtys = pos.map((_, i) => r.qtys[i] ?? 0);
  return { pos, rows, dupMerged, total };
}

/** 每款汇总（给人核对用）：件数、出现过的单价 */
export function styleSummary(lines: PoImportLine[]): { style: string; styleName: string; qty: number; prices: number[] }[] {
  const by = new Map<string, { style: string; styleName: string; qty: number; prices: Set<number> }>();
  for (const l of lines) {
    let s = by.get(l.style);
    if (!s) { s = { style: l.style, styleName: l.styleName, qty: 0, prices: new Set() }; by.set(l.style, s); }
    if (!s.styleName && l.styleName) s.styleName = l.styleName;
    s.qty += l.qty;
    if (l.price > 0) s.prices.add(l.price);
  }
  return [...by.values()].map((s) => ({ ...s, prices: [...s.prices].sort((a, b) => a - b) }));
}

/** Excel 列字母（0 起列号 → A/B/…/AA） */
export function colLetter(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function cellText(v: any): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toLocaleDateString('zh-CN');
  if (typeof v === 'object') {
    if ('text' in v && typeof v.text === 'string') return v.text;
    if ('result' in v) return v.result === undefined ? '' : String(v.result);
    if ('richText' in v && Array.isArray(v.richText)) return v.richText.map((r: any) => r.text).join('');
    if ('error' in v) return String(v.error);
    return '';
  }
  return String(v);
}

/** 读整本 PO：每张表都留着（认不出列的也要能手工指定），行号与 Excel 一致（空行保留成空数组） */
export async function readPoWorkbook(buf: ArrayBuffer): Promise<PoSheet[]> {
  if (buf.byteLength > PO_MAX_BYTES) throw new Error('文件超过 15MB，读不了');
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const sheets: PoSheet[] = [];
  wb.eachSheet((ws) => {
    const limit = Math.min(ws.rowCount, PO_MAX_ROWS);
    const cols = Math.min(ws.columnCount || 0, PO_MAX_COLS);
    const rows: string[][] = [];
    for (let r = 1; r <= limit; r++) {
      const row = ws.getRow(r);
      const cells: string[] = [];
      for (let c = 1; c <= cols; c++) cells.push(cellText(row.getCell(c).value));
      rows.push(cells.some((x) => x !== '') ? cells : []);
    }
    if (rows.some((r) => r.length)) sheets.push({ name: ws.name, rows, truncated: ws.rowCount > PO_MAX_ROWS });
  });
  if (!sheets.length) throw new Error('这个文件里没有内容');
  return sheets;
}
