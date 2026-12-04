import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { UserRole } from '@i9/types';
import { CustomerService } from '../customer/customer.service';
import { FileService } from '../../common/services/file.service';
import { currentCompanyId } from '../../common/company-scope';
import { readContractEvidence } from './company-contract-evidence';
import { auditType, canAssign, canRead, DocRef, DocumentKind, InternalUser, keyOf, kinds, typeOf } from './company-document';

import { canViewAmounts, reviewContext } from './company-document-context';
import { readDocumentFacts } from './company-document-facts';

export interface QueueRow extends DocRef {
  no: string; label: string; party: string | null; amount: number | null; status: string | null;
  styleNo: string | null; customerPo: string | null; partyLabel: string; businessDate: string | null;
  dateLabel: string; creatorName: string | null; currency: string | null;
  companyId: number | null; companyName: string | null;
  shared?: boolean;
}

const alive = (kind: DocumentKind) => kind === 'prepayment' ? '1=1' : 'd.deleted=0';
const unavailable = () => new NotFoundException('单据不存在、已归类或无查看权限');

// 使用头表真实字段与既有报价的机密客户范围。所有 SQL 标识符只来自 DocumentKind 白名单。
function selectRow(kind: DocumentKind, actor: InternalUser, visible: number[] | null) {
  const t = typeOf(kind);
  const context = reviewContext(kind,actor,visible);
  const showMoney = canViewAmounts(actor);
  return `SELECT '${kind}' kind,d.id,${t.no} no,'${t.label}' label,${context.party} party,${context.partyLabel} partyLabel,
    ${context.style} styleNo,${context.po} customerPo,${showMoney ? t.amount : 'NULL'} amount,
    ${showMoney ? context.currency : 'NULL'} currency,DATE_FORMAT(${context.date},'%Y-%m-%d') businessDate,${context.dateLabel} dateLabel,
    COALESCE(NULLIF(u.real_name,''),u.username) creatorName,${t.status} status,d.company_id companyId,cp.name companyName
    FROM ${kind} d LEFT JOIN company_profile cp ON cp.id=d.company_id LEFT JOIN sys_user u ON u.id=d.created_by
    ${context.joins} WHERE ${alive(kind)} AND ${context.filter}`;
}

function rowOf(r: any): QueueRow {
  return { ...r, id: Number(r.id), companyId: r.companyId == null ? null : Number(r.companyId), amount: r.amount == null ? null : Number(r.amount) };
}

@Injectable()
export class CompanyQueueService {
  constructor(private readonly db: DataSource, private readonly customers: CustomerService, private readonly files: FileService) {}

  options() {
    return this.db.query('SELECT id,name,short_name,is_default FROM company_profile WHERE deleted=0 ORDER BY is_default DESC,id');
  }

  async list(actor: InternalUser, kind: DocumentKind | undefined, keyword: string | undefined, page: number, size: number) {
    if (page < 1 || !Number.isSafeInteger(page) || size < 1 || size > 200) throw new BadRequestException('分页参数无效');
    if (keyword != null && (typeof keyword !== 'string' || keyword.length > 200)) throw new BadRequestException('查询条件无效');
    const allowed = (kind ? [kind] : kinds).filter(k => k !== 'sample_garment' && k !== 'quotation' && canRead(k, actor));
    if (!allowed.length) return { items: [], total: 0, page, size };
    const visible = await this.customers.visibleCustomerIds(actor);
    const union = allowed.map(k => selectRow(k, actor, visible) + ' AND d.company_id IS NULL').join(' UNION ALL ');
    const term = keyword?.trim();
    const searchable = ['no','styleNo','customerPo','party'];
    const query = ` FROM (${union}) pending` + (term ? ' WHERE ' + searchable.map(f => `LOCATE(?,${f})>0`).join(' OR ') : '');
    const params = term ? searchable.map(() => term) : [];
    const count = await this.db.query('SELECT COUNT(*) total' + query, params);
    const rows = await this.db.query('SELECT *' + query + ' ORDER BY kind,id DESC LIMIT ? OFFSET ?', [...params, size, (page-1)*size]);
    return { items: rows.map(rowOf), total: Number(count[0].total), page, size };
  }

