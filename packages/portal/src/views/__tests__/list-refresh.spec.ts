/**
 * 门户合同列表下拉刷新/提交后刷新：刷新期间要标「加载中」，挡住 van-list 同时触发的 @load，
 * 否则第一页被拉两遍、列表每张合同出现两次（2026-10 #135 合并开票提交后实测）。
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';

let release!: (v: unknown) => void;
const mockList = vi.fn();
vi.mock('../../api/contract', () => ({ portalContractApi: { list: (...a: any[]) => mockList(...a) } }));
vi.mock('../../api/upload', () => ({ uploadApi: { upload: vi.fn() } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('vant', () => ({ showConfirmDialog: vi.fn(), showSuccessToast: vi.fn() }));

import ContractListView from '../ContractListView.vue';

function mountList() {
  return mount(ContractListView, { global: { stubs: {
    'van-tabs': true, 'van-tab': true, 'van-dialog': true,
    'van-pull-refresh': { template: '<div><slot /></div>' },
    'van-list': {
      props: ['error', 'errorText'],
      emits: ['load', 'update:error'],
      template: `<div><slot /><button v-if="error && errorText" class="retry-list"
        @click="$emit('update:error', false); $emit('load')">{{ errorText }}</button></div>`,
    },
    'van-button': { template: '<button><slot /></button>' },
    'van-empty': { props: ['description'], template: '<p>{{ description }}</p>' },
    'van-checkbox': true, 'van-field': true, 'van-uploader': true, 'van-icon': true,
    'router-link': { template: '<a><slot /></a>' },
  } } });
}

describe('门户合同列表刷新', () => {
  beforeEach(() => { mockList.mockReset(); });

  it('刷新进行中 loading 为 true，重复的触底事件只会拉一次', async () => {
    const vm: any = mountList().vm;
    mockList.mockImplementation(() => new Promise((res) => { release = res; }));
    const p = vm.onRefresh();
    await vm.loadMore();
    expect(vm.loading).toBe(true);
    release({ data: [{ id: 1 }], total: 1 });
    await p;
    expect(vm.loading).toBe(false);
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(vm.list).toHaveLength(1);
  });

  it('第二页失败保留第一页，点击重试仍加载第二页且不重复合同', async () => {
    const w = mountList();
    const vm = w.vm as any;
    const firstPage = Array.from({ length: 20 }, (_, i) => ({ id: i + 1 }));
    mockList.mockResolvedValueOnce({ data: firstPage, total: 21 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: [{ id: 21 }], total: 21 });
    await vm.loadMore();
    await vm.loadMore();
    await flushPromises();
    expect(vm.list).toHaveLength(20);
    expect(w.get('.retry-list').text()).toBe('更多合同加载失败，点击重试');
    await w.get('.retry-list').trigger('click');
    await flushPromises();
    expect(mockList.mock.calls.map(([params]) => params.page)).toEqual([1, 2, 2]);
    expect(vm.list.map((r: any) => r.id)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
    expect(vm.finished).toBe(true);
    expect(w.find('.retry-list').exists()).toBe(false);
  });

  it('切到待盖章后，旧标签晚到的响应不会混入合同或清除新请求的加载状态', async () => {
    const vm: any = mountList().vm;
    let old!: (v: unknown) => void;
    let latest!: (v: unknown) => void;
    mockList.mockImplementationOnce(() => new Promise(res => { old = res; }))
      .mockImplementationOnce(() => new Promise(res => { latest = res; }));
    const p = vm.loadMore();
    vm.activeTab = 'PUSHED';
    const q = vm.onTabChange();
    old({ data: [{ id: 1 }], total: 1 });
    await p;
    expect(vm.list).toEqual([]);
    expect(vm.loading).toBe(true);
    latest({ data: [{ id: 2 }], total: 1 });
    await q;
    expect(vm.list).toEqual([{ id: 2 }]);
    expect(mockList).toHaveBeenLastCalledWith({ page: 1, size: 20, portal_status: 'PUSHED' });
  });

  it('下拉刷新时，前一次分页失败不会覆盖新第一页', async () => {
    const vm: any = mountList().vm;
    let reject!: (error: Error) => void;
    mockList.mockResolvedValueOnce({ data: [{ id: 1 }], total: 21 })
      .mockImplementationOnce(() => new Promise((_, no) => { reject = no; }))
      .mockResolvedValueOnce({ data: [{ id: 2 }], total: 1 });
    await vm.loadMore();
    const older = vm.loadMore();
    await vm.onRefresh();
    reject(new Error('late'));
    await older;
    expect(vm.list).toEqual([{ id: 2 }]);
    expect(vm.loadError).toBe(false);
    expect(vm.finished).toBe(true);
  });

  it('下拉刷新失败保留原合同，顶部可重试第一页', async () => {
    const w = mountList();
    const vm = w.vm as any;
    mockList.mockResolvedValueOnce({ data: [{ id: 1 }], total: 1 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: [{ id: 9 }], total: 1 });
    await vm.loadMore();
    await vm.onRefresh();
    await flushPromises();
    expect(w.get('.refresh-failed').text()).toContain('当前显示上次的合同');
    expect(vm.list).toEqual([{ id: 1 }]);
    await w.get('.refresh-failed button').trigger('click');
    await flushPromises();
    expect(mockList).toHaveBeenLastCalledWith({ page: 1, size: 20 });
    expect(vm.list).toEqual([{ id: 9 }]);
  });

  it('首次加载报错时只提示重试，查询成功才展示该标签的空记录提示', async () => {
    const w = mountList();
    const vm = w.vm as any;
    mockList.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: [], total: 0 });
    vm.activeTab = 'STAMPED';
    await vm.onTabChange();
    await flushPromises();
    expect(w.get('.retry-list').text()).toContain('合同列表加载失败');
    expect(w.text()).not.toContain('暂无待发货合同');
    await w.get('.retry-list').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('暂无待发货合同');
  });
});
