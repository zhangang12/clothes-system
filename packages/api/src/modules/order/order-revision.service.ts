import { approvalAmounts, hasPoPrices, orderPricing, poPricingChanged } from './order-po-pricing';
import { key, orderLines } from './order-po-lines';
import { alignOrderRefs } from './order-po-refs';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { APPROVAL_THRESHOLD_KEYS, ApprovalStatus } from '@i9/types';
import { companyWhere } from '../../common/company-scope';
import { SysConfigService } from '../../common/config/sys-config.service';
import { OrderMain } from './order-main.entity';
import { OrderMaterial } from './order-material.entity';
import { OrderSizeMatrix } from './order-size-matrix.entity';
import {
  digest,
  fields,
  impact,
  mix,
  normalizeMatrix,
  recalcMaterials,
  revisionKey,
  revisionToken,
  ReviseOrderDto,
  snapshot,
} from './order-revision';

const stale = () => new ConflictException('订单或相关单据已有变化，请重新打开订单并核对。');
const parse = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v);
type Actor = { id: number; username?: string };

@Injectable()
export class OrderRevisionService {
  constructor(
    private db: DataSource,
    private config: SysConfigService,
  ) {}

  private async lock(m: EntityManager, id: number) {
    const order = await m.findOne(OrderMain, {
      where: { ...companyWhere(), id, deleted: 0 },
      lock: { mode: 'pessimistic_write' },
    });
    if (!order) throw new NotFoundException('当前公司未找到订单');
    return order;
  }

  async history(id: number) {
    const order = await this.db.manager.findOneBy(OrderMain, { ...companyWhere(), id, deleted: 0 });
    if (!order) throw new NotFoundException('当前公司未找到订单');
    const rows = await this.db.query(
      `SELECT r.id,r.state,UNIX_TIMESTAMP(r.created_at)*1000 created_at,UNIX_TIMESTAMP(r.reviewed_at)*1000 reviewed_at,r.details,u.real_name actor,v.real_name reviewer
    FROM order_revision r LEFT JOIN sys_user u ON r.actor_id=u.id LEFT JOIN sys_user v ON r.reviewer_id=v.id
    WHERE r.order_id=? AND r.company_id <=> ? ORDER BY r.id DESC`,
      [id, order.company_id],
    );
    return rows.map((r: any) => ({
      ...r,
      created_at: Number(r.created_at),
      reviewed_at: r.reviewed_at ? Number(r.reviewed_at) : null,
      details: parse(r.details).view,
    }));
  }

  revise(id: number, dto: ReviseOrderDto, user: Actor) {
    return this.db.transaction(async (m) => {
      const o = await this.lock(m, id);
      if (o.approval_status === 'PENDING') throw new ConflictException('已有待审批变更，请先审批或撤回');
      return this.process(m, o, dto, user);
    });
  }

  review(id: number, rid: number, user: Actor, approve: boolean) {
    return this.db.transaction(async (m) => {
      const o = await this.lock(m, id);
      const [r] = await m.query(
        "SELECT * FROM order_revision WHERE id=? AND order_id=? AND state='PENDING' FOR UPDATE",
        [rid, id],
      );
      if (!r || o.approval_status !== 'PENDING' || (approve && Number(r.company_id) !== Number(o.company_id)))
        throw stale();
      const details = parse(r.details);
      if (approve) await this.process(m, o, details.dto, user, true);
      else await m.update(OrderMain, id, { approval_status: details.previous });
      await m.query('UPDATE order_revision SET state=?,reviewer_id=?,reviewed_at=NOW() WHERE id=?', [
        approve ? 'APPLIED' : 'CANCELLED',
        user.id,
        rid,
      ]);
      return { approved: approve };
    });
  }

