import { getCurrentInstance, onBeforeUnmount, type App, type ObjectDirective } from 'vue';
import { ElTable } from 'element-plus';

type Column = {
  name: string;
  label: string;
  width: number;
  min: number;
  control: boolean;
};

// 保留原列宽（含用户拖动过的宽度）。只在显示层分配空间，表头、正文及合计使用同一份比例。
export function fitWidths(columns: Pick<Column, 'width' | 'min'>[], available: number) {
  const minimum = columns.reduce((n, c) => n + c.min, 0);
  if (available < minimum) return null;
  const wanted = columns.reduce((n, c) => n + Math.max(c.width, c.min), 0);
  const ratio = wanted > minimum ? Math.min(1, (available - minimum) / (wanted - minimum)) : 0;
  const total = Math.min(available, wanted);
  return columns.map(c => 100 * (c.min + Math.max(0, c.width - c.min) * ratio) / total);
}

// 取叶列。多层表头（如预收款和尾款均有汇率列）需保留上级名称。
function columnsOf(header: HTMLTableElement): Column[] {
  const cols = Array.from(header.querySelectorAll<HTMLTableColElement>(':scope > colgroup > col[name]'));
  const labels: string[][] = cols.map(() => []);
  const leaves: HTMLTableCellElement[] = [];
  const occupied: number[] = [];
  let po = 0;
  for (const row of header.rows) {
    let i = 0;
    for (const th of row.cells) {
      while (occupied[i] > row.rowIndex) i++;
      const matrix = th.querySelector('.po-head');
      const label = matrix ? 'PO ' + ++po : (th.querySelector('.cell > span:only-of-type')?.textContent || th.textContent)?.trim() || '';
      if (matrix) th.dataset.fitPo = label;
      for (let j = 0; j < th.colSpan; j++, i++) {
        if (label) labels[i]?.push(label);
        leaves[i] = th;
        occupied[i] = row.rowIndex + th.rowSpan;
      }
    }
  }
  return cols.map((col, i) => {
    const th = leaves[i];
    const width = Number(col.getAttribute('width')) || 100;
    const control = !!th?.matches('.el-table-column--selection,.el-table__expand-column') || (width <= 48 && !labels[i].length);
    const label = labels[i].join(' · ');
    let min = Math.max(54, Math.min(140, Math.ceil(width * 0.64)));
    if (control) min = Math.min(width, 32);
    else if (th?.dataset.fitPo) min = 165;
    else if (label === '操作') min = Math.min(width, 114);
    else if (th?.classList.contains('order-price-cell')) min = 94;
    else if (th?.classList.contains('order-po-cell')) min = width < 110 ? 56 : 96;
    else if (label === '订单编号') min = 110;
    else if (label === '品名') min = 114;
    else if (label === '供应商') min = 110;
    return { name: col.getAttribute('name')!, label, width, min, control };
  });
}

// 宽度不足时原行内分行，不复制控件。按列标识对应，兼容合并单元格、展开行和动态列。
function labelRows(table: HTMLTableElement, columns: Column[]) {
  const byName = new Map(columns.map(c => [c.name, c]));
  let group = '';
  for (const row of table.rows) {
    const first = row.cells[0];
    if (!first || first.classList.contains('el-table__expanded-cell')) continue;
    if (first.rowSpan > 1) group = first.textContent?.trim() ?? '';
    else if (row.cells.length === columns.length) group = '';
    if (group && first.rowSpan === 1) row.dataset.fitGroup = group;
    else delete row.dataset.fitGroup;
    for (const td of row.cells) {
      const key = Array.from(td.classList).find(k => byName.has(k));
      const col = key ? byName.get(key) : columns[td.cellIndex];
      if (!col) continue;
      td.dataset.fitLabel = col.label;
      td.toggleAttribute('data-fit-control', col.control);
      td.style.setProperty('--fit-basis', Math.min(240, Math.max(88, col.width)) + 'px');
    }
  }
}

// 同一订单的各 PO 在多列中逐笔对应。长编号换行后，同行的数量、单价和合计必须一起增高。
function alignPoLines(root: HTMLElement) {
  const updates: [HTMLElement, number][] = [];
  for (const row of root.querySelectorAll('tr.el-table__row')) {
    const heights: number[] = [];
    const groups = Array.from(row.querySelectorAll('.order-po-cell > .cell,.order-price-cell > .cell'),
      cell => Array.from(cell.querySelectorAll<HTMLElement>('.po-line')));
    for (const lines of groups) lines.forEach((line, i) => {
      heights[i] = Math.max(heights[i] || 30, (line.querySelector('.po-value')?.scrollHeight || 0) + 6);
    });
    for (const lines of groups) lines.forEach((line, i) => updates.push([line, heights[i]]));
  }
  for (const [line, height] of updates) line.style.setProperty('--po-height', height + 'px');
}

