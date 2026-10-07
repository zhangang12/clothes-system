/**
 * #76 D 清关单据从订单出并存档：读订单上的 PO 原件（只留本单款号）或尺码表；抬头按客户资料带出；
 * 「生成并存档」三份按敏感附件上传并记一条存档；存档列表可按订单筛、删除按钮只给存档人/管理员。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import CustomsDocsView from '../CustomsDocsView.vue';
import { commonStubs, ElTableStub } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

const mockRoute: any = { query: {} };
vi.mock('vue-router', () => ({ useRoute: () => mockRoute, useRouter: () => ({ push: vi.fn() }) }));
const mockOrderGet = vi.fn();
vi.mock('@/api/order', () => ({ orderApi: { get: (...a: any[]) => mockOrderGet(...a), list: vi.fn().mockResolvedValue({ data: [] }) } }));
const mockCustomerGet = vi.fn();
const mockDocHeader = vi.fn();
vi.mock('@/api/customer', () => ({ customerApi: { get: (...a: any[]) => mockCustomerGet(...a), docHeader: (...a: any[]) => mockDocHeader(...a) } }));
const mockDocList = vi.fn();
const mockDocCreate = vi.fn();
const mockDocRemove = vi.fn();
vi.mock('@/api/customsDoc', () => ({ customsDocApi: { list: (...a: any[]) => mockDocList(...a), create: (...a: any[]) => mockDocCreate(...a), remove: (...a: any[]) => mockDocRemove(...a), get: vi.fn() } }));
const mockUpload = vi.fn();
vi.mock('@/api/upload', () => ({ uploadApi: { upload: (...a: any[]) => mockUpload(...a) }, uploadErrMsg: (_e: any, f: string) => f }));
const mockErr = vi.fn();
vi.mock('@/api', () => ({ errToast: (...a: any[]) => mockErr(...a) }));
const mockSigned = vi.fn(async (u: string) => `${u}&t=tok`);
vi.mock('@/utils/secureFile', () => ({ signedUrl: (u: string) => mockSigned(u), openFile: vi.fn() }));
const mockDownload = vi.fn();
vi.mock('@/utils/docExcel', async (orig) => ({ ...(await orig<typeof import('@/utils/docExcel')>()), downloadBlob: (...a: any[]) => mockDownload(...a) }));

/** 现做一份客人 PO（含 A1、B2 两款） */
async function poBuffer() {
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('6800170001');
  ws.addRow(['定单号', '款号', '款名', '颜色', '材质', '性别', 'HS CODE', '尺码', '数量', '单价', '总金额', '条码']);
  ws.addRow(['6800170001', 'A1', 'JACKET', 'BLACK', '100% POLYESTER', 'MEN', '6201', 'S', 120, 12.5, 1500, '1234567890123']);
  ws.addRow(['6800170001', 'A1', 'JACKET', 'BLACK', '100% POLYESTER', 'MEN', '6201', 'M', 240, 12.5, 3000, '1234567890124']);
  ws.addRow(['6800170001', 'B2', 'PANTS', 'NAVY', '100% COTTON', 'MEN', '6203', 'L', 90, 8, 720, '1234567890125']);
  return wb.xlsx.writeBuffer();
}
const PO_URL = '/api/v1/uploads/file?p=private%2F2026%2F10%2Fpo.xlsx';
const order = (over: any = {}) => ({
  id: '32', order_no: 'SO-32', style_no: 'A1', style_name: 'JACKET', unit_price: '12.5', customer_id: '21', buyer_id: '22', att_po: PO_URL,
  matrix: { matrix_data: { pos: [{ po_no: '6800170001' }], rows: [{ style_no: 'A1', color: 'BLACK', size: 'S', qtys: [120] }, { style_no: 'A1', color: 'BLACK', size: 'M', qtys: [240] }] } },
  ...over,
});
const CUSTOMERS: Record<string, any> = {
  21: { name: 'BDS', legal_name: 'BDS TRADE LIMITED', legal_address: 'QUARRY BAY, HONG KONG' },
  22: { name: 'SV', legal_name: 'SPORT VISION D.O.O.', consignee: 'SPORT VISION D.O.O. SERBIA' },
};