  private async visibleRow(manager: EntityManager, ref: DocRef, actor: InternalUser, visible: number[] | null): Promise<QueueRow | null> {
    if (!canRead(ref.kind, actor)) return null;
    const [r] = await manager.query(selectRow(ref.kind, actor, visible) + ' AND d.id=?', [ref.id]);
    return r ? rowOf(r) : null;
  }

  private async sources(manager: EntityManager, ref: DocRef): Promise<(DocRef & {shared: boolean})[]> {
    const rows = await manager.query(`SELECT DISTINCT e.source_kind kind,e.source_id id,(s.id IS NOT NULL OR q.id IS NOT NULL) shared
      FROM company_document_source e LEFT JOIN sample_garment s ON BINARY e.source_kind='sample_garment'
        AND s.id=e.source_id AND s.deleted=0 AND s.company_id IS NULL
      LEFT JOIN quotation q ON BINARY e.source_kind='quotation' AND q.id=e.source_id AND q.deleted=0 AND q.company_id IS NULL
      WHERE BINARY e.kind=? AND e.doc_id=?`, [ref.kind, ref.id]);
    return rows.map((r: any) => ({ kind: r.kind, id: Number(r.id), shared: !!Number(r.shared) }));
  }

  private async reviewLog(manager: EntityManager, ref: DocRef) {
    const [log] = await manager.query(`SELECT l.new_value,cp.name oldCompanyName FROM change_log l
      LEFT JOIN company_profile cp ON CAST(cp.id AS BINARY)=BINARY l.old_value
      WHERE l.biz_type=? AND l.biz_id=? AND l.field='company_review_pending' ORDER BY l.id DESC LIMIT 1`, [ref.kind.toUpperCase(),ref.id]);
    return log;
  }

  // 只传播到拥有唯一、无冲突来源的下游单据。多来源的历史单据保留在清单，由业务单独核对。
  private async descendants(manager: EntityManager, root: DocRef) {
    const visited = new Set([keyOf(root)]), found: DocRef[] = [], queue = [root];
    for (let i=0; i<queue.length; i++) {
      const parent = queue[i];
      const rows: any[] = await manager.query(`SELECT DISTINCT e.kind,e.doc_id id FROM company_document_source e
        JOIN company_document_owner o ON o.kind=e.kind AND o.doc_id=e.doc_id AND o.company_id IS NULL
        WHERE BINARY e.kind NOT IN ('quotation','order_main') AND BINARY e.source_kind=? AND e.source_id=? AND NOT EXISTS (SELECT 1 FROM change_log l
          WHERE BINARY l.biz_type=UPPER(e.kind) AND l.biz_id=e.doc_id AND l.field='company_review_pending')
        ORDER BY e.kind,e.doc_id`, [parent.kind, parent.id]);
      for (const r of rows) {
        const ref = { kind: r.kind, id: Number(r.id) };
        if (visited.has(keyOf(ref))) continue;
        const upstream = (await this.sources(manager, ref)).filter(source => !source.shared);
        if (upstream.length !== 1 || keyOf(upstream[0]) !== keyOf(parent)) continue;
        visited.add(keyOf(ref)); found.push(ref); queue.push(ref);
      }
    }
    return found;
  }

