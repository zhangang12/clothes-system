/**
 * 门户合同列表下拉刷新/提交后刷新：刷新期间要标「加载中」，挡住 van-list 同时触发的 @load，
 * 否则第一页被拉两遍、列表每张合同出现两次（2026-10 #135 合并开票提交后实测）。
 */
import { describe, it, expect, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';

let release!: (v: unknown) => void;
const mockList = vi.fn();
vi.mock('../../api/contract', () => ({ portalContractApi: { list: (...a: any[]) => mockList(...a) } }));
vi.mock('../../api/upload', () => ({ uploadApi: { upload: vi.fn() } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('vant', () => ({ showConfirmDialog: vi.fn(), showSuccessToast: vi.fn() }));

import ContractListView from '../ContractListView.vue';

describe('门户合同列表刷新', () => {
  it('刷新进行中 loading 为 true（van-list 不再并发触发加载），结束后复位且只拉一次', async () => {
    const w = mount(ContractListView, { global: { stubs: { 'van-tabs': true, 'van-tab': true, 'van-button': true, 'van-dialog': true, 'van-pull-refresh': true, 'van-list': true, 'van-empty': true, 'van-checkbox': true, 'van-field': true, 'van-uploader': true, 'van-icon': true, 'van-tag': true } } });
    mockList.mockReset().mockImplementation(() => new Promise((res) => { release = res; }));
    const vm: any = w.vm;
    const p = vm.onRefresh();
    expect(vm.loading).toBe(true);
    release({ data: [{ id: 1 }], total: 1 });
    await p;
    await flushPromises();
    expect(vm.loading).toBe(false);
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(vm.list).toHaveLength(1);
  });
});