  private async process(m: EntityManager, o: OrderMain, dto: ReviseOrderDto, user: Actor, approving = false) {
    if (!['CONFIRMED', 'CONTRACTED', 'PRODUCING', 'DONE'].includes(o.status) || o.settled_at)
      throw new BadRequestException('仅未结清的已下单、已生成合同、生产中或已完成订单可变更');
    const id = +o.id;
    const oldMx = await m.findOne(OrderSizeMatrix, {
      where: { order_id: id },
      lock: { mode: 'pessimistic_write' },
    });
    const data = oldMx?.matrix_data as any;
    if (dto.base !== revisionKey(o, data)) throw stale();
    const before = snapshot(o, data);
    const next: OrderMain = { ...o };
    for (const k of fields) if (dto[k] !== undefined) (next as any)[k] = dto[k];
    if (dto.customer_po !== undefined && !dto.customer_po?.trim()) throw new BadRequestException('请填写客户 PO');
    if (!next.currency?.trim()) throw new BadRequestException('请选择币种');
    if (dto.unit_price === null && o.unit_price != null) throw new BadRequestException('请填写单品单价');
    const mx = dto.matrix ? normalizeMatrix(dto.matrix) : null;
    if (mx) next.qty_total = mx.total;
    const matrix = alignOrderRefs(o, next, data, mx ? { ...data, ...mx.matrix } : undefined, dto.matrix);
    const mixChanged =
      !!mx && (mx.total !== +o.qty_total || digest(mix(data?.rows)) !== digest(mix(mx.matrix.rows)));
    const pricing = orderPricing(next, matrix, { order: o, matrix: data, input: dto.matrix });
    const priceChanged = +next.qty_total !== +o.qty_total ||
      poPricingChanged(o, data, next, matrix);
    if (priceChanged) {
      if (hasPoPrices(matrix)) {
        // 历史订单的未定价 PO 可原样保留，不允许借追加 PO 清掉已确认的单价。
        const prior = new Map(orderLines(o, data).map(p => [key(p.po_no), p]));
        if (orderLines(next, matrix).some(p => p.order_qty && p.unit_price == null
            && (!prior.has(key(p.po_no)) || prior.get(key(p.po_no))?.unit_price != null)))
          throw new BadRequestException('请为有订货数量的 PO 填写单价');
      }
      Object.assign(next, pricing);
    }
    const after = snapshot(next, matrix);
    if (digest(before) === digest(after)) throw new BadRequestException('订单没有变化');
    const rows = mixChanged
      ? await m.find(OrderMaterial, {
          where: { order_id: id },
          order: { id: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        })
      : [];
    const updates = recalcMaterials(rows, next.qty_total, matrix?.rows ?? []);
    if (updates.some((x) => [x.budget, x.total_purchase, x.final_purchase].some((n) => Number(n) >= 1e11)))
      throw new BadRequestException('用料或金额超出范围，请检查订单数量');
    const computed = rows.map((mat, i) => ({ ...mat, ...updates[i] }));
    const usage = rows
      .map((mat, i) => ({
        name: [mat.item_name, mat.color].filter(Boolean).join(' '),
        unit: mat.unit,
        before: +mat.final_purchase,
        after: updates[i].final_purchase,
        need: updates[i].total_purchase,
      }))
      .filter((x, i) => x.before !== x.after || x.need !== +rows[i].total_purchase);
    const contracts = mixChanged
      ? await m.query(
          `SELECT c.id,c.contract_no,c.portal_status,c.type,c.parent_id,c.currency,c.total_amount,c.updated_at,c.approval_status,
    (c.stamped_at IS NOT NULL OR c.stamp_mode IS NOT NULL OR c.type='SUPPLEMENT' OR c.shipped_qty>0 OR c.snapshot_json IS NOT NULL
     OR EXISTS(SELECT 1 FROM contract_shipment sh WHERE sh.contract_id=c.id)
     OR EXISTS(SELECT 1 FROM reconciliation r WHERE r.contract_id=c.id AND r.deleted=0)
     OR EXISTS(SELECT 1 FROM payment_request p WHERE p.contract_id=c.id AND p.deleted=0)
     OR EXISTS(SELECT 1 FROM prepayment p WHERE p.contract_id=c.id)
     OR EXISTS(SELECT 1 FROM prepayment_contract pc WHERE pc.contract_id=c.id)
    ) AS protected FROM contract c WHERE c.company_id <=> ? AND c.deleted=0 AND c.status='ACTIVE'
    AND (c.order_id=? OR EXISTS(SELECT 1 FROM contract_material cm JOIN order_material om ON om.id=cm.order_material_id
        WHERE cm.contract_id=c.id AND om.order_id=?)) ORDER BY c.id FOR UPDATE`,
          [o.company_id, id, id],
        )
      : [];
    const lines: any[] = contracts.length
      ? await m.query('SELECT * FROM contract_material WHERE contract_id IN (?) ORDER BY id FOR UPDATE', [
          contracts.map((c: any) => c.id),
        ])
      : [];
    const owners = new Map<string, string>();
    const sharedSources = new Set<string>();
    for (const l of lines)
      if (l.order_material_id) {
        const prev = owners.get(l.order_material_id);
        if (prev && prev !== l.contract_id) {
          sharedSources.add(prev);
          sharedSources.add(l.contract_id);
        }
        owners.set(l.order_material_id, l.contract_id);
      }
    for (const c of contracts) if (sharedSources.has(c.id)) c.protected = 1;
    const effects = contracts
      .map((c: any) =>
        impact(
          c,
          lines.filter((l) => +l.contract_id === +c.id),
          computed,
          matrix.rows,
          +o.qty_total,
          next.qty_total,
        ),
      )
      .filter(Boolean);
    const [progress] = await m.query(
      `SELECT (SELECT COALESCE(SUM(qty),0) FROM order_shipment WHERE order_id=?) shipped,
     (SELECT COUNT(*) FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id AND e.deleted=0 WHERE i.order_id=?) invoices,
     (SELECT COUNT(*) FROM settlement WHERE order_id=? AND deleted=0) settlements`,
      [id, id, id],
    );
    if (mx && mx.total < +progress.shipped)
      throw new BadRequestException('订单件数不能少于已出货的 ' + progress.shipped + ' 件');
    const threshold = await this.config.getNumber(APPROVAL_THRESHOLD_KEYS.ORDER);
    const usd = await this.config.getNumber('approval.order.usd_required', 0);
    const commission = await this.config.getNumber('approval.order.commission_threshold', 0);
    const amounts = approvalAmounts(next, matrix);
    const approval =
      priceChanged &&
      ((threshold > 0 && amounts.some(t => t.amount > threshold)) ||
        (usd > 0 && amounts.some(t => t.currency === 'USD')) ||
        (commission > 0 && Number(o.commission_rate) > commission));
    const view = { before, after, progress, usage, effects, approval };
    // 不把客户端勾选作为权限依据。提交与审批都重读订单、合同、用料和签章状态。
    const token = revisionToken(view, contracts, lines, rows);
    if (!dto.token) return { ...view, token };
    if (dto.token !== token) throw stale();
    const sync = dto.sync ?? [];
    if (effects.some((e: any) => sync.includes(e.id) && e.total >= 1e11))
      throw new BadRequestException('合同金额超出范围');
    if (!sync.every((n) => effects.some((e: any) => e.id === n && e.safe)))
      throw new BadRequestException('所选合同不允许同步，请重新核对');
    if (!approving) {
      const details = { dto, previous: o.approval_status, view: { ...view, sync } };
      await m.query('INSERT INTO order_revision (order_id,company_id,actor_id,state,details) VALUES (?,?,?,?,?)', [
        id,
        o.company_id,
        user.id,
        approval ? 'PENDING' : 'APPLIED',
        JSON.stringify(details),
      ]);
      if (approval) {
        await m.update(OrderMain, id, { approval_status: ApprovalStatus.PENDING });
        return { pending: true };
      }
    }
    if (mixChanged) next.content_updated_at = new Date();
    if (priceChanged)
      Object.assign(next, {
        approval_status: approving ? ApprovalStatus.APPROVED : ApprovalStatus.NONE,
        approved_by: approving ? user.id : null,
        approved_at: approving ? new Date() : null,
      });
    await m.save(OrderMain, next);
    if (matrix && (mx || digest(matrix) !== digest(data ?? null))) await m.save(OrderSizeMatrix, { ...oldMx, order_id: o.id, matrix_data: matrix });
    for (const { id: mid, ...values } of updates) await m.update(OrderMaterial, mid, values);
    for (const c of effects)
      if (sync.includes(c.id)) {
        for (const line of c.changes)
          await m.query('UPDATE contract_material SET qty=?,amount=? WHERE id=? AND contract_id=?', [
            line.after,
            line.amount,
            line.id,
            c.id,
          ]);
        const recall = c.status === 'PUSHED';
        await m.query(
          `UPDATE contract SET total_amount=?,revised=IF(?,1,revised),portal_status='DRAFT',approval_status='NONE',approved_at=NULL,approved_by=NULL WHERE id=?`,
          [c.total, recall, c.id],
        );
        await m.query(
          "INSERT INTO contract_portal_log (contract_id,action,operator,operator_type,remark) VALUES (?,?,?,'INTERNAL',?)",
          [
            c.id,
            recall ? 'RECALL' : 'UPDATE',
            user.username || String(user.id),
            '按订单 ' + o.order_no + ' 同步数量，待核对后推送',
          ],
        );
        await m.query(
          "INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value,operator_id) VALUES ('CONTRACT',?,'total_amount',?,?,?)",
          [c.id, String(contracts.find((x: any) => +x.id === c.id).total_amount), String(c.total), user.id],
        );
      }
    if ((mixChanged || priceChanged) && +progress.settlements)
      await m.query(
        "UPDATE settlement SET needs_recalc=1 WHERE order_id=? AND company_id <=> ? AND deleted=0 AND status='CONFIRMED'",
        [id, o.company_id],
      );
    const summary = (x: typeof before) => {
      const prices = hasPoPrices(x.matrix)
        ? orderLines(x, x.matrix).map(l => [l.po_no, l.order_qty + '件', l.currency, l.unit_price].join(' ')).join('；')
        : [x.customer_po, x.qty_total + ' 件', x.currency, x.unit_price].join(' ');
      return [prices, x.delivery_date].join(' ').slice(0, 500);
    };
    await m.query(
      "INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value,operator_id) VALUES ('ORDER',?,'订单变更',?,?,?)",
      [id, summary(before), summary(after), user.id],
    );
    return { pending: false };
  }
}
