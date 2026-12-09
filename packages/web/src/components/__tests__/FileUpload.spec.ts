import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ElementPlus, { ElMessage } from 'element-plus';

const mockPost = vi.fn();
const mockToast = vi.fn();
// @/api/upload 用真的（上传前查大小、错误转人话都在里面）；它依赖的 http 与 errToast 打桩
vi.mock('@/api', () => ({ http: { post: (...a: any[]) => mockPost(...a) }, errToast: (m: string) => mockToast(m) }));
const mockSigned = vi.fn((u: string) => Promise.resolve(u));
vi.mock('@/utils/secureFile', () => ({
  signedUrl: (u: string) => mockSigned(u),
  openFile: vi.fn(),
  isPrivateFile: () => false,
}));
vi.mock('@/utils/sheetPreview', () => ({ parseXlsx: vi.fn(), isXlsxName: () => false, isLegacyXlsName: () => false }));
vi.mock('@/utils/imageCompress', () => ({ compressImage: async (f: File) => f }));

import FileUpload from '../FileUpload.vue';
import { UPLOAD_413_MSG } from '@i9/types';

/**
 * #136（2026-09-14 Helen：「上传了 PDF 资料，传错的怎么删除」）。
 * element-plus 的文本列表只在鼠标悬停时把 ✓ 换成 ✕，没悬停过的人找不到删除。
 * 列表型上传框现在每行常驻一个「删除」。
 */
const A = '/api/v1/uploads/file?p=misc%2F2026%2F09%2Fa.pdf';
const B = '/api/v1/uploads/file?p=misc%2F2026%2F09%2Fb.pdf';

// 【必须逐个卸载】组件把自己的 onPaste 挂进模块级 pasteStack（document 上只有一个监听，
// 由栈「后挂载优先 + 满了让给下一个」派发）。用例里不卸载，上一条用例的上传框还在栈里，
// 会把下一条用例的粘贴接走——B141 那条就是这么假绿的。
const mounted: any[] = [];
function mountFU(props: Record<string, unknown>) {
  const w = mount(FileUpload, { props, global: { plugins: [ElementPlus] } });
  mounted.push(w);
  return w;
}
async function mountUpload(props: Record<string, unknown>) {
  const w = mountFU(props);
  await flushPromises();
  return w;
}
const delButtons = (w: any) => w.findAll('button').filter((b: any) => b.text() === '删除');

beforeEach(() => {
  vi.clearAllMocks();
  mockSigned.mockImplementation((u: string) => Promise.resolve(u));
  vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any));
  vi.spyOn(ElMessage, 'success').mockImplementation(() => ({ id: '' } as any));
  vi.spyOn(ElMessage, 'error').mockImplementation(() => ({ id: '' } as any));
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
});

describe('FileUpload 列表型：删除常驻可见', () => {
  it('每个已传文件一行一个「删除」，点了只去掉那一个', async () => {
    const w = await mountUpload({ modelValue: `${A},${B}`, multiple: true, listType: 'text', accept: '*' });
    expect(w.text()).toContain('a.pdf');
    expect(w.text()).toContain('b.pdf');
    const dels = delButtons(w);
    expect(dels.length).toBe(2);
    await dels[0].trigger('click');
    expect(w.emitted('update:modelValue')?.at(-1)).toEqual([B]);
  });

  it('只读（disabled）时不给删除', async () => {
    const w = await mountUpload({ modelValue: A, listType: 'text', disabled: true });
    expect(w.text()).toContain('a.pdf');
    expect(delButtons(w).length).toBe(0);
    expect(w.find('input[type="file"]').exists()).toBe(false);
    await w.get('button[aria-label="预览 a.pdf"]').trigger('click');
    await flushPromises();
    expect(mockSigned).toHaveBeenCalledWith(A);
    expect(w.emitted('update:modelValue')).toBeUndefined();
  });

  it('picture-card 仍用 element-plus 默认的缩略图渲染，不套文字行', async () => {
    const w = await mountUpload({ modelValue: A, listType: 'picture-card' });
    expect(delButtons(w).length).toBe(0);
    expect(w.find('.fu-item').exists()).toBe(false);
  });
});