  private async inspect(manager: EntityManager, actor: InternalUser, ref: DocRef, visible: number[] | null) {
    if (ref.kind === 'quotation') throw new NotFoundException('历史共享报价请在「客户报价」查看，无需归类');
    if (ref.kind === 'sample_garment') throw new NotFoundException('历史共享样衣请在「样衣管理」查看，无需归类');
    const row = await this.visibleRow(manager, ref, actor, visible);
    if (!row || row.companyId !== null) throw unavailable();
    const refs = await this.sources(manager, ref);
    const sources: QueueRow[] = [];
    let missingRequiredSource = false;
    for (const source of refs) {
      const sourceRow = await this.visibleRow(manager, source, actor, visible);
      if (sourceRow) sources.push({ ...sourceRow, shared: source.shared });
      else if (!source.shared && ref.kind !== 'order_main') missingRequiredSource = true;
    }
    // 自动继承不扩大操作者可操作的业务范围。权限不全时交给可核对全套材料的员工。
    const next = ref.kind === 'order_main' ? [] : await this.descendants(manager, ref);
    const related: QueueRow[] = [];
    let relatedAccess = true;
    for (const child of next) {
      const childRow = await this.visibleRow(manager, child, actor, visible);
      if (childRow) related.push(childRow);
      if (!childRow || !canAssign(child.kind,actor)) relatedAccess = false;
    }
    const hasAuthority = canAssign(ref.kind,actor);
    const known = new Set(sources.filter(s => s.companyId !== null).map(s => s.companyId));
    let reason = '';
    if (!hasAuthority) reason = '当前账号可查看本单，归类需由有办理权限的员工确认。';
    else if (missingRequiredSource || !relatedAccess) reason = '部分关联单据需要其他权限，请由有相应权限的员工核对。';
    else if (known.size > 1) reason = '来源单据分属不同公司，请先核实并更正来源关系。';
    else if (['reconciliation','payment_request','prepayment','settlement','export_invoice','customs_doc'].includes(ref.kind) && sources.some(s => s.companyId === null && !s.shared)) {
      reason = '请先归类来源单据，再核对本单。';
    }
    const hold = await this.reviewLog(manager,ref);
    let evidence = '';
    if (hold) {
      const reviewType = hold.new_value?.split(':')[0];
      const reasons: Record<string, string> = {
        CHECK_TITLE: '原登记与签章资料不一致，请核对签章原件中的我方公司全称。',
        CHECK_RECEIPT: '请核对回单中的付款公司、收款方和金额。合并付款时还需核对本单分摊金额。',
        SOURCE_CONFLICT: '原登记与来源单据的公司不一致，请核对原件及来源单据。',
        INACTIVE_COMPANY: '原登记的公司已停用或不存在，请核对原件上的公司全称。',
      };
      evidence = (hold.oldCompanyName ? `原登记公司为「${hold.oldCompanyName}」。` : '') +
        (reasons[reviewType] ?? '请核对原始凭证并填写归类依据。');
    }
    return { ...row, sources, related, canAssign: !reason, reason, evidence, needsNote: !!hold };
  }

  async detail(actor: InternalUser, ref: DocRef) {
    const visible = await this.customers.visibleCustomerIds(actor);
    const result = await this.inspect(this.db.manager, actor, ref, visible);
    const maker = [UserRole.PATTERNMAKER, UserRole.SAMPLE_MAKER].includes(actor.role);
    const [files, facts, contractEvidence] = await Promise.all([
      maker ? [] : this.documents(ref, visible),
      readDocumentFacts(this.db.manager, ref, actor, result.currency),
      readContractEvidence(this.db.manager, actor, ref, visible, maker ? undefined :
        urls => this.fileLinks([{name:'签章原件',urls}])),
    ]);
    return { ...result, files, facts, contractEvidence };
  }

