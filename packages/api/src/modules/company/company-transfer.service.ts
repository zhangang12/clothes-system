import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { currentCompanyId } from '../../common/company-scope';
import { CustomerService } from '../customer/customer.service';
import { auditType, canRead, DocRef, InternalUser, keyOf, kinds, parseKind } from './company-document';
import { inspectTransferDependencies, applyTransferDependencies } from './company-transfer-dependencies';
import { datexOrderPair, financePair } from '../settlement/settlement-access';
import { buildInvoiceOnlyGraph, buildTransferGraph, TransferDocument } from './company-transfer-graph';

interface Company { id: number; name: string }

function scope(actor: InternalUser, ref: DocRef, toId: number) {
  const fromId = currentCompanyId();
  if (!fromId) throw new BadRequestException('请先选择当前公司主体');
  parseKind(ref.kind);
  if (!Number.isSafeInteger(ref.id) || ref.id <= 0) throw new BadRequestException('单据编号无效');
  if (!canRead(ref.kind, actor)) throw new ForbiddenException('当前账号没有该单据的办理权限');
  if (!Number.isSafeInteger(toId) || toId <= 0 || toId === fromId) throw new BadRequestException('请选择不同于当前公司的目标主体');
  return fromId;
}

async function lockTransferRows(manager: EntityManager, documents: TransferDocument[], fromId: number) {
  const factoryQueries: string[] = [];
  const factoryParams: number[][] = [];
  for (const kind of kinds) {
    const ids = documents.filter(d => d.kind === kind).map(d => d.id);
    if (!ids.length) continue;
    const rows = await manager.query(`SELECT id FROM ${kind} WHERE id IN (?) AND company_id=? ${kind === 'prepayment' ? '' : 'AND deleted=0'} ORDER BY id FOR UPDATE`, [ids, fromId]);
    if (rows.length !== ids.length) throw new ConflictException('单据归属已变化，请重新预览');
    if (['contract', 'prepayment', 'payment_request', 'reconciliation'].includes(kind)) {
      factoryQueries.push(`SELECT factory_id FROM ${kind} WHERE id IN (?) AND factory_id IS NOT NULL`);
      factoryParams.push(ids);
    }
  }
  if (factoryQueries.length) {
    await manager.query(`SELECT id FROM factory WHERE id IN (SELECT factory_id FROM (${factoryQueries.join(' UNION ALL ')}) f) ORDER BY id FOR UPDATE`, factoryParams);
  }
}

@Injectable()
export class CompanyTransferService {
  constructor(private readonly db: DataSource, private readonly customers: CustomerService) {}

  private async plan(manager: EntityManager, actor: InternalUser, ref: DocRef, fromId: number, toId: number, visible: number[] | null, forUpdate: boolean, keepOrderCompany = false) {
    const profiles: Company[] = await manager.query(`SELECT id,name FROM company_profile WHERE id IN (?) AND deleted=0 ORDER BY id${forUpdate ? ' FOR UPDATE' : ''}`, [[fromId, toId]]);
    const from = profiles.find(p => Number(p.id) === fromId);
    const to = profiles.find(p => Number(p.id) === toId);
    if (!from || !to) throw new BadRequestException('原公司或目标公司已停用，请重新选择主体');
    const pair = ref.kind === 'export_invoice' ? await datexOrderPair(manager, actor) : null;
    const canKeepOrderCompany = pair?.costId === fromId && pair.exportId === toId;
    if (keepOrderCompany && !canKeepOrderCompany) {
      throw new ForbiddenException('仅有两家公司结算权限的财务、主管或管理员可将滔远出口发票转至达泰并保留原订单。');
    }
    const [exportId, costId] = financePair(profiles);
    const preserveExportInvoice = !keepOrderCompany && ref.kind !== 'export_invoice' && exportId === fromId && costId === toId;
    const graph = keepOrderCompany
      ? await buildInvoiceOnlyGraph(manager, ref, actor, fromId, toId)
      : await buildTransferGraph(manager, ref, actor, visible, fromId, toId, preserveExportInvoice);
    const retainedOrders = 'retainedOrders' in graph ? graph.retainedOrders : undefined;
    const retainedInvoices = 'retainedInvoices' in graph ? graph.retainedInvoices : undefined;
    const { documents, blockers } = graph;
    let dependencySignature = '';
    if (!blockers.length || keepOrderCompany) {
      if (forUpdate && !blockers.length) await lockTransferRows(manager, documents, fromId);
      const dependencies = await inspectTransferDependencies(manager, documents, fromId, toId, keepOrderCompany);
      blockers.unshift(...dependencies.blockers);
      dependencySignature = dependencies.fingerprint || '';
    }
    // 确认凭据绑定经办人、原单、主体、可更正单据与直接关联；新增、解除或改接来源均须重新展示。
    const token = createHash('sha256').update(JSON.stringify([
      actor.id, keyOf(ref), fromId, from.name, toId, to.name, keepOrderCompany, graph.signature, dependencySignature, blockers,
    ])).digest('hex');
    return {
      fromCompanyId: fromId, fromCompanyName: from.name, toCompanyId: toId, toCompanyName: to.name,
      documents, blockers, token, canKeepOrderCompany, retainedOrders, retainedInvoices,
    };
  }

