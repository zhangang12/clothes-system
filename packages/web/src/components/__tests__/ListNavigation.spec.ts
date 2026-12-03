import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import TableColumnScroll from '../TableColumnScroll.vue';
import ListFilterToggle from '../ListFilterToggle.vue';

describe('列表操作', () => {
  it('筛选计数保留状态 0，清空后移除提示，只发送展开状态', async () => {
    const wrapper = mount(ListFilterToggle, {
      props: { controls: 'order-filters', modelValue: false, values: [0, '', null, '  ', 'UK'] },
      global: { stubs: { ElButton: { template: '<button><slot /></button>' }, ElIcon: true } },
    });
    expect(wrapper.get('.count').text()).toBe('2');
    await wrapper.get('button').trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([[true]]);
    await wrapper.setProps({ modelValue: true, values: [] });
    expect(wrapper.get('button').attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.count').exists()).toBe(false);
    wrapper.unmount();
  });

  it('横向操作跟随原表滚动，表格更换后停止监听旧表，完整容纳时隐藏', async () => {
    function table(width: number, content: number) {
      const root = document.createElement('div');
      root.innerHTML = '<div class="el-table__body-wrapper"><div class="el-scrollbar__wrap"><table class="el-table__body"></table></div></div>';
      const el = root.querySelector<HTMLElement>('.el-scrollbar__wrap')!;
      Object.defineProperties(el, { clientWidth: { value: width }, scrollWidth: { value: content } });
      return { root, el };
    }
    const first = table(400, 1000), second = table(600, 600);
    const wrapper = mount(TableColumnScroll, { props: { table: { $el: first.root } }, global: { stubs: { ElIcon: true } } });
    const remove = vi.spyOn(first.el, 'removeEventListener');
    await wrapper.get('button[aria-label="向右查看列"]').trigger('click');
    expect(first.el.scrollLeft).toBe(200);
    first.el.scrollLeft = 550;
    first.el.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(wrapper.get('input').element.value).toBe('550');
    await wrapper.setProps({ table: { $el: second.root } });
    expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function));
    expect(wrapper.find('[role="group"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
