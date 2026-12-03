import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick, provide, ref } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { ElTable, ElTableColumn } from 'element-plus';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import { listQuerySignature, provideListReturnPosition } from '../listReturnPosition';

function rect(top: number, height: number) {
  return { top, bottom: top + height, height, width: 800, left: 0, right: 800, x: 0, y: top, toJSON() {} } as DOMRect;
}

async function fixture() {
  const rows = ref([{ id: 1 }, { id: 2 }]);
  const scope = ref('account1:company1'), query = ref('page=2');
  const List = defineComponent({
    components: { TableColumnScroll, ElTable, ElTableColumn },
    setup() {
      provide(listQuerySignature, () => query.value);
      return { table: ref(), rows };
    },
    template: '<div><TableColumnScroll :table="table"/><el-table ref="table" class="business-list-table" :data="rows"><el-table-column prop="id"/></el-table></div>',
  });
  const Detail = defineComponent(() => () => h('article'));
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/quotes', component: List }, { path: '/quotes/:id/view', component: Detail },
    { path: '/other', component: Detail },
  ] });
  await router.push('/quotes');
  const wrapper = mount(defineComponent({
    setup() { provideListReturnPosition(router, () => scope.value); },
    render() { return h('main', { class: 'el-main' }, [h(RouterView)]); },
  }), { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  const main = wrapper.element as HTMLElement;
  vi.spyOn(main, 'getBoundingClientRect').mockReturnValue(rect(100, 520));
  vi.spyOn(HTMLTableRowElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLTableRowElement) {
    return rect(100 + (this.sectionRowIndex + 1) * 90 - main.scrollTop, 40);
  });
  const scroller = () => wrapper.get('.el-table__body-wrapper .el-scrollbar__wrap').element as HTMLElement;
  main.scrollTop = 150;
  scroller().scrollLeft = 80;
  await router.push('/quotes/2/view');
  rows.value = [];
  main.scrollTop = 0;
  await flushPromises();
  async function back() { await router.push('/quotes'); await flushPromises(); }
  async function load(ids = [2, 1]) { rows.value = ids.map(id => ({ id })); await nextTick(); await flushPromises(); }
  return { wrapper, router, scope, query, main, scroller, back, load };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('列表详情返回定位', () => {
  it('异步重载并换序后，仍定位原单据，并一次恢复横向位置', async () => {
    const f = await fixture();
    try {
      await f.back();
      expect(f.main.scrollTop).toBe(0);
      await f.load();
      expect(f.main.scrollTop).toBe(60);
      expect(f.scroller().scrollLeft).toBe(80);
      expect(f.wrapper.get('.list-return-row').text()).toBe('2');
      f.scroller().scrollLeft = 15;
      f.main.scrollTop = 5;
      await f.load([1, 2]);
      expect(f.main.scrollTop).toBe(5);
      expect(f.scroller().scrollLeft).toBe(15);
      expect(f.wrapper.find('.list-return-row').exists()).toBe(false);
    } finally { f.wrapper.unmount(); }
  });

  it.each(['换主体', '换账号', '改筛选', '跳其他页', '主动滚动', '目标已移出本页'])('%s 后不定位', async mode => {
    const f = await fixture();
    try {
      if (mode === '换主体') f.scope.value = 'account1:company2';
      if (mode === '换账号') f.scope.value = 'account2:company1';
      if (mode === '跳其他页') await f.router.push('/other');
      await f.back();
      if (mode === '改筛选') f.query.value = 'page=1';
      if (mode === '主动滚动') window.dispatchEvent(new Event('wheel'));
      await f.load(mode === '目标已移出本页' ? [1, 3] : [2, 1]);
      if (mode === '目标已移出本页') await f.load();
      expect(f.main.scrollTop).toBe(0);
      expect(f.scroller().scrollLeft).toBe(0);
      expect(f.wrapper.find('.list-return-row').exists()).toBe(false);
    } finally { f.wrapper.unmount(); }
  });
});