describe('FileUpload 附件列表重建与粘贴（B140 / B141）', () => {
  it('B140 连续增删附件时，先发的慢签名不能把新列表盖回去', async () => {
    const slow = new Map<string, (v: string) => void>();
    mockSigned.mockImplementation((u: string) => (u === A
      ? new Promise<string>((res) => slow.set(u, res))
      : Promise.resolve(u)));

    const w = mountFU({ modelValue: A, multiple: true, listType: 'text', accept: '*' });
    await flushPromises();
    // 第一批（含慢的 A）还没回来，用户已经把 A 删掉、只剩 B
    await w.setProps({ modelValue: B });
    await flushPromises();
    expect(w.text()).toContain('b.pdf');

    slow.get(A)?.(A); // 慢的第一批这时才回来
    await flushPromises();
    expect(w.text()).toContain('b.pdf');
    expect(w.text()).not.toContain('a.pdf'); // 没被旧结果盖回来
  });

  it('B141 上传框已满时粘贴文件会说一声，不再静默吞掉', async () => {
    const w = mountFU({ modelValue: A, multiple: false, listType: 'text', accept: '*' });
    await flushPromises();

    const file = new File(['x'], 'p.png', { type: 'image/png' });
    const e: any = new Event('paste');
    e.clipboardData = { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] };
    document.dispatchEvent(e);
    await flushPromises();

    expect(ElMessage.warning).toHaveBeenCalledWith(expect.stringContaining('已满'));
  });

  it('B141 没满时照常接管粘贴，不弹「已满」', async () => {
    mockPost.mockResolvedValue({ data: { url: '/api/v1/uploads/file?p=misc%2Fnew.png' } });
    const w = mountFU({ modelValue: '', multiple: true, limit: 3, listType: 'text', accept: '*' });
    await flushPromises();

    const file = new File(['x'], 'p.png', { type: 'image/png' });
    const e: any = new Event('paste');
    e.clipboardData = { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] };
    document.dispatchEvent(e);
    await flushPromises();

    expect(ElMessage.warning).not.toHaveBeenCalledWith(expect.stringContaining('已满'));
    expect(mockPost).toHaveBeenCalled();
  });

  it('B141 粘贴纯文本一律不拦（输入框里的 Ctrl+V 不受影响）', async () => {
    const w = mountFU({ modelValue: A, multiple: false, listType: 'text', accept: '*' });
    await flushPromises();

    const e: any = new Event('paste');
    e.clipboardData = { items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }] };
    document.dispatchEvent(e);
    await flushPromises();

    expect(ElMessage.warning).not.toHaveBeenCalled();
  });
});

/**
 * #164（2026-09-30 Helen：「订单管理里不能上传PDF附件」）。
 * ① 真因是 PDF 超过当时 20MB 的上限被拒（10-01 提到 100MB），页面只说「上传失败」；② 订单附件是 picture-card，传上去的 Excel/PDF 画成一张破图。
 */
const XLSX = '/api/v1/uploads/file?p=misc%2F2026%2F09%2F042ac095.xlsx';
const PNG = '/api/v1/uploads/file?p=misc%2F2026%2F09%2Fc.png';
const pasteFile = (file: File) => {
  const e: any = new Event('paste');
  e.clipboardData = { items: [{ kind: 'file', type: file.type, getAsFile: () => file }] };
  document.dispatchEvent(e);
};
const bigFile = (name: string, mb: number) => {
  const f = new File(['x'], name, { type: 'application/pdf' });
  Object.defineProperty(f, 'size', { value: mb * 1024 * 1024 });
  return f;
};

describe('FileUpload 非图片缩略图与大小上限（#164）', () => {
  it('picture-card 里的 PDF / Excel 画成文件类型图，不拿原地址当图片（不再是破图）', async () => {
    const w = await mountUpload({ modelValue: `${A},${XLSX},${PNG}`, multiple: true, listType: 'picture-card' });
    const srcs = w.findAll('img').map((i: any) => i.attributes('src'));
    expect(srcs.length).toBe(3);
    expect(decodeURIComponent(srcs[0])).toMatch(/^data:image\/svg\+xml.*PDF/);
    expect(decodeURIComponent(srcs[1])).toMatch(/^data:image\/svg\+xml.*Excel/);
    expect(srcs[2]).toBe(PNG); // 图片照旧显示本图
    // 只给图片取签名；PDF/Excel 点开时 onPreview 再按原始地址取
    expect(mockSigned).toHaveBeenCalledTimes(1);
    expect(mockSigned).toHaveBeenCalledWith(PNG);
  });

  it('删除 PDF 时按原始地址删，不受显示用的类型图影响', async () => {
    const w = await mountUpload({ modelValue: `${A},${PNG}`, multiple: true, listType: 'text', accept: '*' });
    await delButtons(w)[0].trigger('click');
    expect(w.emitted('update:modelValue')?.at(-1)).toEqual([PNG]);
  });

  it('超过上限（100MB）：不发请求，提示里写清文件名、大小和上限', async () => {
    mountFU({ modelValue: '', multiple: true, listType: 'picture-card', accept: '*' });
    await flushPromises();
    pasteFile(bigFile('大货纸板.pdf', 131.6));
    await flushPromises();
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledTimes(1);
    const msg = mockToast.mock.calls[0][0];
    expect(msg).toContain('大货纸板.pdf');
    expect(msg).toContain('131.6 MB');
    expect(msg).toContain('100 MB');
  });

  it('服务器回 413：提示「文件超过上限」，不是「上传失败」', async () => {
    mockPost.mockRejectedValue({ response: { status: 413, data: '<html>413</html>' } });
    mountFU({ modelValue: '', multiple: true, listType: 'picture-card', accept: '*' });
    await flushPromises();
    pasteFile(new File(['x'], 'a.pdf', { type: 'application/pdf' }));
    await flushPromises();
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith(UPLOAD_413_MSG);
  });

  it('上传框下方写明单个文件上限', async () => {
    const w = await mountUpload({ modelValue: '', listType: 'picture-card' });
    expect(w.find('.fu-hint').text()).toContain('100 MB');
  });
});