function layoutElement(root: HTMLElement) {
  const header = root.querySelector<HTMLTableElement>(':scope > .el-table__inner-wrapper > .el-table__header-wrapper > table');
  if (!header || !root.clientWidth) return;
  const columns = columnsOf(header);
  if (!columns.length) return;
  const widths = fitWidths(columns, root.clientWidth);
  root.toggleAttribute('data-fit-wrapped', !widths);
  const compact = columns.reduce((n, c) => n + c.width, 0) > root.clientWidth;
  for (const sheet of root.querySelectorAll<HTMLTableElement>('table.el-table__header, table.el-table__body, table.el-table__footer')) {
    if (sheet.closest('.el-table') !== root) continue;
    sheet.classList.add('fit-sheet');
    sheet.classList.toggle('fit-wrapped', !widths);
    sheet.classList.toggle('fit-compact', compact);
    if (widths) {
      sheet.querySelectorAll<HTMLElement>(':scope > colgroup > col[name]').forEach((col, i) => {
        col.style.setProperty('--fit-width', widths[i] + '%');
      });
    } else if (sheet !== header) labelRows(sheet, columns);
  }
  if (root.classList.contains('order-register')) alignPoLines(root);
}

function layoutNative(table: HTMLTableElement) {
  const count = Array.from(table.rows).reduce((n, r) => Math.max(n, r.cells.length), 0);
  const wrap = count * 76 > (table.parentElement?.clientWidth || 0);
  table.classList.toggle('fit-wrapped', wrap);
  if (!wrap) return;
  const titles = table.tHead?.rows[0]?.cells;
  for (const row of table.rows) {
    for (const cell of row.cells) {
      if (cell.tagName !== 'TD') continue;
      cell.dataset.fitLabel = titles?.[cell.cellIndex]?.textContent?.trim() ?? '第 ' + (cell.cellIndex + 1) + ' 列';
    }
  }
}

export function mountTableFit(root: HTMLElement) {
  const native = root instanceof HTMLTableElement;
  const elementTable = root.classList.contains('el-table');
  const tools = document.createElement('div');
  tools.className = 'table-fit-tools';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'table-fit-button';
  button.textContent = '适应屏幕';
  tools.append(button);
  root.before(tools);

  let fit = true;
  let frame = 0;
  function sync() {
    frame = 0;
    tools.hidden = !root.clientWidth;
    if (!fit || tools.hidden) return;
    if (root instanceof HTMLTableElement) layoutNative(root);
    else if (elementTable) layoutElement(root);
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(sync);
  }
  function apply() {
    button.setAttribute('aria-pressed', String(fit));
    button.title = fit ? '已适应屏幕，点击恢复原始宽度' : '按当前窗口宽度显示所有列';
    root.toggleAttribute('data-screen-fit', fit);
    if (!fit) {
      root.removeAttribute('data-fit-wrapped');
      for (const sheet of root.querySelectorAll('.fit-sheet')) {
        if (sheet.closest('.el-table') === root) sheet.classList.remove('fit-sheet', 'fit-wrapped', 'fit-compact');
      }
    }
    if (fit) {
      const viewport = elementTable ? root.querySelector('.el-table__body-wrapper .el-scrollbar__wrap')
        : native ? root.parentElement : root;
      if (viewport) viewport.scrollLeft = 0;
    }
    schedule();
  }
  button.onclick = () => { fit = !fit; apply(); };
  apply();
  let lastWidth = -1;
  const resize = new ResizeObserver(() => {
    if (root.clientWidth === lastWidth) return;
    lastWidth = root.clientWidth;
    schedule();
  });
  resize.observe(native && root.parentElement ? root.parentElement : root);
  // 只关心换列、换行及表头更新。输入、悬停、选中和自身写入的样式均不会反复触发布局。
  const changes = new MutationObserver(records => {
    if (!fit) return;
    for (const { target, attributeName, oldValue } of records) {
      if (!(target instanceof Element)) continue;
      // Element Plus 更新时也会重写相同的列宽。紧凑表单中避免每次按键都重新计算整表。
      if (attributeName && target.getAttribute(attributeName) === oldValue) continue;
      if (target.matches('col, colgroup, table, thead, tbody, tfoot, tr, th') || target.closest('thead, .po-value')) {
        schedule();
        break;
      }
    }
  });
  if (native || elementTable) changes.observe(root, {
    childList: true, subtree: true, attributeOldValue: true, attributeFilter: ['width', 'rowspan', 'colspan'],
  });
  return () => {
    cancelAnimationFrame(frame);
    changes.disconnect();
    resize.disconnect();
    tools.remove();
  };
}

// 与表格实例共用生命周期，覆盖抽屉、对话框、动态页签及展开的子表，不干预日期控件和打印模板。
export function installTableFit(app: App) {
  app.mixin({
    mounted() {
      if (getCurrentInstance()?.type !== ElTable) return;
      onBeforeUnmount(mountTableFit(this.$el));
    },
  });
}

const cleanups = new WeakMap<HTMLElement, () => void>();
export const vFitTable: ObjectDirective<HTMLElement> = {
  mounted(el) { cleanups.set(el, mountTableFit(el)); },
  beforeUnmount(el) { cleanups.get(el)?.(); cleanups.delete(el); },
};
