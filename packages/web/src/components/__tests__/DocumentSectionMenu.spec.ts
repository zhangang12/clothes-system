import { mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import DocumentSectionMenu from '../DocumentSectionMenu.vue';

describe('单据目录', () => {
  it('只列当前单据的区段，支持取消和按吸顶栏高度定位，跳转后可继续用键盘填写', async () => {
    const extra = ref(false);
    const wrapper = mount({
      components: { DocumentSectionMenu },
      setup: () => ({ extra }),
      template: `<div>
        <div class="edit-page">
          <div class="toolbar" style="position: sticky"><DocumentSectionMenu /></div>
          <h2 tabindex="-1" data-document-section="▣ 材料明细（来自样衣）">材料明细</h2>
          <h2 v-if="extra" tabindex="-1" data-document-section="▣ 变更记录">变更记录</h2>
        </div>
        <div class="edit-page"><h2 data-document-section="其他单据"></h2></div>
      </div>`,
    }, { attachTo: document.body });
    try {
      const trigger = wrapper.get('.section-trigger');
      await trigger.trigger('click');
      expect(wrapper.findAll('nav button').map(row => row.text())).toEqual(['材料明细']);
      await wrapper.get('nav button').trigger('keydown', { key: 'Escape' });
      expect(trigger.attributes('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger.element);
      extra.value = true;
      await nextTick();
      await trigger.trigger('click');
      expect(wrapper.findAll('nav button').map(row => row.text())).toEqual(['材料明细', '变更记录']);
      const target = wrapper.findAll('h2')[1].element;
      target.scrollIntoView = vi.fn();
      Object.defineProperty(wrapper.get('.toolbar').element, 'offsetHeight', { value: 56 });
      await wrapper.findAll('nav button')[1].trigger('click');
      expect(trigger.attributes('aria-expanded')).toBe('false');
      expect(target.style.scrollMarginTop).toBe('68px');
      expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'start', inline: 'nearest' });
      expect(document.activeElement).toBe(target);
    } finally {
      wrapper.unmount();
    }
  });
});
