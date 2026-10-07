/**
 * #76 D 清关单据从订单出：订单尺码表 → PO 明细；PO 原件只留所选订单的款号；最后一份 xlsx 原件；客户资料 → 抬头。
 */
import { describe, it, expect } from 'vitest';
import { orderStyles, orderToPoLines, orderToScan, filterScanToStyles, latestXlsxUrl, headerPrefill } from '../orderPoSource';

const order = (over: any = {}) => ({
  id: 7, order_no: 'SO-7', style_no: 'A1', style_name: 'JACKET', unit_price: '12.5000',
  matrix: { matrix_data: { pos: [{ po_no: '6800170001' }, { po_no: '6800170002' }], rows: [
    { style_no: 'A1', color: 'BLACK', size: 'S', qtys: [120, 60] },
    { style_no: '', color: 'BLACK', size: 'M', qtys: ['240', 0] },     // 行上没填款号 → 订单头的款
    { style_no: 'B2', color: 'NAVY', size: 'L', qtys: [0, 0] },        // 0 件不产生明细、也不算款
  ] } },
  ...over,
});

describe('#76 D 订单 → PO 明细', () => {
  it('尺码表每个有件数的格子一行：PO 号、款、色、码、件数，单价用订单单价、金额四舍五入到分；材质/HS/条码留空', () => {
    const lines = orderToPoLines(order());
    expect(lines.map((l) => [l.poNo, l.style, l.color, l.size, l.qty, l.price, l.amount])).toEqual([
      ['6800170001', 'A1', 'BLACK', 'S', 120, 12.5, 1500],
      ['6800170002', 'A1', 'BLACK', 'S', 60, 12.5, 750],
      ['6800170001', 'A1', 'BLACK', 'M', 240, 12.5, 3000],
    ]);
    expect(lines[0]).toMatchObject({ styleName: 'JACKET', composition: '', gender: '', hsCode: '', barcode: '' });
  });

  it('老的平铺行 {style,po,qty} 也认；款号集合只算有件数的行，尺码表空就用订单头的款号', () => {
    const legacy = order({ matrix: { matrix_data: { rows: [{ style: 'L9', color: 'RED', size: 'M', po: 'P9', qty: 7 }] } } });
    expect(orderToPoLines(legacy).map((l) => [l.poNo, l.style, l.qty])).toEqual([['P9', 'L9', 7]]);
    expect(orderStyles(order())).toEqual(['A1']);
    expect(orderStyles(order({ matrix: null }))).toEqual(['A1']);
    expect(orderToPoLines(order({ matrix: null }))).toEqual([]);
  });

  it('包成一张「工作表」：标出来自订单、PO 号去重、件数合计；不是一表一单', () => {
    const s = orderToScan(order());
    expect(s).toMatchObject({ name: '订单 SO-7（尺码表）', fromOrder: true, headerRow: -1, poNos: ['6800170001', '6800170002'], totalQty: 420, isPerPo: false });
  });
});

describe('#76 D PO 原件只留所选订单的款号', () => {
  const scan = () => ({
    name: 'PO', rows: [['x']], headerRow: 0, cols: {}, isPerPo: false, totalQty: 0, poNos: [],
    skipped: [{ reason: '合计行', count: 1, samples: ['第 10 行'] }],
    lines: [
      { poNo: 'P1', style: 'A1', qty: 10 }, { poNo: 'P1', style: 'B2', qty: 5 }, { poNo: 'P2', style: 'C3', qty: 1 }, { poNo: 'P2', style: 'A1', qty: 2 },
    ] as any[],
  });
  it('丢掉别的款，计入跳过（列出款号），件数与 PO 号重算；记下筛选供改列后重套', () => {
    const s = filterScanToStyles(scan() as any, new Set(['A1']));
    expect(s.lines.map((l) => l.style)).toEqual(['A1', 'A1']);
    expect(s.totalQty).toBe(12);
    expect(s.poNos).toEqual(['P1', 'P2']);
    expect(s.skipped).toEqual([{ reason: '合计行', count: 1, samples: ['第 10 行'] }, { reason: '不是所选订单的款号', count: 2, samples: ['款号 B2', '款号 C3'] }]);
    expect([...s.styleFilter!]).toEqual(['A1']);
    // 再套一次不重复记
    expect(filterScanToStyles(s, new Set(['A1'])).skipped.filter((k) => k.reason === '不是所选订单的款号')).toHaveLength(1);
  });
  it('全是所选的款 / 没给款号：原样', () => {
    const s = filterScanToStyles(scan() as any, new Set(['A1', 'B2', 'C3']));
    expect(s.lines).toHaveLength(4);
    expect(s.skipped).toHaveLength(1);
    expect(filterScanToStyles(scan() as any, new Set()).lines).toHaveLength(4);
  });
});

describe('#76 D 原件与抬头', () => {
  it('取最后一份 xlsx 原件（PDF 跳过）；没有就是 null', () => {
    const a = '/api/v1/uploads/file?p=private%2F2026%2F10%2Fa.xlsx';
    const b = '/api/v1/uploads/file?p=private%2F2026%2F10%2Fb.XLSX';
    const pdf = '/api/v1/uploads/file?p=private%2F2026%2F10%2Fc.pdf';
    expect(latestXlsxUrl(`${a},${b},${pdf}`)).toBe(b);
    expect(latestXlsxUrl(pdf)).toBeNull();
    expect(latestXlsxUrl(null)).toBeNull();
  });

  it('开票给订单客户（英文全称 + 一行地址），收货人优先取最终买家的；只给有值的', () => {
    const bds = { name: 'BDS', legal_name: 'BDS TRADE LIMITED', legal_address: 'ROOM 9, KODAK HOUSE II\nQUARRY BAY, HONG KONG', consignee: 'BDS WAREHOUSE\nHK' };
    const sv = { name: 'SV', legal_name: 'SPORT VISION D.O.O.', consignee: '\nSPORT VISION D.O.O. SERBIA\nBELGRADE' };
    expect(headerPrefill(bds, sv)).toEqual({
      issuedToInv: 'BDS TRADE LIMITED', buyerCompany: 'BDS TRADE LIMITED',
      issuedToPl: 'BDS TRADE LIMITED  ROOM 9, KODAK HOUSE II, QUARRY BAY, HONG KONG', issuedToShort: 'BDS',
      consignee: 'SPORT VISION D.O.O. SERBIA',
    });
    expect(headerPrefill(bds, null).consignee).toBe('BDS WAREHOUSE');
    expect(headerPrefill(bds, { name: 'X', legal_name: '', consignee: '' }).consignee).toBe('X');
    expect(headerPrefill({ name: 'ONLY' }, null)).toEqual({ issuedToInv: 'ONLY', buyerCompany: 'ONLY', issuedToPl: 'ONLY', issuedToShort: 'ONLY' });
    expect(headerPrefill(null, null)).toEqual({});
  });
});