  async preview(actor: InternalUser, ref: DocRef, targetCompanyId: number, keepOrderCompany = false) {
    const fromId = scope(actor, ref, targetCompanyId);
    const visible = await this.customers.visibleCustomerIds(actor);
    return this.db.transaction('REPEATABLE READ', manager => this.plan(manager, actor, ref, fromId, targetCompanyId, visible, false, keepOrderCompany));
  }

  async apply(actor: InternalUser, ref: DocRef, targetCompanyId: number, token: string, reason?: string, keepOrderCompany = false) {
    const fromId = scope(actor, ref, targetCompanyId);
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new BadRequestException('请先预览本次受影响的单据');
    if (reason != null && (typeof reason !== 'string' || reason.trim().length > 250)) throw new BadRequestException('更正说明不能超过 250 字');
    const visible = await this.customers.visibleCustomerIds(actor);
    // 普通 SELECT 在 InnoDB SERIALIZABLE 显式事务中同时锁定匹配关系及键范围，避免确认时增加明细引用。
    return this.db.transaction('SERIALIZABLE', async manager => {
      const plan = await this.plan(manager, actor, ref, fromId, targetCompanyId, visible, true, keepOrderCompany);
      if (plan.blockers.length) throw new ConflictException(plan.blockers.join(' '));
      if (plan.token !== token) throw new ConflictException('单据或关联范围已变化，请重新预览并确认');
      await applyTransferDependencies(manager, plan.documents, fromId, targetCompanyId);
      const root = plan.documents.find(d => keyOf(d) === keyOf(ref))!;
      const scopeNote = keepOrderCompany
        ? ' · 仅转出口发票及所属记录，订单与成本保留在原公司'
        : (plan.retainedInvoices?.length ? ` · 关联出口发票 ${plan.retainedInvoices.join('、')} 保留在原公司` : '');
      const description = `${plan.toCompanyName} · ${root.label} ${root.no}${scopeNote}${reason?.trim() ? ' · ' + reason.trim() : ''}`;
      const fullDescription = `${plan.fromCompanyName} → ${description}`;
      // 旧主体另存于 old_value。遇到长公司名时优先完整保留原单号及经办说明。
      const auditText = fullDescription.length <= 500 ? fullDescription : description;
      for (const kind of kinds) {
        const ids = plan.documents.filter(d => d.kind === kind).map(d => d.id);
        if (!ids.length) continue;
        const result = await manager.query(`UPDATE ${kind} SET company_id=? WHERE id IN (?) AND company_id=? ${kind === 'prepayment' ? '' : 'AND deleted=0'}`, [targetCompanyId, ids, fromId]);
        if (result.affectedRows !== ids.length) throw new ConflictException('单据归属已变化，本次更正已撤销，请重新预览');
        await manager.query(`INSERT INTO change_log (biz_type,biz_id,field,old_value,new_value,operator_id) VALUES ?`,
          [ids.map(id => [auditType(kind), id, 'company_id', plan.fromCompanyName, auditText, actor.id])]);
      }
      return plan;
    });
  }
}