function mountAs(role: UserRole, token = 'h.eyJzdWIiOjN9.s') {
  const pinia = createPinia(); setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: token, role, real_name: '测试' });
  // 页面装表后会在下一帧调 el-table 的 toggleRowSelection 回填勾选；通用 stub 没这个方法，这里补一个空的
  const ElTable = { ...ElTableStub, methods: { toggleRowSelection() {} } };
  return mount(CustomsDocsView, { global: { plugins: [pinia, ElementPlus], stubs: { ...commonStubs, ElTable } } });
}

let fetchMock: any;
beforeEach(async () => {
  vi.clearAllMocks();
  mockRoute.query = {};
  mockDocList.mockResolvedValue({ data: [], total: 0 });
  mockDocCreate.mockResolvedValue({ data: { id: 5 } });
  mockCustomerGet.mockImplementation(async (id: number) => ({ data: CUSTOMERS[id] }));
  mockDocHeader.mockImplementation(async (id: number) => ({ data: CUSTOMERS[id] }));
  mockUpload.mockImplementation(async (f: File) => ({ data: { url: `/api/v1/uploads/file?p=private%2F${encodeURIComponent(f.name)}` } }));
  const buf = await poBuffer();
  fetchMock = vi.fn(async () => ({ arrayBuffer: async () => buf }));
  vi.stubGlobal('fetch', fetchMock);
});

describe('#76 D 从订单读取', () => {
  it('订单挂了 PO 原件：读原件、只留本单的款（B2 计入跳过）；抬头按客户带出（开票给中间商，收货人取最终买家）', async () => {
    mockOrderGet.mockResolvedValue({ data: order() });
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    w.vm.$.setupState.orderIds = [32];
    await w.vm.loadFromOrders();
    await flushPromises();
    expect(mockSigned).toHaveBeenCalledWith(PO_URL);
    const scans = w.vm.$.setupState.scans;
    expect(scans).toHaveLength(1);
    expect(scans[0].lines.map((l: any) => [l.style, l.size, l.qty, l.hsCode, l.barcode])).toEqual([
      ['A1', 'S', 120, '6201', '1234567890123'], ['A1', 'M', 240, '6201', '1234567890124'],
    ]);
    expect(scans[0].skipped.find((k: any) => k.reason === '不是所选订单的款号')).toMatchObject({ count: 1, samples: ['款号 B2'] });
    // 船务走「单据抬头」接口（老板 10-08：船务可以看，不受机密授权限制），不走客户详情
    expect(mockDocHeader).toHaveBeenCalledWith(21, { silent: true });
    expect(mockDocHeader).toHaveBeenCalledWith(22, { silent: true });
    expect(mockCustomerGet).not.toHaveBeenCalled();
    const st = w.vm.$.setupState;
    expect(st.invHead.issuedTo).toBe('BDS TRADE LIMITED');
    expect(st.plHead.issuedTo).toBe('BDS TRADE LIMITED  QUARRY BAY, HONG KONG');
    expect(st.common.consignee).toBe('SPORT VISION D.O.O. SERBIA');
    expect(st.source.orders).toEqual([{ id: 32, order_no: 'SO-32' }]);
    expect(st.source.customerId).toBe(21);
    expect(st.orderNote).toContain('开票给 BDS TRADE LIMITED');
    expect(st.orderNote).not.toContain('未授权');
  });

  it('没挂原件：用尺码表（说清楚材质/HS/条码要补）；两张订单挂同一份原件只读一次；客户不同要提示', async () => {
    mockOrderGet.mockImplementation(async (id: number) => ({ data: id === 8
      ? order({ id: '8', order_no: 'SO-8', att_po: null, customer_id: '30' })
      : order({ id: String(id), order_no: `SO-${id}` }) }));
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    w.vm.$.setupState.orderIds = [32, 33, 8];
    await w.vm.loadFromOrders();
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const names = w.vm.$.setupState.scans.map((x: any) => x.name);
    expect(names).toEqual(['SO-32｜6800170001', '订单 SO-8（尺码表）']);
    const note = w.vm.$.setupState.orderNote;
    expect(note).toContain('订单 SO-8 没挂 PO 原件，用的是尺码表');
    expect(note).toContain('不是同一家客户');
    expect(w.vm.$.setupState.source.customerId).toBeNull();
  });

  it('原件读不出来：改用尺码表并说一声；客户看不到（机密）就不带抬头', async () => {
    mockOrderGet.mockResolvedValue({ data: order() });
    fetchMock.mockResolvedValueOnce({ arrayBuffer: async () => new ArrayBuffer(8) });
    mockDocHeader.mockRejectedValue(new Error('404'));
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    const before = w.vm.$.setupState.invHead.issuedTo;
    w.vm.$.setupState.orderIds = [32];
    await w.vm.loadFromOrders();
    await flushPromises();
    expect(w.vm.$.setupState.scans[0].name).toBe('订单 SO-32（尺码表）');
    expect(w.vm.$.setupState.orderNote).toContain('PO 原件读不出来');
    expect(w.vm.$.setupState.invHead.issuedTo).toBe(before);
    expect(w.vm.$.setupState.orderNote).toContain('客户资料未授权查看，抬头没有带出');
  });
});