describe('附件上传状态', () => {
  it('粘贴上传显示文件名，失败后保留原因，重新选文件后只提交一次', async () => {
    let rejectUpload!: (reason: unknown) => void;
    mockPost.mockImplementationOnce(() => new Promise((_, reject) => { rejectUpload = reject; }));
    const w = await mountUpload({ modelValue: A, multiple: true, listType: 'text', sensitive: true });
    const file = new File(['pdf'], '水单.pdf', { type: 'application/pdf' });
    pasteFile(file);
    await flushPromises();
    expect(w.get('.fu-progress').text()).toContain('正在上传 水单.pdf');
    rejectUpload({ response: { data: { msg: '服务暂时不可用' } } });
    await flushPromises();
    expect(w.get('.fu-failure').text()).toContain('水单.pdf · 服务暂时不可用');
    expect(w.find('.fu-progress').exists()).toBe(false);
    expect(w.emitted('update:modelValue')).toBeUndefined();

    const input = w.get('input[type="file"]');
    const select = vi.spyOn(input.element as HTMLInputElement, 'click').mockImplementation(() => {});
    await w.get('.fu-failure button').trigger('click');
    expect(select).toHaveBeenCalledOnce();
    expect(mockPost).toHaveBeenCalledTimes(1);
    mockPost.mockResolvedValueOnce({ data: { url: B } });
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
    await input.trigger('change');
    await flushPromises();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPost.mock.calls[1][0]).toBe('/uploads?sensitive=1');
    expect(w.emitted('update:modelValue')).toEqual([[`${A},${B}`]]);
    expect(w.find('.fu-failure').exists()).toBe(false);
  });

  it('同批拖入的文件同时返回时均保留，正在上传的文件计入上限', async () => {
    const resolveUploads: Array<(response: unknown) => void> = [];
    mockPost.mockImplementation(() => new Promise(resolve => { resolveUploads.push(resolve); }));
    const w = await mountUpload({ modelValue: '', multiple: true, limit: 2, listType: 'text' });
    const first = new File(['1'], 'first.pdf');
    const second = new File(['2'], 'second.pdf');
    await w.get('.fu-wrap').trigger('drop', { dataTransfer: { files: [first, second] } });
    await flushPromises();
    pasteFile(new File(['3'], 'third.pdf'));
    await flushPromises();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(ElMessage.warning).toHaveBeenCalledWith(expect.stringContaining('已满'));
    resolveUploads[0]({ data: { url: A } });
    resolveUploads[1]({ data: { url: B } });
    await flushPromises();
    expect(w.emitted('update:modelValue')?.at(-1)).toEqual([`${A},${B}`]);
  });

  it('一张缩略图未取得签名时仍可查看其余附件，可在预览时重新取签名', async () => {
    mockSigned.mockRejectedValueOnce(new Error('暂时无法取签名'));
    const w = await mountUpload({ modelValue: `${PNG},${A}`, multiple: true, disabled: true });
    expect(w.findAll('button.fu-preview')).toHaveLength(2);
    await w.get('button[aria-label="预览 c.png"]').trigger('click');
    await flushPromises();
    expect(mockSigned).toHaveBeenCalledTimes(2);
    expect(w.emitted('update:modelValue')).toBeUndefined();
  });
});

/** #214（2026-12-08 qiao）：上传成功要把原始 File 抛给调用方，用于再调 POST /payments/ocr-slip 预填水单信息 */
describe('FileUpload fileUploaded 事件（水单 OCR 取原件）', () => {
  it('上传成功后抛出实际入库的 File / url / 识别结果；没监听的上传框不受影响', async () => {
    mockPost.mockResolvedValue({ data: { url: B, recognition: { amount: 3000 } } });
    const w = mountFU({ modelValue: '', listType: 'text', accept: 'image/*,.pdf', recognizePaymentReceipt: true });
    await flushPromises();
    const file = new File(['x'], 'slip.png', { type: 'image/png' });
    pasteFile(file);
    await flushPromises();

    const emitted = w.emitted('fileUploaded');
    expect(emitted).toHaveLength(1);
    const payload = emitted![0][0] as { file: File; url: string; recognition?: unknown };
    expect(payload.file).toBeInstanceOf(File);
    expect(payload.file.name).toBe('slip.png');
    expect(payload.url).toBe(B);
    expect(payload.recognition).toEqual({ amount: 3000 });
    expect(w.emitted('receiptRead')?.[0][0]).toMatchObject({ url: B, amount: 3000 });
  });

  it('上传失败不抛 fileUploaded（调用方不会被失败件再触发一次 OCR）', async () => {
    mockPost.mockRejectedValueOnce({ response: { data: { msg: '服务暂时不可用' } } });
    const w = mountFU({ modelValue: '', listType: 'text', accept: 'image/*,.pdf' });
    await flushPromises();
    pasteFile(new File(['x'], 'bad.png', { type: 'image/png' }));
    await flushPromises();
    expect(w.emitted('fileUploaded')).toBeUndefined();
  });
});

