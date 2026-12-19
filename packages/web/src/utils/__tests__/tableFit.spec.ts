import { describe, it, expect } from 'vitest';
import { defineComponent, h } from 'vue';
import { ElTable, ElTableColumn } from 'element-plus';
import { mount, flushPromises } from '@vue/test-utils';
import { fitWidths, installTableFit, mountTableFit } from '../tableFit';

function widthOf(el: Element, value: number) {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value });
}
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

describe('表格适应屏幕', () => {
  it('保留操作与勾选列空间，按可压缩部分分摊，低于可读宽度改为分行', () => {
    const cols = [{ width: 38, min: 30 }, { width: 160, min: 100 }, { width: 142, min: 110 }];
    expect(fitWidths(cols, 239)).toBeNull();
    expect(fitWidths(cols, 240)).toEqual([12.5, 100 * 100 / 240, 100 * 110 / 240]);
    for (const size of [241, 300, 340, 1000]) {
      const widths = fitWidths(cols, size)!;
      expect(widths.reduce((a,b) => a + b, 0)).toBeCloseTo(100);
      widths.forEach((percent, i) => expect(percent * size / 100).toBeGreaterThanOrEqual(cols[i].min - 0.001));
    }
    expect(cols[1].width).toBe(160);
  });

  it('多层表头和续行按真实列标识取名，操作不重复，并保留可编辑表头', async () => {
    const root = document.createElement('div');
    root.className = 'el-table';
    root.innerHTML = `<div class="el-table__inner-wrapper">
      <div class="el-table__header-wrapper"><table class="el-table__header">
      <colgroup><col name="no" width="100"><col name="amt" width="130"><col name="rate" width="100"><col name="po" width="180"></colgroup>
      <thead><tr><th rowspan="2">出口合同号</th><th colspan="2">预收结汇</th><th rowspan="2"><div class="po-head"><input></div></th></tr>
      <tr><th>结汇金额</th><th>汇率</th></tr></thead></table></div>
      <div class="el-table__body-wrapper"><table class="el-table__body"><tbody>
      <tr><td class="no" rowspan="2">TEST-01</td><td class="amt">100</td><td class="rate">6.9</td><td class="po">12</td></tr>
      <tr><td class="amt">50</td><td class="rate">6.5</td><td class="po">8</td></tr>
      </tbody></table></div></div>`;
    widthOf(root, 250);
    const clean = mountTableFit(root);
    await frame();
    const last = root.querySelector('tbody')!.rows[1];
    expect(last.dataset.fitGroup).toBe('TEST-01');
    expect(Array.from(last.cells, x => x.dataset.fitLabel)).toEqual(['预收结汇 · 结汇金额', '预收结汇 · 汇率', 'PO 1']);
    expect(root.querySelector('th[data-fit-po] input')).toBeTruthy();
    expect(root.querySelectorAll('tbody td.no')).toHaveLength(1);
    clean();
  });

  it('真的 Element Plus 表格自动接入，切换只影响当前表格，卸载清理按钮', async () => {
    const container = document.createElement('div');
    const list = () => h(ElTable, { data: [{ name: '棉布' }] }, () =>
      h(ElTableColumn, { prop: 'name', label: '品名', width: 150 }));
    const wrap = mount(defineComponent({ render: () => h('section', [list(), list(), h('table')]) }),
      { attachTo: container, global: { plugins: [installTableFit] } });
    await flushPromises();
    const buttons = wrap.findAll('.table-fit-button');
    expect(buttons).toHaveLength(2);
    await buttons[0].trigger('click');
    expect(buttons[0].attributes('aria-pressed')).toBe('false');
    expect(buttons[1].attributes('aria-pressed')).toBe('true');
    expect(wrap.findAll('[data-screen-fit]')).toHaveLength(1);
    wrap.unmount();
    expect(container.querySelector('.table-fit-button')).toBeNull();
  });

  it('原生表格支持动态增加列、恢复原宽及清理监听', async () => {
    const box = document.createElement('div');
    const table = document.createElement('table');
    box.append(table);
    table.innerHTML = '<thead><tr><th>材料</th><th>采购量</th></tr></thead><tbody><tr><td>布</td><td>50</td></tr></tbody>';
    widthOf(box, 185);
    widthOf(table, 185);
    const clean = mountTableFit(table);
    await frame();
    expect(table.classList.contains('fit-wrapped')).toBe(false);
    table.tHead!.rows[0].insertAdjacentHTML('beforeend', '<th>实发</th>');
    table.tBodies[0].rows[0].insertCell().textContent = '49';
    await flushPromises();
    await frame();
    expect(table.classList.contains('fit-wrapped')).toBe(true);
    expect(table.rows[1].cells[2].dataset.fitLabel).toBe('实发');
    box.querySelector('button')!.click();
    expect(table.hasAttribute('data-screen-fit')).toBe(false);
    expect(table.classList.contains('fit-wrapped')).toBe(false);
    clean();
    expect(box.querySelector('button')).toBeNull();
  });

  it('预览文件直接渲染 tr 时使用原表头，切换工作表后更新列名', async () => {
    const table = document.createElement('table');
    const box = document.createElement('div');
    box.append(table);
    table.innerHTML = '<tbody><tr><td class="head">款号</td><td class="head">颜色</td></tr><tr><td>A</td><td>蓝</td></tr></tbody>';
    widthOf(box, 120);
    widthOf(table, 120);
    const clean = mountTableFit(table);
    await frame();
    expect(table.rows[0].cells[1].hasAttribute('data-fit-label')).toBe(false);
    expect(table.rows[1].cells[1].dataset.fitLabel).toBe('颜色');
    table.rows[0].cells[1].firstChild!.nodeValue = '材料颜色';
    await flushPromises();
    await frame();
    expect(table.rows[1].cells[1].dataset.fitLabel).toBe('材料颜色');
    clean();
  });

  it('材料按可用宽度共用表头，外表切换不改变展开子表的模式', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    root.className = 'el-table order-materials';
    root.innerHTML = `<div class="el-table__inner-wrapper">
      <div class="el-table__header-wrapper"><table class="el-table__header">
      <colgroup><col name="item" width="140"><col name="sys" width="118"><col name="final" width="120"></colgroup>
      <thead><tr><th>品名</th><th>系统采购量</th><th>最终采购量</th></tr></thead></table></div>
      <div class="el-table__body-wrapper"><table class="el-table__body"><tbody>
      <tr><td class="item">拉链</td><td class="sys">12.3</td><td class="final"><input value="13"></td></tr>
      <tr><td class="el-table__expanded-cell" colspan="3"><div class="el-table">
      <table class="el-table__body fit-sheet fit-wrapped"><tbody><tr><td>分色</td></tr></tbody></table>
      </div></td></tr></tbody></table></div></div>`;
    widthOf(root, 220);
    const clean = mountTableFit(root);
    await frame();
    const toggle = root.previousElementSibling!.querySelector('button')!;
    const inner = root.querySelector('.el-table__expanded-cell table')!;
    const original = root.querySelector('input');
    expect(root.querySelectorAll('.fit-paired')).toHaveLength(2);
    toggle.click();
    expect(root.querySelectorAll('.fit-paired')).toHaveLength(0);
    expect(inner.classList.contains('fit-wrapped')).toBe(true);
    widthOf(root, 260);
    toggle.click();
    await frame();
    expect(root.hasAttribute('data-fit-wrapped')).toBe(false);
    expect(root.querySelector('input')).toBe(original);
    expect(inner.classList.contains('fit-wrapped')).toBe(true);
    clean();
    root.remove();
  });
});
