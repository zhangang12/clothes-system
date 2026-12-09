import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import Vant from 'vant';
import { portalContractApi } from '../../api/contract';
import ContractDetailView from '../ContractDetailView.vue';

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { id: '1' } }) }));
vi.mock('../../api/contract', () => ({ portalContractApi: { get: vi.fn() } }));

async function openContract(status: string) {
  vi.mocked(portalContractApi.get).mockResolvedValue({ data: { id: 1, portal_status: status } } as any);
  const wrapper = mount(ContractDetailView, { attachTo: document.body, global: { plugins: [Vant] } });
  await flushPromises();
  return wrapper;
}

describe('供应商合同操作入口', () => {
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
});
