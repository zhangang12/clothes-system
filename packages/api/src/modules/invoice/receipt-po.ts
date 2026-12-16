import { InvoicePoRow, key, orderLines, readMatrix, text } from '../order/order-po-lines';
import { currentInvoiceRefs } from '../order/order-po-refs';

// 只读取原订单的编号、收款方式和更正记录，不将尺码数量表带入内销候选清单。
export const receiptOrderColumns = `o.style_no AS order_style_no,o.customer_po AS order_po,o.bds_order_no AS order_bds,
  JSON_OBJECT('pos',JSON_EXTRACT(mx.matrix_data,'$.pos'),
    'po_corrections',JSON_EXTRACT(mx.matrix_data,'$.po_corrections')) AS order_matrix`;

interface ReceiptOrder {
  order_style_no?: string;
  order_po?: string;
  order_bds?: string;
  order_matrix?: unknown;
}

export function receiptOrder(row?: ReceiptOrder) {
  const order = { style_no: row?.order_style_no, customer_po: row?.order_po, bds_order_no: row?.order_bds };
  const matrix = readMatrix(row?.order_matrix);
  const lines = orderLines(order, matrix);
  const routes = (Array.isArray(matrix.pos) ? matrix.pos : [])
    .map(p => ({ po_no: key(p?.po_no), route: key(p?.payment_route) }))
    .filter(p => ['FEIWU', 'DIRECT', 'JINJIANG', 'HAIQI', 'DOMESTIC'].includes(p.route));
  return {
    routes,
    bds: lines.length === 1 ? lines[0].bds_order_no : null,
    // 无 PO 时仍按原规则核查整票，不能从混合收款订单内猜选一条路径。
    current: (item: InvoicePoRow) => key(item.po_no) ? currentInvoiceRefs(order, matrix, item, lines) : item,
  };
}

// 内销候选和实际收款必须按同一组有效 PO 判断。未配置收款方式的历史订单沿用原规则。
export function receiptRoute(row: ReceiptOrder & InvoicePoRow) {
  const order = receiptOrder(row);
  const item = order.current(row);
  const po = key(item.po_no);
  const matches = order.routes.filter(p => !po || p.po_no === po);
  return {
    missing: order.routes.length > 0 && matches.length === 0,
    direct: matches.some(p => p.route === 'DIRECT'),
    domestic: matches.some(p => p.route !== 'DIRECT'),
    refs: {
      style_no: text(item.style_no) || row.order_style_no,
      po_no: text(item.po_no) || row.order_po,
      bds_order_no: text(item.bds_order_no) || order.bds,
    },
  };
}
