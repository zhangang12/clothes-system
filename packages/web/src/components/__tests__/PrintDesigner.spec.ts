import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import PrintDesigner from '../PrintDesigner.vue';
import { commonStubs } from '@/test-utils/el-stubs';
import { loadLayout, saveLayout } from '@/utils/printLayout';
import { DEFAULT_SAMPLE_LAYOUT } from '@/utils/samplePrint';

describe('PrintDesigner（免手输列宽、页边距与按内容自适应）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  const sample = {
    sample_no: 'S-2026-001',
    garment_remark: '肩缝做无缝压胶工艺',
    materials: [
      { item_name: '麂皮底PU 420gsm-米白', part: '前拼，后片下截，袖拼', colors: '', qty: 2 },
      { item_name: '8#金属挂镀哑银拉链开尾-双拉头', part: '前中', colors: '', qty: 1 },
    ],
  };

  function mountDesigner() {
    return mount(PrintDesigner, {
      props: { docKey: 'sample' },
      global: {
        plugins: [ElementPlus],
        stubs: { ...commonStubs },
      },
    });
  }

  it('首次打开默认启用按内容自适应 + 10mm 页边距，且不再出现逐列数字输入框', async () => {
    const w: any = mountDesigner();
    w.vm.open(sample);
    w.vm.$.setupState.reload();
    vi.advanceTimersByTime(100);
    await flushPromises();

    const st = w.vm.$.setupState;
    expect(st.layout.autoFitCols).toBe(true);
    expect(st.marginMm).toBe(10);
    expect(w.findAll('.el-input-number')).toHaveLength(0);
    expect(w.text()).toContain('页边距');
    expect(w.text()).toContain('按内容自适应');
    expect(st.html).toContain('margin: 10mm');
  });

  it('切换页边距预设即时更新预览样式；手调列宽后可一键恢复按内容自适应', async () => {
    saveLayout('sample', { ...DEFAULT_SAMPLE_LAYOUT, autoFitCols: false, marginMm: 14, colWidths: { part: 120 } });
    const w: any = mountDesigner();
    w.vm.open(sample);
    w.vm.$.setupState.reload();
    vi.advanceTimersByTime(100);
    await flushPromises();

    const st = w.vm.$.setupState;
    expect(st.isAutoFit).toBe(false);
    expect(st.marginMm).toBe(14);

    st.applyMarginPreset(6);
    vi.advanceTimersByTime(100);
    await flushPromises();
    expect(st.marginMm).toBe(6);
    expect(st.html).toContain('margin: 6mm');

    st.applyAutoFit();
    vi.advanceTimersByTime(100);
    await flushPromises();
    expect(st.isAutoFit).toBe(true);
    expect(st.layout.colWidths).toEqual({});
  });

  it('确认保存并打印时持久化排版（含照片高度），并清掉打印工具栏中陈旧的方向/页边距/图高覆盖（保留缩放）', async () => {
    localStorage.setItem('i9.printToolbar.sample', JSON.stringify({
      zoom: 85, orientation: 'landscape', margin: 'loose', image: 'compact',
    }));
    const w: any = mountDesigner();
    w.vm.open(sample);
    w.vm.$.setupState.reload();
    w.vm.$.setupState.applyMarginPreset(6);
    w.vm.$.setupState.applyPhotoPreset(260);
    w.vm.$.setupState.confirm();
    await flushPromises();

    const saved = loadLayout('sample', DEFAULT_SAMPLE_LAYOUT);
    expect(saved.marginMm).toBe(6);
    expect(saved.photoHeight).toBe(260);
    expect(saved.autoFitCols).toBe(true);
    const tb = JSON.parse(localStorage.getItem('i9.printToolbar.sample')!);
    expect(tb.zoom).toBe(85);
    expect(tb.image).toBeUndefined();
    expect(tb.orientation).toBeUndefined();
    expect(tb.margin).toBeUndefined();
    expect(w.emitted('print')).toHaveLength(1);
  });
});
