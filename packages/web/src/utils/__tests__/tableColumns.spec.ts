import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { useTableColumns } from '../tableColumns';
import TableColumnConfig from '@/components/TableColumnConfig.vue';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('useTableColumns & TableColumnConfig', () => {
  it('按账号保存隐藏列，支持默认隐藏、全部显示与恢复默认，切换账号互不覆盖', async () => {
    const uid = ref<number | null>(10);
    const showExtra = ref(true);
    const onLayout = vi.fn();
    const state = useTableColumns(
      'sample.materials',
      [
        { key: 'composition', label: '成份' },
        { key: 'arrangeDate', label: '安排日期', defaultHidden: true },
        { key: 'zipperLength', label: '拉链长度', defaultHidden: true },
        { key: 'purchase', label: '采购', when: () => showExtra.value },
      ],
      () => uid.value,
      onLayout,
    );

    expect(state.hiddenCount.value).toBe(2);
    expect(state.isVisible('composition')).toBe(true);
    expect(state.isVisible('arrangeDate')).toBe(false);
    expect(state.isVisible('zipperLength')).toBe(false);

    state.toggle('arrangeDate');
    state.toggle('purchase');
    expect(state.isVisible('arrangeDate')).toBe(true);
    expect(state.isVisible('purchase')).toBe(false);
    expect(state.hiddenCount.value).toBe(2);
    expect(onLayout).toHaveBeenCalledTimes(2);

    // 条件隐藏列不计入 hiddenCount
    showExtra.value = false;
    expect(state.hiddenCount.value).toBe(1);
    showExtra.value = true;

    // 切换账号：新账号读取默认配置，不污染原账号
    uid.value = 20;
    await nextTick();
    expect(state.isVisible('arrangeDate')).toBe(false);
    expect(state.isVisible('purchase')).toBe(true);
    state.showAll();
    expect(state.hiddenCount.value).toBe(0);

    // 切回原账号：恢复原偏好
    uid.value = 10;
    await nextTick();
    expect(state.isVisible('arrangeDate')).toBe(true);
    expect(state.isVisible('purchase')).toBe(false);

    // 恢复默认
    state.restoreDefault();
    expect(state.isVisible('arrangeDate')).toBe(false);
    expect(state.isVisible('zipperLength')).toBe(false);
    expect(state.isVisible('purchase')).toBe(true);
  });

  it('TableColumnConfig 渲染按钮徽章并可勾选切换显示列', async () => {
    const state = useTableColumns(
      'test.panel',
      [
        { key: 'a', label: '成份' },
        { key: 'b', label: '安排日期', defaultHidden: true },
      ],
      () => 1,
    );
    const w = mount(TableColumnConfig, {
      props: { state },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    try {
      expect(w.get('.table-cols-trigger').text()).toContain('列设置');
      expect(w.get('.table-cols-badge').text()).toBe('隐藏 1');
      await w.get('.table-cols-trigger').trigger('click');
      await vi.waitFor(() => expect(w.find('.table-cols-grid').exists()).toBe(true));
      const items = w.findAll('.table-cols-item');
      expect(items.map((x) => x.text())).toEqual(['成份', '安排日期']);
      await items[1].get('input').setValue(true);
      await nextTick();
      expect(state.isVisible('b')).toBe(true);
      expect(w.find('.table-cols-badge').exists()).toBe(false);
    } finally {
      w.unmount();
    }
  });
});