describe('#76 D 从订单读取 · 续', () => {
  it('PO 原件里没有本单的款：改用尺码表并说一声', async () => {
    mockOrderGet.mockResolvedValue({ data: order({ style_no: 'Z9', matrix: { matrix_data: { pos: [{ po_no: 'P9' }], rows: [{ style_no: 'Z9', color: 'RED', size: 'S', qtys: [5] }] } } }) });
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    w.vm.$.setupState.orderIds = [32];
    await w.vm.loadFromOrders();
    await flushPromises();
    expect(w.vm.$.setupState.scans.map((x: any) => x.name)).toEqual(['订单 SO-32（尺码表）']);
    expect(w.vm.$.setupState.orderNote).toContain('PO 原件里没有本单的款，改用尺码表');
  });

  it('改了列映射重算后，仍只留本单的款号', async () => {
    mockOrderGet.mockResolvedValue({ data: order() });
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    w.vm.$.setupState.orderIds = [32];
    await w.vm.loadFromOrders();
    await flushPromises();
    const sc = w.vm.$.setupState.scans[0];
    w.vm.openSheet(sc);
    w.vm.reparse();
    expect(w.vm.$.setupState.scans[0].lines.map((l: any) => l.style)).toEqual(['A1', 'A1']);
  });

  it('从订单读过后又上传了 PO 文件：来源订单、客户清掉，存档不再挂那些订单', async () => {
    mockOrderGet.mockResolvedValue({ data: order() });
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    w.vm.$.setupState.orderIds = [32];
    await w.vm.loadFromOrders();
    await flushPromises();
    expect(w.vm.$.setupState.source.orders).toHaveLength(1);
    const buf = await poBuffer();
    await w.vm.onPick({ raw: { name: 'PO.xlsx', arrayBuffer: async () => buf } });
    await flushPromises();
    expect(w.vm.$.setupState.source.orders).toEqual([]);
    expect(w.vm.$.setupState.source.customerId).toBeNull();
    expect(w.vm.$.setupState.orderNote).toBe('');
  });
});

describe('#76 D 抬头接口按角色', () => {
  it('业务：照旧走客户详情（按机密授权），不走单据抬头接口', async () => {
    mockOrderGet.mockResolvedValue({ data: order() });
    const w: any = mountAs(UserRole.BUSINESS);
    await flushPromises();
    w.vm.$.setupState.orderIds = [32];
    await w.vm.loadFromOrders();
    await flushPromises();
    expect(mockCustomerGet).toHaveBeenCalledWith(21, { silent: true });
    expect(mockDocHeader).not.toHaveBeenCalled();
    expect(w.vm.$.setupState.invHead.issuedTo).toBe('BDS TRADE LIMITED');
  });
});

