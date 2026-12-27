import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import Vant from 'vant';
import { portalContractApi, portalProfileApi } from '../../api/contract';
import { uploadApi } from '../../api/upload';
import ContractDetailView from '../ContractDetailView.vue';

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { id: '1' } }) }));
vi.mock('../../api/contract', () => ({
  portalContractApi: { get: vi.fn() },
  portalProfileApi: { get: vi.fn(), updateSeal: vi.fn() },
}));
vi.mock('../../api/upload', () => ({
  uploadApi: { upload: vi.fn(), uploadSeal: vi.fn() },
}));

async function openContract(status: string, extra = {}) {
  vi.mocked(portalContractApi.get).mockResolvedValue({ data: { id: 1, portal_status: status, ...extra } } as any);
  const wrapper = mount(ContractDetailView, { attachTo: document.body, global: { plugins: [Vant] } });
  await flushPromises();
  return wrapper;
}

describe('供应商合同操作入口', () => {
  it('数量搭配默认适应屏幕，窄屏逐行显示 PO，切换宽度及旋转屏幕后保留各笔数量和合计', async () => {
    let resize!: (width: number) => void;
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: Function) {
        resize = width => callback([{ contentRect: { width } }]);
      }
      observe() {}
      disconnect = disconnect;
    });
    const wrapper = await openContract('SHIPPING', {
      orderDetail: { size_matrix: {
        pos: [{ po_no: '6800183718' }, {}, { po_no: 'APP-SS27-058-1' }],
        rows: [{ style_no: 'I27.340.07736', color: '藏蓝色', size: 'XL', qtys: [300, 0, 450] }],
      } },
    });
    try {
      const matrix = wrapper.get('#order-matrix');
      const toggle = wrapper.get('button[aria-controls="order-matrix"]');
      resize(310);
      await wrapper.vm.$nextTick();
      expect(matrix.classes()).toContain('matrix-fit');
      expect(matrix.findAll('.matrix-po').map(po => [po.get('span').text(), po.get('b').text()])).toEqual([
        ['6800183718', '300'], ['PO2', '0'], ['APP-SS27-058-1', '450'],
      ]);
      expect(matrix.get('.row-total').text()).toBe('750');
      await toggle.trigger('click');
      expect(toggle.text()).toBe('适应屏幕');
      expect(matrix.classes()).not.toContain('matrix-fit');
      expect(matrix.findAll('td').map(td => td.text())).toEqual(['I27.340.07736', '藏蓝色', 'XL', '300', '0', '450', '750']);
      await toggle.trigger('click');
      expect(matrix.findAll('.matrix-po')).toHaveLength(3);
      resize(960);
      await wrapper.vm.$nextTick();
      expect(matrix.classes()).toContain('matrix-fit');
      expect(matrix.findAll('th').map(th => th.text())).toEqual(['款号', '颜色', '尺码', '6800183718', 'PO2', 'APP-SS27-058-1', '合计']);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
    expect(disconnect).toHaveBeenCalled();
  });

  it('点击导航入口可定位到操作区，键盘焦点随之移动', async () => {
    const wrapper = await openContract('SHIPPING');
    try {
      const heading = wrapper.get<HTMLElement>('#action-heading').element;
      heading.scrollIntoView = vi.fn();
      await wrapper.get('button[aria-controls="contract-actions"]').trigger('click');
      expect(document.activeElement).toBe(heading);
      expect(heading.scrollIntoView).toHaveBeenCalled();
      expect(wrapper.get('#contract-actions').findAll('button').find(b => b.text().includes('我要对账'))?.element.disabled).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });

  // 2026-12-09 #211/#212：驳回批次不计入累计已发/对账金额，页面标签与勾选汇总口径必须一致
  it('已驳回批次标注「不计入实发」，且不进对账勾选汇总（即使残留了批次 id）', async () => {
    vi.mocked(portalContractApi.get).mockResolvedValue({
      data: {
        id: 1, portal_status: 'SHIPPING',
        shipments: [
          { id: 11, ship_no: 'FH-001', qty: 100, amount: 1000, approval_status: 'APPROVED' },
          { id: 12, ship_no: 'FH-002', qty: 200, amount: 2000, approval_status: 'REJECTED' },
        ],
      },
    } as any);
    const wrapper = mount(ContractDetailView, { attachTo: document.body, global: { plugins: [Vant] } });
    try {
      await flushPromises();
      expect(wrapper.text()).toContain('已驳回·不计入实发');
      const st = (wrapper.vm as any).$.setupState;
      // 可勾选批次只有 APPROVED 那批
      expect(st.reconcilableBatches.map((s: any) => s.id)).toEqual([11]);
      // 防御性口径：就算 id 被塞进来，驳回批次金额也不计入
      st.selectedBatchIds = [11, 12];
      expect(st.selectedTotal).toBe(1000);
    } finally {
      wrapper.unmount();
    }
  });

  it.each([
    ['PUSHED', ['确认盖章']],
    ['STAMPED', ['确认出货']],
    ['SHIPPING', ['继续发货（累计 0）', '我要对账（待发货审批）', '发货完成（本合同不再发货）']],
    ['RECONCILED', ['上传发票', '发货完成（本合同不再发货）']],
    ['COMPLETED', []],
  ] as const)('%s 的操作区按原状态提供办理和导出按钮', async (status, actions) => {
    const wrapper = await openContract(status);
    try {
      const buttons = wrapper.get('#contract-actions').findAll('button.van-button');
      expect(buttons.map(b => b.text())).toEqual([...actions, '打印合同 / 存 PDF', '导出 Excel']);
    } finally {
      wrapper.unmount();
    }
  });

  // #236 工厂门户自助上传本厂电子章，盖章后合同 PDF 自动贴章
  it('#236 待盖章页上传本厂电子章后立即保存并展示预览', async () => {
    vi.mocked(uploadApi.uploadSeal).mockResolvedValueOnce({
      data: { url: '/api/v1/uploads/file?p=seals%2F10%2Fseal.png' },
    } as any);
    vi.mocked(portalProfileApi.updateSeal).mockResolvedValueOnce({
      data: { factory_id: 10, factory_name: '测试厂', seal_url: '/api/v1/uploads/file?p=seals%2F10%2Fseal.png' },
    } as any);
    const wrapper = await openContract('PUSHED', { factory: { id: 10, name: '测试厂', seal_url: null } });
    try {
      expect(wrapper.text()).toContain('上传本厂电子章');
      const st = (wrapper.vm as any).$.setupState;
      await st.onFactorySealRead({ file: new File(['x'], 'seal.png', { type: 'image/png' }) });
      await flushPromises();
      expect(portalProfileApi.updateSeal).toHaveBeenCalledWith('/api/v1/uploads/file?p=seals%2F10%2Fseal.png');
      expect(wrapper.text()).toContain('已配置 · 自动贴入合同 PDF');
      expect(wrapper.find('img.eseal-thumb').attributes('src')).toBe('/api/v1/uploads/file?p=seals%2F10%2Fseal.png');
    } finally {
      wrapper.unmount();
    }
  });
});
