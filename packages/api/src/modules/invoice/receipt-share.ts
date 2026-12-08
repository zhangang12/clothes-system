// 相邻累计金额的差额把四舍五入的尾数留给一笔订单。
export function orderReceiptShare(items: {order_id: number; amount: number}[], orderId: number, total: number, received: number) {
  if (!(total > 0)) return 0;
  const before = items.filter(i => +i.order_id < orderId).reduce((n, i) => n + +i.amount, 0);
  const share = items.filter(i => +i.order_id === orderId).reduce((n, i) => n + +i.amount, 0);
  const boundary = (value: number) => Number((received * value / total).toFixed(4));
  return Number((boundary(before + share) - boundary(before)).toFixed(4));
}