  private async documents(ref: DocRef, visible: number[] | null) {
    const cols = Object.entries(typeOf(ref.kind).files || {});
    const raw: {name:string;urls:string}[] = [];
    if (cols.length) {
      const checkCustomers = visible !== null && ['sample_garment','quotation','order_main'].includes(ref.kind);
      const columns = cols.map(([column]) => column);
      if (checkCustomers) columns.push('customer_id','middleman_name','buyer_id','buyer_name');
      const [data] = await this.db.query(`SELECT ${columns.join(',')} FROM ${ref.kind} WHERE id=?`,[ref.id]);
      if (data && checkCustomers && visible) {
        const granted = new Set(visible.map(Number));
        const allowedParty = (id: number | null, name: string | null) => id == null ? !name?.trim() : granted.has(Number(id));
        if (!allowedParty(data.customer_id,data.middleman_name) || !allowedParty(data.buyer_id,data.buyer_name)) return [];
      }
      if (data) for (const [column,name] of cols) if (data[column]) raw.push({name,urls:data[column]});
    }
    if (ref.kind === 'payment_request') {
      const vouchers = await this.db.query(`SELECT CONCAT('付款凭证 · ',DATE_FORMAT(pay_date,'%Y-%m-%d')) name,slip_url urls
        FROM payment_record WHERE pr_id=? AND slip_url IS NOT NULL ORDER BY pay_date,id`, [ref.id]);
      const invoices = await this.db.query(`SELECT CONCAT('第 ',line_no,' 行发票',COALESCE(CONCAT(' · ',NULLIF(invoice_no,'')),'')) name,invoice_url urls
        FROM payment_request_line WHERE pr_id=? AND deleted=0 AND line_status<>'REJECTED'
          AND invoice_url IS NOT NULL ORDER BY line_no,id`, [ref.id]);
      raw.unshift(...vouchers,...invoices);
    }
    if (ref.kind === 'reconciliation') raw.push(...await this.db.query("SELECT '原始费用凭证' name,attach_url urls FROM reconciliation_expense_item WHERE reconcile_id=? AND attach_url IS NOT NULL",[ref.id]));
    if (ref.kind === 'export_invoice' || ref.kind === 'settlement') {
      const invoice = ref.kind === 'export_invoice';
      const receipt = invoice ? 'invoice_receipt' : 'settlement_receipt';
      const foreignKey = invoice ? 'invoice_id' : 'settlement_id';
      const root = invoice ? 'JOIN export_invoice d ON d.id=r.invoice_id' :
        'JOIN settlement s ON s.id=r.settlement_id LEFT JOIN order_main d ON d.id=s.order_id AND d.deleted=0';
      const params: (number | number[])[] = [ref.id];
      let access = '';
      if (visible !== null) {
        const ids = visible.length ? visible : [0];
        access = ' AND d.customer_id IN (?)';
        params.push(ids);
        if (!invoice) {
          access += " AND (d.buyer_id IN (?) OR (d.buyer_id IS NULL AND COALESCE(TRIM(d.buyer_name),'')=''))";
          params.push(ids);
        }
      }
      raw.push(...await this.db.query(`SELECT CONCAT('收汇水单 · ',DATE_FORMAT(r.receipt_date,'%Y-%m-%d')) name,r.slip_url urls
        FROM ${receipt} r ${root} WHERE r.${foreignKey}=? AND r.slip_url IS NOT NULL ${access} ORDER BY r.receipt_date,r.id`,params));
    }
    return this.fileLinks(raw);
  }

  private async fileLinks(raw: {name:string;urls:string}[]) {
    const out = new Map<string,{name:string;url:string}>();
    for (const item of raw) for (const address of item.urls.split(',')) {
      let url: URL;
      try { url = new URL(address.trim(), 'http://internal'); } catch { continue; }
      const path = url.searchParams.get('p');
      if (!path || url.origin !== 'http://internal' || url.pathname !== '/api/v1/uploads/file' || out.has(path)) continue;
      if (this.files.isPrivate(path)) {
        const token = await this.files.issueToken(path);
        if (!token) continue;
        url.searchParams.set('t',token);
      }
      out.set(path,{ name:item.name,url:url.pathname+url.search });
    }
    return [...out.values()];
  }

  async history(actor: InternalUser, ref: DocRef) {
    const visible = ref.kind === 'quotation' ? await this.customers.visibleCustomerIds(actor) : null;
    const row = await this.visibleRow(this.db.manager,ref,actor,visible);
    if (!row || (row.companyId !== currentCompanyId() && !(['sample_garment', 'quotation'].includes(ref.kind) && row.companyId === null))) throw unavailable();
    return this.db.query(`SELECT COALESCE(u.real_name,u.username,'系统') operator,l.created_at time,
      CASE WHEN l.old_value IS NOT NULL AND l.old_value<>'' AND
        LEFT(l.new_value,CHAR_LENGTH(l.old_value)+3)<>CONCAT(l.old_value,' → ')
        THEN CONCAT(l.old_value,' → ',l.new_value) ELSE l.new_value END description
      FROM change_log l LEFT JOIN sys_user u ON u.id=l.operator_id
      WHERE l.biz_type=? AND l.biz_id=? AND l.field='company_id' ORDER BY l.id DESC`,[auditType(ref.kind),ref.id]);
  }

