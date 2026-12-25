import { describe, it, expect, vi, beforeEach } from 'vitest';
import { exportReconciliationExcel } from '../reconciliationExcel';

/** 对账导出走的是 HTML 工作表(.xls)，截住写进 Blob 的内容直接断言 */
function exportAndRead(detail: any): string {
  let captured = '';
  const OrigBlob = globalThis.Blob;
  // @ts-expect-error 测试替身
  globalThis.Blob = class { constructor(parts: any[]) { captured = String(parts[0]); } };
  const OrigClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { /* 不真下载 */ };
  try { exportReconciliationExcel(detail); } finally {
    globalThis.Blob = OrigBlob;
    HTMLAnchorElement.prototype.click = OrigClick;
  }
  return captured;
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

const base = {
  reconcile_no: 'DZ-ST001-001', type: 'CONTRACT', factory_id: 5, total_amount: 1500,
  shipments: [{ shipment_id: 1, item_name: '面料A', snapshot_unit_price: 10, qty: 200, amount: 2000 }],
};

describe('对账单导出·费用/扣款调整（#74 打折退货 · #86 #88 运费版费）', () => {
  it('合同对账里这张子表是「费用/扣款调整」，一张表两个方向都能装', () => {
    const html = exportAndRead({ ...base, expenseItems: [{ expense_name: '次品退货 20 件', amount: -500 }] });
    expect(html).toContain('费用 / 扣款调整');
    expect(html).not.toContain('费用项目/事由'); // 那是无合同对账的表头，别串了
  });

  it('加钱的场景（运费/版费，#86 #88）合计写「费用合计」，金额是加上去的', () => {
    const html = exportAndRead({
      ...base, total_amount: 2300,
      expenseItems: [{ expense_name: '运费', amount: 200 }, { expense_name: '版费', amount: 100 }],
    });
    expect(html).toContain('费用合计');
    expect(html).toContain('300.00');
    expect(html).toContain('2300.00'); // 发货 2000 + 费用 300
  });

  it('减钱的场景合计写「扣款合计」', () => {
    const html = exportAndRead({ ...base, expenseItems: [{ expense_name: '打折', amount: -500 }] });
    expect(html).toContain('扣款合计');
  });

  it('把金额构成拆开列出来——只给一个总额，业务对不出为什么比发货金额少', () => {
    const html = exportAndRead({ ...base, expenseItems: [{ expense_name: '打折', amount: -500 }] });
    expect(html).toContain('发货金额');
    expect(html).toContain('2000.00');
    expect(html).toContain('-500.00');
    expect(html).toContain('对账金额');
    expect(html).toContain('1500.00');
  });

  it('无合同对账仍叫「费用明细」，且不出金额构成（那里没有发货金额可言）', () => {
    const html = exportAndRead({
      reconcile_no: 'DZ-费用-001', type: 'NO_CONTRACT', total_amount: 800,
      expenseItems: [{ expense_name: '快递费', amount: 800 }],
    });
    expect(html).toContain('费用明细');
    expect(html).not.toContain('费用 / 扣款调整');
    expect(html).not.toContain('金额构成');
  });

  it('没有扣款的合同对账，导出跟以前一模一样，不多出空表', () => {
    const html = exportAndRead({ ...base, expenseItems: [] });
    expect(html).not.toContain('费用 / 扣款调整');
    expect(html).not.toContain('金额构成');
    expect(html).toContain('出货明细');
  });

  it('扣款附件是上传的照片，导出只标注不给裸链接（点开必 403）', () => {
    const html = exportAndRead({
      ...base,
      expenseItems: [{ expense_name: '次品', amount: -500, attach_url: '/api/v1/uploads/file?p=private%2Fx.jpg' }],
    });
    expect(html).not.toContain('private%2Fx.jpg');
  });

  it('出货明细导出含「合同数量」与「发货数量」两列，多批同合同时合同数量不在合计行重复累加', () => {
    const html = exportAndRead({
      ...base,
      shipments: [
        { shipment_id: 1, contract_id: 10, contract_no: 'HT-001', item_name: '批次1', snapshot_unit_price: 10, contract_qty: 500, qty: 200, amount: 2000 },
        { shipment_id: 2, contract_id: 10, contract_no: 'HT-001', item_name: '批次2', snapshot_unit_price: 10, contract_qty: 500, qty: 300, amount: 3000 },
      ],
    });
    expect(html).toContain('合同数量');
    expect(html).toContain('发货数量');
    expect(html).toContain('HT-001');
    expect(html).toContain('>500<');
    expect(html).not.toContain('>1000<'); // 合同数量不重复合计，仅合计发货数量 500
  });
});
