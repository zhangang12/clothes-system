import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ElementPlus, { ElMessageBox } from 'element-plus';
import RowActions, { type RowAction } from '../RowActions.vue';
import { commonStubs } from '@/test-utils/el-stubs';

function render(items: RowAction[], directCount = 1) {
  return mount(RowActions, {
    props: { items, context: 'A', recordId: 1, directCount },
    global: { plugins: [ElementPlus], stubs: commonStubs },
  });
}

describe('单据操作', () => {
  it('仅有一个可用操作时直接显示，权限隐藏项不产生更多菜单', () => {
    const w = render([{ label: '详情', run: vi.fn() }, { label: '修改', hidden: true, run: vi.fn() }]);
    expect(w.get('button').text()).toBe('详情');
    expect(w.find('.action-more').exists()).toBe(false);
    expect(w.text()).not.toContain('修改');
  });

  it('弹窗将删除留在更多菜单，并保留禁用、办理中状态', async () => {
    const remove = vi.fn();
    const edit = vi.fn();
    const w = render([
      { label: '核对', run: vi.fn() },
      { label: '删除', danger: true, disabled: true, run: remove },
      { label: '修改', loading: true, run: edit },
    ], 2);
    expect(w.findAll('.action-direct').map(b => b.text())).toEqual(['核对', '修改']);
    expect(w.get('.action-more').attributes('aria-label')).toBe('A的更多操作');
    const del = w.findAll('button').find(b => b.text() === '删除')!;
    expect(del.attributes('disabled')).toBeDefined();
    await del.trigger('click');
    await w.findAll('.action-direct')[1].trigger('click');
    expect(remove).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it('确认期间表格更新为另一张单据时，两张单据都不会误删', async () => {
    const original = vi.fn(), next = vi.fn();
    let accept!: () => void;
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockImplementationOnce(
      () => new Promise(resolve => { accept = () => resolve('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>); }),
    );
    try {
      const item = { label: '删除', confirm: '确认删除？', danger: true, run: original };
      const w = render([item]);
      await w.get('.action-direct').trigger('click');
      expect(confirm).toHaveBeenCalledWith('确认删除？', '删除 · A', expect.any(Object));
      await w.setProps({ recordId: 2, items: [{ ...item, run: next }] });
      accept();
      await flushPromises();
      expect(original).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    } finally { confirm.mockRestore(); }
  });
});