  private async lockFactories(manager: EntityManager, targets: DocRef[]) {
    const rows = targets.filter(d => ['contract','reconciliation','prepayment','payment_request'].includes(d.kind));
    if (!rows.length) return;
    const union = rows.map(d => `SELECT factory_id FROM ${d.kind} WHERE id=? AND factory_id IS NOT NULL`).join(' UNION ALL ');
    // 与预付款余额计算使用同一工厂行锁，确保本次归类不能插入两次历史金额查询之间。
    await manager.query(`SELECT id FROM factory WHERE id IN (SELECT factory_id FROM (${union}) links) ORDER BY id FOR UPDATE`,rows.map(d=>d.id));
  }

  async assign(actor: InternalUser, ref: DocRef, companyId: number, note?: string) {
    if (!canAssign(ref.kind,actor)) throw new ForbiddenException('没有该单据的归类权限');
    if (!Number.isSafeInteger(companyId) || companyId<=0) throw new BadRequestException('请选择有效主体');
    const visible = await this.customers.visibleCustomerIds(actor);
    return this.db.transaction(async manager => {
      // 两家公司共用队列。全部主体按固定顺序加锁，使两个经办人归类关联单据或同时删除主体时结果一致。
      const companies = await manager.query('SELECT id,name FROM company_profile WHERE deleted=0 ORDER BY id FOR UPDATE');
      const company = companies.find((c:any) => Number(c.id) === companyId);
      if (!company) throw new BadRequestException('所选主体已停用或不存在');
      const info = await this.inspect(manager, actor, ref, visible);
      if (!info.canAssign) throw new BadRequestException(info.reason);
      if (info.needsNote && !note) throw new BadRequestException('请填写核对原件后的归类依据');
      if (ref.kind !== 'order_main' && info.sources.some(s => s.companyId !== null && s.companyId !== companyId)) throw new BadRequestException('所选公司与来源单据不一致');
      const targets = [info,...info.related];
      await this.lockFactories(manager, targets);
      for (const d of targets) {
        const assignedChild = await manager.query(`SELECT 1 FROM company_document_source e
          JOIN company_document_owner o ON o.kind=e.kind AND o.doc_id=e.doc_id
          WHERE BINARY e.source_kind=? AND e.source_id=? AND o.company_id IS NOT NULL AND o.company_id<>?
            AND NOT (BINARY e.source_kind='order_main' AND BINARY e.kind='contract') LIMIT 1`,
          [d.kind,d.id,companyId]);
        if (assignedChild.length) throw new ConflictException('已归类的下游单据属于另一家公司，请先核对来源和原件');
      }
      for (const d of targets) {
        const stamp = d.kind === 'customs_doc' ? '' : ', updated_at=updated_at';
        const result = await manager.query(`UPDATE ${d.kind} d SET company_id=?${stamp} WHERE d.id=? AND d.company_id IS NULL AND ${alive(d.kind)}`,[companyId,d.id]);
        if (result.affectedRows !== 1) throw new ConflictException('单据归属已变更，请刷新后核对');
        const text = d === info ? company.name + (note ? ' · ' + note : '') : company.name + ' · 随' + info.label + ' ' + info.no + '归类';
        await manager.query(`INSERT INTO change_log (biz_type,biz_id,field,new_value,operator_id) VALUES (?,?,'company_id',?,?)`,
          [auditType(d.kind),d.id,text,actor.id]);
      }
      return { assignedCount:targets.length };
    });
  }
}