describe('#76 D 生成并存档', () => {
  it('三份都下载、都按敏感附件上传，记一条存档（订单、客户、件数、PO 号、参数快照）', async () => {
    mockOrderGet.mockResolvedValue({ data: order() });
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    w.vm.$.setupState.orderIds = [32];
    await w.vm.loadFromOrders();
    await flushPromises();
    w.vm.$.setupState.picked = w.vm.$.setupState.scans; // 表格勾选在 stub 里不回填，直接给
    await flushPromises();
    await w.vm.archiveAll();
    await flushPromises();
    expect(mockDownload).toHaveBeenCalledTimes(3);
    expect(mockUpload).toHaveBeenCalledTimes(3);
    expect(mockUpload.mock.calls.every((c: any[]) => c[1]?.sensitive === true)).toBe(true);
    const dto = mockDocCreate.mock.calls[0][0];
    expect(dto).toMatchObject({ order_ids: [32], customer_id: 21, total_qty: 360, po_nos: '6800170001', title: '6800170001' });
    expect(dto.packing_url).toContain('PL-6800170001.xlsx');
    expect(dto.invoice_url).toContain('INV-6800170001.xlsx');
    expect(dto.loading_url).toContain('LOADING%20PLAN-6800170001.xlsx');
    expect(dto.snapshot.common.consignee).toBe('SPORT VISION D.O.O. SERBIA');
    expect(dto.snapshot.pack).not.toHaveProperty('specByStyle');
    expect(mockDocList).toHaveBeenCalledTimes(2); // 进页面一次，存完刷新一次
  });

  it('上传失败：不记存档，给出原因', async () => {
    mockOrderGet.mockResolvedValue({ data: order() });
    mockUpload.mockRejectedValueOnce(new Error('413'));
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    w.vm.$.setupState.orderIds = [32];
    await w.vm.loadFromOrders();
    w.vm.$.setupState.picked = w.vm.$.setupState.scans;
    await flushPromises();
    await w.vm.archiveAll();
    expect(mockDocCreate).not.toHaveBeenCalled();
    expect(mockErr).toHaveBeenCalledWith('存档失败');
  });
});

describe('#76 D 存档列表', () => {
  const rows = [
    { id: 1, title: 'INV-1', created_by: '3', orders: [{ id: 32, order_no: 'SO-32' }], total_qty: 360, packing_url: 'p', invoice_url: 'i', loading_url: 'l' },
    { id: 2, title: 'INV-2', created_by: '4', orders: [], total_qty: 10, invoice_url: 'i' },
  ];
  it('从订单页点过来（?order_id=）：只看这张订单的存档，并预先选上这张订单', async () => {
    mockRoute.query = { order_id: '32' };
    mockOrderGet.mockResolvedValue({ data: order() });
    mockDocList.mockResolvedValue({ data: rows, total: 2 });
    const w: any = mountAs(UserRole.SHIPPING);
    await flushPromises();
    expect(mockDocList).toHaveBeenCalledWith({ page: 1, size: 10, order_id: 32 });
    expect(w.vm.$.setupState.orderIds).toEqual([32]);
    expect(w.text()).toContain('只看订单 SO-32');
    w.vm.clearArchiveFilter();
    await flushPromises();
    expect(mockDocList).toHaveBeenLastCalledWith({ page: 1, size: 10, order_id: undefined });
  });

  it('删除按钮：自己存的才有（管理员都有）；删完刷新', async () => {
    mockDocList.mockResolvedValue({ data: rows, total: 2 });
    const w: any = mountAs(UserRole.SHIPPING); // token 里 sub = 3
    await flushPromises();
    expect(w.vm.canDeleteDoc(rows[0])).toBe(true);
    expect(w.vm.canDeleteDoc(rows[1])).toBe(false);
    const admin: any = mountAs(UserRole.SUPERVISOR, 'h.eyJzdWIiOjl9.s');
    await flushPromises();
    expect(admin.vm.canDeleteDoc(rows[1])).toBe(true);
    mockDocRemove.mockResolvedValue({});
    await w.vm.removeDoc(1);
    expect(mockDocRemove).toHaveBeenCalledWith(1);
  });
});
