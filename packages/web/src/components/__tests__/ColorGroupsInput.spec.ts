import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, h, ref, nextTick } from 'vue';
import ElementPlus from 'element-plus';
import ColorGroupsInput from '../ColorGroupsInput.vue';

// #168：报价明细的颜色跟样衣一样按色组一组一格；库里仍是一个全角逗号拼的串
function mountWith(initial: string | null, disabled = false) {
  const color = ref<string | null>(initial);
  const Host = defineComponent({
    setup: () => () => h(ColorGroupsInput, {
      modelValue: color.value, disabled,
      'onUpdate:modelValue': (v: string) => { color.value = v; },
    }),
  });
  const w = mount(Host, { global: { plugins: [ElementPlus] } });
  const inputs = () => w.findAll('input');
  const btn = (t: string) => w.findAll('button').filter((b) => b.text() === t);
  return { w, color, inputs, btn };
}

describe('ColorGroupsInput（#168 报价颜色色组格）', () => {
  it('逗号串拆成一组一格（全角/半角逗号都认，去空格）', () => {
    const { inputs } = mountWith('深咖色，咖色, 黑色');
    expect(inputs().map((i) => (i.element as HTMLInputElement).value)).toEqual(['深咖色', '咖色', '黑色']);
  });

  it('没颜色时给一格能直接填；改某一格回写成全角逗号串', async () => {
    const { inputs, color } = mountWith(null);
    expect(inputs()).toHaveLength(1);
    await inputs()[0].setValue('藏青');
    expect(color.value).toBe('藏青');
  });

  it('「＋色组」加出来的空格不会被吃掉，填了才进串；改中间一格只动那一组', async () => {
    const { inputs, color, btn } = mountWith('深咖色，咖色');
    await btn('＋色组')[0].trigger('click');
    expect(inputs()).toHaveLength(3);
    expect(color.value).toBe('深咖色，咖色'); // 空格不改值
    await inputs()[2].setValue(' 黑色 ');
    expect(color.value).toBe('深咖色，咖色，黑色');
    await inputs()[1].setValue('');
    expect(color.value).toBe('深咖色，黑色');
    expect(inputs()).toHaveLength(3); // 正在清空的那一格还在，能接着填
    await inputs()[1].setValue('驼色');
    expect(color.value).toBe('深咖色，驼色，黑色');
  });

  it('✕ 删掉一组；只剩一组时不给删', async () => {
    const { inputs, color, w } = mountWith('深咖色，咖色');
    await w.findAll('.cg-x')[0].trigger('click');
    expect(color.value).toBe('咖色');
    expect(inputs()).toHaveLength(1);
    expect(w.findAll('.cg-x')).toHaveLength(0);
  });

  it('外面换了值（粘贴/导入/重新加载）就按新值重拆', async () => {
    const { inputs, color } = mountWith('红');
    color.value = '粉色，砖红';
    await nextTick();
    expect(inputs().map((i) => (i.element as HTMLInputElement).value)).toEqual(['粉色', '砖红']);
  });

  it('只读时不出「＋色组」和 ✕，格子禁用', () => {
    const { w, inputs } = mountWith('深咖色，咖色', true);
    expect(w.text()).not.toContain('＋色组');
    expect(w.findAll('.cg-x')).toHaveLength(0);
    expect(inputs().every((i) => (i.element as HTMLInputElement).disabled)).toBe(true);
  });
});
