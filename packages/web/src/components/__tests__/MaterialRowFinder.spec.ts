import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, watch } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import MaterialRowFinder from '../MaterialRowFinder.vue';

const Dialog = defineComponent({
  props: { modelValue: Boolean }, emits: ['opened', 'closed', 'update:modelValue'],
  setup(props, { emit }) {
    watch(() => props.modelValue, open => emit(open ? 'opened' : 'closed'), { flush: 'post' });
  },
  template: '<div v-if="modelValue" role="dialog"><slot /></div>',
});

function fixture() {
  const rows = [{ itemName: '拉链', part: '门襟' }, { itemName: '拉链', part: '左袋 AA' }, { itemName: '面料', part: '领部' }];
  const root = document.createElement('div');
  root.innerHTML = '<table class="el-table__body"><tbody><tr class="el-table__row"><td><input type="checkbox" checked></td></tr>'
    + '<tr><td><table><tbody><tr class="el-table__row"><td>拆分预览</td></tr></tbody></table></td></tr>'
    + '<tr class="el-table__row"><td><input value="正在编辑"></td></tr><tr class="el-table__row"></tr></tbody></table>';
  document.body.append(root);
  const target = root.querySelectorAll<HTMLTableRowElement>('table.el-table__body > tbody > .el-table__row')[1];
  const scroll = vi.fn();
  target.scrollIntoView = scroll;
  const wrapper = mount(MaterialRowFinder, { props: { rows, nameKey: 'itemName', detailKey: 'part', table: { $el: root }, placeholder: '搜索品名或部位' },
    attachTo: document.body, global: { stubs: { ElDialog: Dialog, ElIcon: true } } });
  return { rows, target, root, scroll, wrapper, clean() { wrapper.unmount(); root.remove(); } };
}

describe('明细行查找', () => {
  it('支持品名和部位匹配，中文输入法回车保留候选；确认后定位原行，保留选中和编辑值', async () => {
    const f = fixture();
    try {
      await f.wrapper.get('.finder-trigger').trigger('click');
      const search = f.wrapper.get('input[type=search]');
      expect(document.activeElement).toBe(search.element);
      await search.setValue('拉链');
      expect(f.wrapper.findAll('li')).toHaveLength(2);
      await search.setValue(' aa ');
      expect(f.wrapper.get('li').text()).toContain('第 2 行');
      search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
      await flushPromises();
      expect(f.wrapper.find('[role=dialog]').exists()).toBe(true);
      expect(f.scroll).not.toHaveBeenCalled();
      await search.trigger('keydown', { key: 'Enter' });
      await flushPromises();
      expect(f.wrapper.find('[role=dialog]').exists()).toBe(false);
      expect(f.scroll).toHaveBeenCalledOnce();
      expect(f.target.classList.contains('material-row-located')).toBe(true);
      expect(document.activeElement).toBe(f.target);
      expect(f.root.querySelector<HTMLInputElement>('[type=checkbox]')!.checked).toBe(true);
      expect(f.target.querySelector('input')!.value).toBe('正在编辑');
      expect(f.rows.map(row => row.part)).toEqual(['门襟', '左袋 AA', '领部']);
    } finally { f.clean(); }
  });

  it('无匹配或取消查找均保留原位置', async () => {
    const f = fixture();
    try {
      await f.wrapper.get('.finder-trigger').trigger('click');
      const search = f.wrapper.get('input[type=search]');
      await search.setValue('无匹配');
      await search.trigger('keydown', { key: 'Enter' });
      expect(f.wrapper.get('[role=status]').text()).toContain('没有找到');
      await f.wrapper.findComponent(Dialog).vm.$emit('update:modelValue', false);
      await flushPromises();
      expect(f.root.querySelector('.material-row-located')).toBeNull();
      expect(f.scroll).not.toHaveBeenCalled();
    } finally { f.clean(); }
  });
});
