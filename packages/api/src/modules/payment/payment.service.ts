import { lockPurchaseInvoiceNumber } from '../reconciliation/purchase-invoice-number.entity';
import { paymentSources } from './payment-source';
import { companyWhere, companySql, currentCompanyId } from '../../common/company-scope';
import { readContractPrepaymentBalances } from './contract-prepayment-balance';
import {
  Injectable, NotFoundException, BadRequestException, ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager, Between, MoreThanOrEqual, LessThanOrEqual, MoreThan, In } from 'typeorm';
import { Prepayment } from './prepayment.entity';
import { PaymentRequest } from './payment-request.entity';
import { lockPaymentFactory, preparePrepaymentContracts, confirmPrepaymentContractAllocations } from './prepayment-contract-allocations';
import { PaymentRecord } from './payment-record.entity';
import { PaymentRequestLine, PrLineStatus, PrLineType, singleLineOf } from './payment-request-line.entity';
import { contractPlan, combine, checkPlan } from './contract-offset';
import { applySources, selectedTotal, reverseSource, uniqueLegacy, units } from './payment-offset';
import { SelectOffsetsDto } from './dto/prepay-offset.dto';
import { PrepaymentContract } from './prepayment-contract.entity';
import { PrLineDto, AttachLineInvoiceDto } from './dto/pr-line.dto';
import { Reconciliation, ReconciliationStatus } from '../reconciliation/reconciliation.entity';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { readPrepaymentSlips, savePrepaymentSlip } from './prepayment-slips';
import { attachSupplierInvoices } from './supplier-invoice-view';
import { PrepaymentSlipDto } from './dto/prepayment-slip.dto';
import { todayLocal } from '../../common/utils/local-date';
import { PaymentApprovalStatus, ReconcileType, UserRole, isAdminRole } from '@i9/types';
import { ConfirmContractAllocationsDto, CreatePrepaymentDto } from './dto/create-prepayment.dto';
import { UpdatePrepaymentDto } from './dto/update-prepayment.dto';
import { CreatePaymentRequestDto } from './dto/create-payment-request.dto';
import { UpdatePaymentRequestDto } from './dto/update-payment-request.dto';
import { AddPaymentRecordDto } from './dto/add-payment-record.dto';
import { QueryPaymentRequestDto } from './dto/query-payment-request.dto';
import { AttachPrInvoiceDto } from './dto/attach-pr-invoice.dto';

// 付款日期须是真实存在的 YYYY-MM-DD（B127）：'2026-13-45' 这类只判非空就写 DATE 列会 500，前置成 400
// 金额按万分位整数累加再还原（与预付余额同一口径），免得 0.1+0.2 这类尾差进库
const sum4 = (xs: Array<{ amount: unknown }>): number =>
  xs.reduce((s, x) => s + Math.round(Number(x.amount) * 10000), 0) / 10000;
const r4 = (x: number): number => Math.round(x * 10000) / 10000;

// #214 银行水单流水号：'' 落 NULL（别存空串），最长 100 与列宽一致
const serialNo = (v: unknown, max = 100): string | null => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};

const isRealYmd = (s: unknown): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
};

export interface PrepayBalanceBreakdownItem {
  applicant?: string;
  id: number;
  pay_date: string;
  amount: number;
  used_amount: number;
  balance: number;
  contract_nos: string[];
  is_multi_contract: boolean;
  remark: string | null;
}
export interface PrepayBalanceBreakdown {
  factory_balance: number;
  open_count: number;
  contract_balance: number | null;
  items: PrepayBalanceBreakdownItem[];
}

const toYmd = (value: unknown): string => {
  if (value == null) return '';
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
};

@Injectable()
export class PaymentService {
  constructor(
    @InjectRepository(Prepayment) private readonly prepayRepo: Repository<Prepayment>,
    @InjectRepository(PaymentRequest) private readonly prRepo: Repository<PaymentRequest>,
    @InjectRepository(PaymentRecord) private readonly recordRepo: Repository<PaymentRecord>,
    @InjectRepository(PaymentRequestLine) private readonly lineRepo: Repository<PaymentRequestLine>,
    @InjectRepository(Reconciliation) private readonly reconcileRepo: Repository<Reconciliation>,
    private readonly numbering: NumberingService,
    private readonly dataSource: DataSource,
  ) {}

  // ——————————————————————————————————————————
  // Prepayment
  // ——————————————————————————————————————————
  async createPrepayment(dto: CreatePrepaymentDto, createdBy: number): Promise<Prepayment> {
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const contracts = await preparePrepaymentContracts(manager, dto);
      const saved = await manager.save(Prepayment, manager.create(Prepayment, {
        ...companyWhere(),
        factory_id: dto.factory_id,
        contract_id: contracts[0]?.contract_id ?? null,
        amount: dto.amount,
        used_amount: 0,
        balance: dto.amount,
        pay_date: dto.pay_date as any,
        style_no: dto.style_no ?? null,
        slip_url: dto.slip_url?.trim() || null, // #134：'' 也落 null，别存空串
        bank_serial_no: serialNo(dto.bank_serial_no), // #214 水单流水号（OCR 预填，人工可改）
        statement_url: dto.statement_url?.trim() || null, // #145 对账单附件（可多份）
        invoice_no: dto.invoice_no?.trim() || null, // #170 发票
        invoice_url: dto.invoice_url?.trim() || null,
        remark: dto.remark ?? null,
        created_by: createdBy,
      }));
      if (contracts.length) {
        await manager.save(PrepaymentContract, contracts.map((row) =>
          manager.create(PrepaymentContract, { prepayment_id: saved.id, ...row })));
      }
      return saved;
    });
  }

  private assertCanManagePrepayment(prepay: Prepayment, user?: { id: number; role?: string }) {
    if (!user || isAdminRole(user.role) || user.role === UserRole.FINANCE) return;
    if (+prepay.created_by !== +user.id) {
      throw new ForbiddenException('只能修改或删除自己创建的预付款，如需调整请联系财务或管理员');
    }
  }

  /**
   * #220 预付款编辑调整：支持修改金额、关联合同及分摊、付款日期、款号、备注与未传水单时的工厂/附件。
   * 行锁保护：已冲抵或已传水单时锁定工厂；金额不得小于已冲抵金额或已核对水单分摊金额；合同分摊按排除本笔后的剩余可付校验。
   */
  async updatePrepayment(id: number, dto: UpdatePrepaymentDto, user: { id: number; role?: string }): Promise<Prepayment> {
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const first = await manager.findOneBy(Prepayment, { ...companyWhere(), id });
      if (!first) throw new NotFoundException(`预付款 #${id} 不存在`);
      this.assertCanManagePrepayment(first, user);

      const nextFactoryId = dto.factory_id != null ? Number(dto.factory_id) : Number(first.factory_id);
      const factoryIdsToLock = [...new Set([Number(first.factory_id), nextFactoryId])].sort((a, b) => a - b);
      for (const fid of factoryIdsToLock) {
        await lockPaymentFactory(manager, fid);
      }

      const prepay = await manager.findOne(Prepayment, {
        where: { ...companyWhere(), id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!prepay) throw new NotFoundException(`预付款 #${id} 不存在`);
      this.assertCanManagePrepayment(prepay, user);

      const [slipRow] = await manager.query(
        `SELECT COUNT(*) cnt, COALESCE(SUM(v.allocated_amount), 0) allocated
           FROM prepayment_slip_revision v
          WHERE v.prepayment_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM prepayment_slip_revision newer
               WHERE newer.prepayment_id = v.prepayment_id
                 AND newer.slip_key = v.slip_key
                 AND newer.revision > v.revision
            )`,
        [id],
      );
      const hasSlips = Number(slipRow?.cnt ?? 0) > 0 || !!prepay.slip_url;
      const slipAllocated = Number(slipRow?.allocated ?? 0);
      const usedAmount = Number(prepay.used_amount) || 0;

      if (nextFactoryId !== Number(prepay.factory_id)) {
        if (Math.round(usedAmount * 10000) > 0) {
          throw new BadRequestException('该预付款已有冲抵记录，不能更换工厂');
        }
        if (hasSlips) {
          throw new BadRequestException('该预付款已上传水单，不能更换工厂');
        }
      }

      const nextAmount = dto.amount != null ? Number(dto.amount) : Number(prepay.amount);
      const nextAmountUnits = Math.round(nextAmount * 10000);
      const usedUnits = Math.round(usedAmount * 10000);
      const slipUnits = Math.round(slipAllocated * 10000);
      if (nextAmountUnits <= 0) {
        throw new BadRequestException('预付金额须大于 0');
      }
      if (nextAmountUnits < usedUnits) {
        throw new BadRequestException(`调整后的预付金额不能小于已冲抵金额 ${usedAmount.toFixed(2)}`);
      }
      if (slipUnits > 0 && nextAmountUnits < slipUnits) {
        throw new BadRequestException(`调整后的预付金额不能小于已核对水单分摊金额 ${slipAllocated.toFixed(2)}`);
      }
      const nextBalance = (nextAmountUnits - usedUnits) / 10000;

      const hasContractInput = dto.contract_ids !== undefined
        || dto.contract_id !== undefined
        || dto.contract_allocations !== undefined;
      const amountChanged = nextAmountUnits !== Math.round(Number(prepay.amount) * 10000);

      if (hasContractInput) {
        const contracts = await preparePrepaymentContracts(
          manager,
          { ...dto, factory_id: nextFactoryId, amount: nextAmount } as CreatePrepaymentDto,
          id,
        );
        await manager.delete(PrepaymentContract, { prepayment_id: id });
        if (contracts.length) {
          await manager.save(PrepaymentContract, contracts.map((row) =>
            manager.create(PrepaymentContract, { prepayment_id: id, ...row })));
        }
        prepay.contract_id = (contracts[0]?.contract_id ?? null) as any;
        prepay.allocated_by = null;
        prepay.allocated_at = null;
        prepay.allocation_note = null;
      } else if (amountChanged || nextFactoryId !== Number(prepay.factory_id)) {
        const existingLinks = await manager.find(PrepaymentContract, {
          where: { prepayment_id: id },
          order: { id: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        });
        const linkedIds = [...new Set([
          ...existingLinks.map((l) => Number(l.contract_id)),
          ...(prepay.contract_id ? [Number(prepay.contract_id)] : []),
        ])];
        if (linkedIds.length === 1) {
          const cid = linkedIds[0];
          const contracts = await preparePrepaymentContracts(
            manager,
            {
              factory_id: nextFactoryId,
              amount: nextAmount,
              contract_ids: [cid],
              contract_allocations: [{ contract_id: cid, amount: nextAmount }],
            } as CreatePrepaymentDto,
            id,
          );
          await manager.delete(PrepaymentContract, { prepayment_id: id });
          await manager.save(PrepaymentContract, contracts.map((row) =>
            manager.create(PrepaymentContract, { prepayment_id: id, ...row })));
          prepay.contract_id = cid;
        } else if (linkedIds.length > 1) {
          throw new BadRequestException('多合同预付款调整金额时请同时提交各合同分摊金额');
        }
      }

      prepay.factory_id = nextFactoryId;
      prepay.amount = nextAmount;
      prepay.balance = nextBalance;
      if (dto.pay_date !== undefined) prepay.pay_date = dto.pay_date as any;
      if (dto.style_no !== undefined) prepay.style_no = (dto.style_no?.trim() || null) as any;
      if (dto.remark !== undefined) prepay.remark = (dto.remark?.trim() || null) as any;
      if (dto.bank_serial_no !== undefined) prepay.bank_serial_no = serialNo(dto.bank_serial_no);
      if (dto.statement_url !== undefined) prepay.statement_url = (dto.statement_url?.trim() || null) as any;
      if (dto.invoice_no !== undefined) prepay.invoice_no = (dto.invoice_no?.trim() || null) as any;
      if (dto.invoice_url !== undefined) prepay.invoice_url = (dto.invoice_url?.trim() || null) as any;
      // 尚未上传水单时允许在编辑弹窗里顺带补传水单；已有水单则走「维护水单」保留修订留痕
      if (!hasSlips && dto.slip_url !== undefined) {
        prepay.slip_url = (dto.slip_url?.trim() || null) as any;
      }

      return manager.save(Prepayment, prepay);
    });
  }

  /**
   * #220 删除误录预付款：仅限未冲抵且未传水单的预付款；经办人可删本人、财务/主管/管理员可删任意。
   */
  async deletePrepayment(id: number, user: { id: number; role?: string }): Promise<{ deleted: true; id: number }> {
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const first = await manager.findOneBy(Prepayment, { ...companyWhere(), id });
      if (!first) throw new NotFoundException(`预付款 #${id} 不存在`);
      this.assertCanManagePrepayment(first, user);

      await lockPaymentFactory(manager, Number(first.factory_id));
      const prepay = await manager.findOne(Prepayment, {
        where: { ...companyWhere(), id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!prepay) throw new NotFoundException(`预付款 #${id} 不存在`);
      this.assertCanManagePrepayment(prepay, user);

      const usedAmount = Number(prepay.used_amount) || 0;
      if (Math.round(usedAmount * 10000) > 0) {
        throw new BadRequestException(`该预付款已有冲抵记录（已冲抵 ${usedAmount.toFixed(2)}），不能删除`);
      }
      const [slipRow] = await manager.query(
        'SELECT COUNT(*) cnt FROM prepayment_slip_revision WHERE prepayment_id = ?',
        [id],
      );
      if (prepay.slip_url || Number(slipRow?.cnt ?? 0) > 0) {
        throw new BadRequestException('该预付款已上传水单，不能删除');
      }
      await manager.delete(PrepaymentContract, { prepayment_id: id });
      await manager.delete(Prepayment, { id });
      return { deleted: true, id };
    });
  }

  confirmContractAllocations(id: number, dto: ConfirmContractAllocationsDto, userId: number) {
    return confirmPrepaymentContractAllocations(this.dataSource, id, dto, userId);
  }

  /** 兼容旧版单水单入口。更换原件须留痕，已分摊的原件须由水单明细更正。 */
  async attachPrepaySlip(id: number, slipUrl: string, userId: number | null = null, bankSerialNo?: string): Promise<Prepayment> {
    const prepay = await savePrepaymentSlip(this.dataSource, id, slipUrl, userId);
    // #214 流水号只写主表这一列，不动水单 revision（明细/分摊留痕逻辑不变）；
    // 不传=不改，传空串=清空（前端有时只换原件、不传流水号）
    if (bankSerialNo !== undefined) {
      const patch = { bank_serial_no: serialNo(bankSerialNo) };
      await this.prepayRepo.update(id, patch);
      Object.assign(prepay, patch);
    }
    return prepay;
  }

  getPrepaymentSlips(id: number) {
    return readPrepaymentSlips(this.dataSource, id);
  }

  savePrepaymentSlipDetail(id: number, dto: PrepaymentSlipDto, userId: number) {
    return savePrepaymentSlip(this.dataSource, id, dto, userId);
  }

  /**
   * 给已登记的预付款挂/换对账单附件（2026-09-20 #145 daisy）。与水单同样只写附件那一列，
   * 金额/余额/日期不动；传空串表示清掉附件（业务传错了要能撤）。
   */
  async attachPrepayStatement(id: number, statementUrl: string): Promise<Prepayment> {
    const p = await this.prepayRepo.findOne({ where: { ...companyWhere(), id } });
    if (!p) throw new NotFoundException(`预付款 #${id} 不存在`);
    const patch = { statement_url: String(statementUrl ?? '').trim() || null };
    await this.prepayRepo.update(id, patch);
    return Object.assign(p, patch);
  }

  /**
   * 给已登记的预付款挂/换发票（2026-10-19 #170 qiao）。只写发票号与发票附件两列，金额/余额/日期不动；
   * 不传=不改，传空串=清除。不做发票号查重（预付的票常与后续对账单上的是同一张）
   */
  async attachPrepayInvoice(id: number, dto: { invoice_no?: string; invoice_url?: string }): Promise<Prepayment> {
    const p = await this.prepayRepo.findOne({ where: { ...companyWhere(), id } });
    if (!p) throw new NotFoundException(`预付款 #${id} 不存在`);
    const patch: Partial<Pick<Prepayment, 'invoice_no' | 'invoice_url'>> = {};
    if (dto.invoice_no !== undefined) patch.invoice_no = String(dto.invoice_no ?? '').trim() || null;
    if (dto.invoice_url !== undefined) patch.invoice_url = String(dto.invoice_url ?? '').trim() || null;
    if (Object.keys(patch).length) await this.prepayRepo.update(id, patch);
    return Object.assign(p, patch);
  }

  // 裸ID→名称:给列表行补 factory_name / contract_no(前端展示体验)
  private async enrichNames(items: any[]): Promise<void> {
    if (!items.length) return;
    const fids = [...new Set(items.map((r) => +r.factory_id).filter(Boolean))];
    if (fids.length) {
      const rows = await this.dataSource.query('SELECT id, COALESCE(short_name, name) nm FROM factory WHERE id IN (?)', [fids]);
      const m = new Map(rows.map((x: any) => [+x.id, x.nm]));
      items.forEach((r) => { r.factory_name = r.factory_id ? m.get(+r.factory_id) ?? null : null; });
    }
    const cids = [...new Set(items.map((r) => +r.contract_id).filter(Boolean))];
    if (cids.length) {
      const rows = await this.dataSource.query('SELECT id, contract_no FROM contract WHERE id IN (?)' + companySql(), [cids]);
      const m = new Map(rows.map((x: any) => [+x.id, x.contract_no]));
      items.forEach((r) => { r.contract_no = r.contract_id ? m.get(+r.contract_id) ?? null : null; });
    }
    await this.applicantNames(items);
  }

  private async applicantNames(items: any[]): Promise<void> {
    // 申请人（2026-08-31 qiao：「用款申请看不到是哪个业务申请的」）。
    // created_by 一直在存，只是从没带出来过——财务审批时不知道该找谁核对。
    // 与上面两段一样走一次性批量查，别在循环里逐条查账号（列表最多 100 行）。
    const uids = [...new Set(items.flatMap((r) => [+r.created_by, +r.allocated_by]).filter(Boolean))];
    // 【无条件赋值，别放进 if 里】早期数据 created_by 可能为空，uids 就是空数组；
    // 若跳过赋值，这些行连 created_by_name 这个键都没有，前端拿到 undefined
    // 而不是 null——列渲染与「查不到就显示 —」的口径就不一致了（单测 UT-PR-NAME-4 实测踩到）
    const nameOf = new Map<number, string>();
    if (uids.length) {
      const rows = await this.dataSource.query(
        "SELECT id, NULLIF(TRIM(real_name), '') nm FROM sys_user WHERE id IN (?)", [uids]);
      for (const x of rows) nameOf.set(+x.id, x.nm);
    }
    // 有经办账号但档案缺姓名时，明确提示管理员维护。
    items.forEach((r) => { r.created_by_name = r.created_by ? nameOf.get(+r.created_by) || '姓名待维护' : null; });
    items.forEach((r) => { if ('allocated_by' in r) r.allocated_by_name = nameOf.get(+r.allocated_by) ?? null; });
  }

  async findPrepayments(factoryId?: number, page = 1, size = 20) {
    size = Math.min(Math.max(Number(size) || 20, 1), 100); page = Math.max(Number(page) || 1, 1); // 分页钳制,防超大 LIMIT / 负 OFFSET
    const where: any = { ...companyWhere(), ...(factoryId && { factory_id: factoryId }) };
    const [items, total] = await this.prepayRepo.findAndCount({
      where,
      skip: (page - 1) * size,
      take: size,
      order: { id: 'DESC' },
    });
    await this.enrichNames(items as any[]);
    // #135 一笔预付挂的全部合同（contract_no 仍是第一张，老列与导出照旧）
    const pids = items.map((x) => +x.id);
    if (pids.length) {
      const summaries: { pid: number; qty: number; has_primary: number; allocated: number }[] = await this.dataSource.query(
        `SELECT v.prepayment_id pid, COUNT(*) qty, MAX(v.slip_key='primary') has_primary,
                COALESCE(SUM(v.allocated_amount),0) allocated
           FROM prepayment_slip_revision v WHERE v.prepayment_id IN (?)
            AND NOT EXISTS (SELECT 1 FROM prepayment_slip_revision newer
                             WHERE newer.prepayment_id=v.prepayment_id AND newer.slip_key=v.slip_key AND newer.revision>v.revision)
         GROUP BY v.prepayment_id`,
        [pids],
      );
      const byId = new Map(summaries.map((r) => [Number(r.pid), r]));
      for (const p of items as any[]) {
        const summary = byId.get(+p.id);
        p.slip_count = Number(summary?.qty ?? 0) + (p.slip_url && !Number(summary?.has_primary) ? 1 : 0);
        p.slip_allocated = Number(summary?.allocated ?? 0);
      }
      const links: any[] = await this.dataSource.query(
        'SELECT pc.prepayment_id pid, pc.contract_id cid, c.contract_no, pc.allocated_amount FROM prepayment_contract pc LEFT JOIN contract c ON c.id = pc.contract_id'
        + ' WHERE pc.prepayment_id IN (?)' + companySql('c') + ' ORDER BY pc.id', [pids]);
      const by = new Map<number, any[]>();
      for (const l of links) { const k = +l.pid; if (!by.has(k)) by.set(k, []); by.get(k)!.push(l); }
      (items as any[]).forEach((x) => {
        const ls = by.get(+x.id) ?? [];
        if (x.contract_id && !ls.some((l) => +l.cid === +x.contract_id)) {
          ls.unshift({ cid: x.contract_id, contract_no: x.contract_no, allocated_amount: null });
        }
        x.contract_ids = ls.map((l) => +l.cid);
        x.contract_nos = ls.map((l) => l.contract_no);
        x.contract_allocations = ls.map((l) => ({
          contract_id: +l.cid, contract_no: l.contract_no,
          amount: l.allocated_amount == null ? (ls.length === 1 ? Number(x.amount) : null) : Number(l.allocated_amount),
        }));
        x.needs_contract_allocation = ls.length > 1 && ls.some((l) => l.allocated_amount == null);
      });
    }
    return { items, total, page, size };
  }

  // 事务内传 manager（B084：持锁时别再从连接池借第二条连接），事务外用注入仓储
  async getContractPrepaymentBalances(factoryId: number, contractIds: number[], excludePrepaymentId?: number) {
    return this.dataSource.transaction('REPEATABLE READ', db =>
      readContractPrepaymentBalances(db, factoryId, contractIds, excludePrepaymentId));
  }

  async getAvailablePrepayBalance(factoryId: number, manager?: EntityManager): Promise<number> {
    const where = { ...companyWhere(), factory_id: factoryId };
    const rows = manager
      ? await manager.find(Prepayment, { where })
      : await this.prepayRepo.find({ where });
    // 余额是 DECIMAL(…,4)：按万分位整数累加再还原。直接浮点相加 0.7+0.1=0.7999…，页面「一键冲抵」按两位小数填 0.80，
    // 反被自己的余额拦下（「冲抵 0.8 超过可用余额 0.80」）；两笔以上有余额的工厂都可能撞上（2026-09-22 复查）
    return rows.reduce((sum, r) => sum + Math.round(+r.balance * 10000), 0) / 10000;
  }

  /**
   * 预付款余额拆解（只读）：工厂跨合同合计 + 指定合同可冲抵估算。
   * 原 GET /payments/prepayments/balance 继续返回纯数字，本方法只服务新建付款申请的横幅与明细。
   */
  async getPrepayBalanceBreakdown(factoryId: number, contractId?: number): Promise<PrepayBalanceBreakdown> {
    const rows: Array<{
      id: number; applicant?: string; pay_date: unknown; amount: unknown; used_amount: unknown;
      balance: unknown; contract_id: number | null; remark: string | null;
    }> = await this.dataSource.query(
      "SELECT p.id,u.real_name AS applicant,DATE_FORMAT(p.pay_date,'%Y-%m-%d') AS pay_date,p.amount,p.used_amount,p.balance,p.contract_id,p.remark FROM prepayment p LEFT JOIN sys_user u ON u.id=p.created_by "
      + 'WHERE p.factory_id=? AND p.balance>0' + companySql('p') + ' ORDER BY p.pay_date ASC,p.id ASC',
      [factoryId],
    );
    if (!rows.length) {
      return { factory_balance: 0, open_count: 0, contract_balance: contractId ? 0 : null, items: [] };
    }
    const ids = rows.map((row) => Number(row.id));
    const links: Array<{ prepayment_id: number; contract_id: number; allocated_amount: unknown }> = await this.dataSource.query(
      'SELECT l.prepayment_id,l.contract_id,l.allocated_amount FROM prepayment_contract l '
      + 'JOIN prepayment p ON p.id=l.prepayment_id WHERE l.prepayment_id IN (?)' + companySql('p'),
      [ids],
    );
    const contractIds = [...new Set([
      ...rows.map((row) => Number(row.contract_id) || 0),
      ...links.map((link) => Number(link.contract_id) || 0),
    ].filter((id) => id > 0))];
    const contracts: Array<{ id: number; contract_no: string }> = contractIds.length
      ? await this.dataSource.query(
        'SELECT c.id,c.contract_no FROM contract c WHERE c.id IN (?) AND c.deleted=0' + companySql('c'),
        [contractIds],
      )
      : [];
    const contractNos = new Map(contracts.map((contract) => [Number(contract.id), contract.contract_no]));
    const linksByPrepay = new Map<number, Array<{ contract_id: number; allocated_amount: unknown }>>();
    for (const link of links) {
      const prepaymentId = Number(link.prepayment_id);
      if (!linksByPrepay.has(prepaymentId)) linksByPrepay.set(prepaymentId, []);
      linksByPrepay.get(prepaymentId)!.push(link);
    }
    const items: PrepayBalanceBreakdownItem[] = [];
    let factoryUnits = 0;
    let contractUnits = 0;
    for (const row of rows) {
      const balance = Number(row.balance) || 0;
      const balanceUnits = Math.round(balance * 10000);
      factoryUnits += balanceUnits;
      const rowLinks = linksByPrepay.get(Number(row.id)) ?? [];
      const linked = [...new Set([
        Number(row.contract_id) || 0,
        ...rowLinks.map((link) => Number(link.contract_id) || 0),
      ].filter((id) => id > 0))];
      const multi = linked.length > 1;
      if (contractId && linked.includes(contractId)) {
        if (!multi) {
          contractUnits += balanceUnits;
        } else {
          const allocation = rowLinks.find((link) => Number(link.contract_id) === contractId)?.allocated_amount;
          const capUnits = allocation != null ? Math.round((Number(allocation) || 0) * 10000) : balanceUnits;
          contractUnits += Math.min(balanceUnits, capUnits);
        }
      }
      items.push({
        id: Number(row.id),
        pay_date: toYmd(row.pay_date),
        ...(row.applicant ? { applicant: row.applicant } : {}),
        amount: r4(Number(row.amount) || 0),
        used_amount: r4(Number(row.used_amount) || 0),
        balance: r4(balance),
        contract_nos: linked.map((id) => contractNos.get(id)).filter((no): no is string => !!no),
        is_multi_contract: multi,
        remark: row.remark ?? null,
      });
    }
    return {
      factory_balance: factoryUnits / 10000,
      open_count: rows.length,
      contract_balance: contractId ? contractUnits / 10000 : null,
      items,
    };
  }

  // ===== 付款申请的闸门（建单 / 改草稿共用，B009/B010/B011）=====
  /**
   * 冲抵预付的三条：不能为负（负数会让实付 > 申请额，付款登记闸门按实付放行就多付了）、
   * 不能超过申请金额、不能超过该工厂可用预付余额。
   */
  private async _assertPrepayOffset(
    factoryId: number, amount: number, prepayOffset: number, manager?: EntityManager,
  ): Promise<void> {
    if (!(prepayOffset >= 0)) throw new BadRequestException('预付款冲抵金额不能为负数');
    const w = (v: number) => Math.round(v * 10000); // 金额比较一律按万分位整数，免得浮点尾差误拦
    if (w(prepayOffset) > w(amount)) {
      throw new BadRequestException('预付款冲抵金额不能超过付款申请金额');
    }
    // Overpayment guard: prepay_offset cannot exceed available balance
    if (prepayOffset > 0) {
      const availableBalance = await this.getAvailablePrepayBalance(factoryId, manager);
      if (w(prepayOffset) > w(availableBalance)) {
        throw new BadRequestException(
          `预付款冲抵金额 ${prepayOffset} 超过可用余额 ${availableBalance.toFixed(2)}`,
        );
      }
    }
  }

  /** 已有回单只能证明付款方。直接来源仍待核对或属于别家公司时，不能据此再次支付。 */
  private async assertSourceCompany(manager: EntityManager, kind: 'reconciliation' | 'payment_request', id: number) {
    const company = currentCompanyId();
    if (!company) return;
    const outside = await manager.query(
      `WITH sources AS (
         SELECT source_kind,source_id FROM company_document_source WHERE BINARY kind=? AND doc_id=?
       ), required_sources AS (
         SELECT source_kind,source_id FROM sources
         UNION ALL
         SELECT e.source_kind,e.source_id FROM sources s
           JOIN company_document_source e ON BINARY e.kind='reconciliation' AND e.doc_id=s.source_id
           WHERE BINARY s.source_kind='reconciliation'
       )
       SELECT 1 FROM required_sources s LEFT JOIN company_document_owner o
         ON BINARY o.kind=s.source_kind AND o.doc_id=s.source_id
       WHERE NOT (o.company_id <=> ?)
         AND NOT (BINARY s.source_kind='sample_garment' AND o.doc_id IS NOT NULL AND o.company_id IS NULL)
       LIMIT 1`, [kind, id, company]);
    if (outside.length) throw new BadRequestException('关联单据的所属公司尚未一致，请先在工作台核实归属');
  }

  /**
   * 挂对账单的付款申请三道闸（事务内锁对账单行，串行化同一对账单的并发建单/改单）：
   *  ① 状态闸门(H8)：仅「已确认」对账单可申请付款——DRAFT/PENDING 未完成二级审批，直接付款会架空超发闸门/发票校验，且付清联动无法落地；
   *  ② 工厂一致性(M4)：申请工厂须与对账单供应商一致，防「按 B 厂扣预付款付 A 厂的账」；工时对账无工厂(factory_id 空)不校验；
   *  ③ 累计申请 ≤ 对账应付（不含已驳回；改草稿时不含本单，excludePrId）。
   * 此前只有 create 过这三道，updatePaymentRequest 一道都没有：1 元草稿过闸后 PATCH 成全额，重复一次就是双倍付款。
   */
  private async _assertReconcileGates(
    manager: EntityManager,
    args: { reconcileId: number; factoryId: number; amount: number; excludePrId?: number },
  ): Promise<Reconciliation> {
    const rec = await manager.findOne(Reconciliation, {
      where: { ...companyWhere(), id: args.reconcileId, deleted: 0 },
      lock: { mode: 'pessimistic_write' },
    });
    if (!rec) throw new NotFoundException(`对账单 #${args.reconcileId} 不存在`);
    await this.assertSourceCompany(manager, 'reconciliation', args.reconcileId);
    if (rec.status !== ReconciliationStatus.CONFIRMED) {
      throw new BadRequestException(
        `对账单 #${args.reconcileId} 未复核确认（当前状态 ${rec.status}），不可申请付款`,
      );
    }
    if (rec.factory_id != null && Number(rec.factory_id) !== Number(args.factoryId)) {
      throw new BadRequestException(
        `付款工厂 #${args.factoryId} 与对账单 #${args.reconcileId} 归属工厂 #${rec.factory_id} 不一致`,
      );
    }
    if (currentCompanyId()) {
      const linked = await manager.query(
        `SELECT p.id FROM payment_request p WHERE p.deleted=0 AND p.approval_status NOT IN ('REJECTED','VOIDED')
           AND NOT (p.company_id <=> ?)
           AND (p.reconcile_id=? OR EXISTS (SELECT 1 FROM payment_request_line l WHERE l.pr_id=p.id
                 AND l.reconcile_id=? AND l.deleted=0 AND l.line_status<>'REJECTED')) LIMIT 1`,
        [currentCompanyId(), args.reconcileId, args.reconcileId],
      );
      if (linked.length) throw new BadRequestException('已有付款申请关联该对账单，请先核实历史付款的所属公司');
    }
    const existing = await manager.find(PaymentRequest, {
      where: { ...companyWhere(), reconcile_id: args.reconcileId, deleted: 0 },
    });
    const headerRequested = existing
      .filter((p) => ![PaymentApprovalStatus.REJECTED, PaymentApprovalStatus.VOIDED].includes(p.approval_status))
      .filter((p) => args.excludePrId == null || Number(p.id) !== Number(args.excludePrId))
      .reduce((s, p) => s + +p.amount, 0);
    // #135 合并付款：一张申请挂多张对账单时单头 reconcile_id 为空、对账单记在明细行上，这部分也算已申请
    const merged: any[] = await manager.query(
      'SELECT COALESCE(SUM(l.amount), 0) s FROM payment_request_line l JOIN payment_request p ON p.id = l.pr_id'
      + ' WHERE l.reconcile_id = ? AND l.deleted = 0 AND l.line_status <> \'REJECTED\' AND p.deleted = 0'
      + ' AND p.approval_status NOT IN (\'REJECTED\',\'VOIDED\') AND p.reconcile_id IS NULL AND p.id <> ?' + companySql('p'),
      [args.reconcileId, args.excludePrId ?? 0]);
    const requested = r4(headerRequested + Number(merged?.[0]?.s ?? 0));
    if (requested + args.amount > +rec.total_amount + 0.01) {
      throw new BadRequestException(
        `累计付款申请 ${(requested + args.amount).toFixed(2)} 超过对账应付 ${(+rec.total_amount).toFixed(2)}（已申请 ${requested.toFixed(2)}，本次 ${args.amount}）`,
      );
    }
    return rec;
  }

  // ——————————————————————————————————————————
  // Payment Request
  // ——————————————————————————————————————————
  private async directPaymentContract(manager: EntityManager, contractId: number | null | undefined,
    factoryId: number, type: ReconcileType, hasReconciliation: boolean): Promise<number | null> {
    if (contractId == null) return null;
    if (type !== ReconcileType.CONTRACT || hasReconciliation) {
      throw new BadRequestException('仅未选对账单的合同付款可以直接指定合同');
    }
    const rows = await manager.query(
      'SELECT id FROM contract WHERE id = ? AND factory_id = ? AND deleted = 0' + companySql() + ' FOR SHARE', [contractId, factoryId]);
    if (!rows.length) throw new BadRequestException('所选合同不存在或不属于当前工厂');
    return Number(contractId);
  }

  async createPaymentRequest(dto: CreatePaymentRequestDto, createdBy: number): Promise<PaymentRequest> {
    // #157：按行填费用时，单头金额以各行合计为准（前端传的 amount 只作展示）
    const lines = this._normLines(dto.type, dto.lines);
    // #135：一张申请挂多张对账单（同一家供应商），金额 = 各行合计；只挑了一张就走原来的单张路子
    const recLines = this._normRecLines(dto.type, dto.reconcile_lines);
    if (lines && recLines) throw new BadRequestException('费用明细与对账单不能放在同一张申请里');
    const singleRecId = recLines?.length === 1 ? recLines[0].reconcile_id : (dto.reconcile_id ?? null);
    const multiRec = recLines && recLines.length > 1 ? recLines : null;
    const amount = lines ? sum4(lines) : recLines ? sum4(recLines) : Number(dto.amount);
    const prepayOffset = dto.prepay_offset ?? 0;
    await this._assertPrepayOffset(dto.factory_id, amount, prepayOffset);

    const prefix = dto.type === ReconcileType.NO_CONTRACT
      ? `${NUM_PREFIX.PAYMENT}-NC`
      : NUM_PREFIX.PAYMENT;
    const pr_no = await this.numbering.next(prefix); // Redis 发号,置于事务外

    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const directContractId = await this.directPaymentContract(manager, dto.contract_id, dto.factory_id,
        dto.type, !!singleRecId || !!multiRec);
      // 分批付款·超付拦截（设计稿 G4）：锁定对账单行,串行化同一对账单的并发付款申请,
      // 避免「先查后写」竞态下两笔并发申请双双通过导致累计超付。
      let contractRow: { account_period_days: number | null; due_date: string | null } | null = null;
      // 从对账单带出的款号：结算单按款号归集所有相关付款要靠它（2026-08-08 King 反馈）。
      // 此前只有手填的 dto.related_style_no，合同类付款一律为空，结算那边自然一条也带不出来。
      let recStyleNo: string | null = null;
      const multiRecs: Reconciliation[] = [];
      if (multiRec) {
        // 逐张过三道闸（按 id 升序加锁，防并发死锁）；账期取第一张合同的，到期日取最早的那张
        for (const l of [...multiRec].sort((a, b) => a.reconcile_id - b.reconcile_id)) {
          multiRecs.push(await this._assertReconcileGates(manager, {
            reconcileId: l.reconcile_id, factoryId: dto.factory_id, amount: l.amount,
          }));
        }
        const cids = [...new Set(multiRecs.map((r) => Number(r.contract_id)).filter(Boolean))];
        if (cids.length) {
          const rows: any[] = await manager.query(
            'SELECT account_period_days, due_date FROM contract WHERE id IN (?) AND deleted = 0' + companySql() + ' ORDER BY due_date IS NULL, due_date', [cids]);
          contractRow = rows?.[0] ?? null;
        }
        recStyleNo = [...new Set(multiRecs.map((r) => r.style_no).filter(Boolean))].join('、').slice(0, 200) || null;
      } else if (singleRecId) {
        // 三道闸（状态/工厂一致/累计≤应付）与改草稿共用一份，见 _assertReconcileGates
        const rec = await this._assertReconcileGates(manager, {
          reconcileId: singleRecId, factoryId: dto.factory_id, amount,
        });
        recStyleNo = rec.style_no ?? null;
        // 账期/到期日从合同带入（设计稿 06：账期取合同结算条款；到期日=出货日+账期，可人工改）
        if (rec.contract_id) {
          const rows = await manager.query(
            'SELECT account_period_days, due_date FROM contract WHERE id = ? AND deleted = 0' + companySql(), [rec.contract_id],
          );
          contractRow = rows?.[0] ?? null;
        }
      }

      const pr = manager.create(PaymentRequest, {
        ...companyWhere(),
        pr_no,
        type: dto.type,
        reconcile_id: multiRec ? null : singleRecId,
        contract_id: directContractId,
        factory_id: dto.factory_id,
        amount,
        prepay_offset: prepayOffset,
        actual_pay: +(amount - prepayOffset).toFixed(4),
        account_period_days: dto.account_period_days ?? contractRow?.account_period_days ?? null,
        due_date: (dto.due_date ?? contractRow?.due_date ?? null) as any,
        approval_status: PaymentApprovalStatus.DRAFT,
        description: dto.description ?? null,
        created_by: createdBy,
        bank_serial_no: serialNo(dto.bank_serial_no), // #214
        bank_name: dto.bank_name ?? null,
        bank_account: dto.bank_account ?? null,
        invoice_no: dto.invoice_no ?? null,     // #92：非合同付款自行登记发票
        invoice_url: dto.invoice_url ?? null,
        related_style_no: dto.related_style_no ?? recStyleNo ?? null, // 手填优先，没填就用对账单的款号
      });
      const saved = await manager.save(pr);
      // 明细行：按行填的逐行落；只给了一个金额的（合同付款 / 老页面）由单头生成唯一一行
      if (lines) {
        await this._insertLines(manager, saved, lines, createdBy);
      } else if (multiRec) {
        await this._insertRecLines(manager, saved, multiRec, multiRecs, createdBy);
      } else {
        await manager.save(PaymentRequestLine, manager.create(PaymentRequestLine, singleLineOf(saved, PrLineStatus.DRAFT)));
      }
      return saved;
    });
  }

  // ===== #135 合并付款助手 =====
  /** 校验对账单行：只给合同付款用；同一张对账单不能挑两次；金额 > 0 */
  private _normRecLines(type: string | undefined, rl: Array<{ reconcile_id: number; amount: number }> | undefined) {
    if (rl === undefined || rl === null) return null;
    if (type !== ReconcileType.CONTRACT) throw new BadRequestException('挑对账单只用于合同付款');
    if (!rl.length) throw new BadRequestException('至少挑一张对账单');
    const seen = new Set<number>();
    return rl.map((l, i) => {
      const rid = Number(l.reconcile_id);
      if (!(rid > 0)) throw new BadRequestException(`第 ${i + 1} 张对账单编号不对`);
      if (seen.has(rid)) throw new BadRequestException(`对账单 #${rid} 挑了两次`);
      seen.add(rid);
      const amount = Number(l.amount);
      if (!(amount > 0)) throw new BadRequestException(`第 ${i + 1} 张对账单：本次申请金额须大于 0`);
      return { reconcile_id: rid, amount: r4(amount) };
    });
  }

  /** 合并付款的对账单行：每张对账单一行，按挑选顺序编行号 */
  private async _insertRecLines(
    manager: EntityManager, pr: PaymentRequest, rl: Array<{ reconcile_id: number; amount: number }>,
    recs: Reconciliation[], createdBy: number,
  ): Promise<void> {
    const byId = new Map(recs.map((r) => [Number(r.id), r]));
    await manager.save(PaymentRequestLine, rl.map((l, i) => manager.create(PaymentRequestLine, {
      pr_id: pr.id, line_no: i + 1, line_type: PrLineType.RECONCILE, reconcile_id: l.reconcile_id,
      style_no: byId.get(l.reconcile_id)?.style_no ?? null, amount: l.amount,
      line_status: PrLineStatus.DRAFT, created_by: createdBy,
    })));
  }

  /**
   * 挑对账单用：某工厂已确认、还没申请满的对账单（已申请 = 单头挂的 + 合并申请明细行挂的，不含驳回）。
   * #135 daisy：主标几十款，一家供应商一张付款申请就行。
   */
  async findPayableReconciliations(factoryId: number) {
    if (!(Number(factoryId) > 0)) throw new BadRequestException('请先选工厂');
    const rows: any[] = await this.dataSource.query(
      `SELECT r.id, r.reconcile_no, r.style_no, r.total_amount, r.invoice_no, r.created_at, c.contract_no,
              COALESCE((SELECT SUM(p.amount) FROM payment_request p
                         WHERE p.reconcile_id = r.id AND p.deleted = 0 AND p.approval_status NOT IN ('REJECTED','VOIDED')${companySql('p')}), 0)
            + COALESCE((SELECT SUM(l.amount) FROM payment_request_line l JOIN payment_request p ON p.id = l.pr_id
                         WHERE l.reconcile_id = r.id AND l.deleted = 0 AND l.line_status <> 'REJECTED'
                           AND p.deleted = 0 AND p.approval_status NOT IN ('REJECTED','VOIDED') AND p.reconcile_id IS NULL${companySql('p')}), 0) AS requested
         FROM reconciliation r LEFT JOIN contract c ON c.id = r.contract_id${companySql('c')}
        WHERE r.factory_id = ?${companySql('r')} AND r.status = 'CONFIRMED' AND r.deleted = 0
        ORDER BY r.id DESC LIMIT 300`, [factoryId]);
    return rows
      .map((r) => {
        const total = Number(r.total_amount) || 0;
        const requested = Number(r.requested) || 0;
        return { ...r, total_amount: total, requested: r4(requested), remaining: r4(total - requested) };
      })
      .filter((r) => r.remaining > 0.005);
  }

  // ===== #157 明细行助手 =====
  /** 校验并规整前端传来的费用行；没传返回 null（走单金额老路）。只有非合同付款能按行填 */
  private _normLines(type: string | undefined, lines: PrLineDto[] | undefined): PrLineDto[] | null {
    if (lines === undefined || lines === null) return null;
    if (type !== ReconcileType.NO_CONTRACT) {
      throw new BadRequestException('按行填写费用只用于非合同付款；合同付款请按对账单申请');
    }
    if (!lines.length) throw new BadRequestException('至少要有一行费用');
    return lines.map((l, i) => {
      const name = String(l.expense_name ?? '').trim();
      if (!name) throw new BadRequestException(`第 ${i + 1} 行：请填写费用名称`);
      const amount = Number(l.amount);
      if (!(amount > 0)) throw new BadRequestException(`第 ${i + 1} 行：金额须大于 0`);
      const t = (v: unknown) => String(v ?? '').trim() || undefined;
      return {
        expense_name: name, amount: r4(amount), period: t(l.period), style_no: t(l.style_no),
        invoice_no: t(l.invoice_no), invoice_url: t(l.invoice_url), remark: t(l.remark),
      };
    });
  }

  /** 草稿建单/改单时整批落行（行号从 1 起）。行上带发票的先查重 */
  private async _insertLines(manager: EntityManager, pr: PaymentRequest, lines: PrLineDto[], createdBy: number): Promise<void> {
    for (const no of new Set(lines.map((l) => l.invoice_no).filter(Boolean))) {
      await this._assertInvoiceFree(manager, +pr.id, no as string);
    }
    await manager.save(PaymentRequestLine, lines.map((l, i) => manager.create(PaymentRequestLine, {
      pr_id: pr.id, line_no: i + 1, line_type: PrLineType.EXPENSE,
      expense_name: l.expense_name, period: l.period ?? null, style_no: l.style_no ?? null, amount: l.amount,
      invoice_no: l.invoice_no ?? null, invoice_url: l.invoice_url ?? null, remark: l.remark ?? null,
      line_status: PrLineStatus.DRAFT, created_by: createdBy,
    })));
  }

  /**
   * 行发票查重（防重复付款）：同一张票可以挂在本单的多行上（一票多行），
   * 但不能再出现在别的付款申请的行上，也不能是别的对账单已登记的票（本单关联的对账单除外）。
   */
  private async _assertInvoiceFree(manager: EntityManager, prId: number, invoiceNo: string): Promise<void> {
    const no = String(invoiceNo ?? '').trim();
    if (!no) return;
    const splitOwner = await lockPurchaseInvoiceNumber(manager, no);
    const other = await manager.query(
      'SELECT p.pr_no,p.company_id FROM payment_request_line l JOIN payment_request p ON p.id = l.pr_id'
      + ' WHERE l.invoice_no = ? AND l.deleted = 0 AND p.deleted = 0 AND p.approval_status <> \'VOIDED\' AND l.pr_id <> ? LIMIT 1 FOR UPDATE', [no, prId]);
    if (other?.length && currentCompanyId() && Number(other[0].company_id) !== currentCompanyId()) throw new BadRequestException('该发票已登记在其他付款申请，请核对');
    if (other?.length) throw new BadRequestException(`发票号 ${no} 已登记在付款申请 ${other[0].pr_no}（防重复付款）`);
    const rec = await manager.query(
      'SELECT reconcile_no,company_id FROM reconciliation WHERE (invoice_no = ? OR id=?) AND deleted = 0 AND id NOT IN'
      + ' (SELECT reconcile_id FROM payment_request_line WHERE pr_id = ? AND reconcile_id IS NOT NULL AND deleted = 0) LIMIT 1 FOR UPDATE',
      [no, splitOwner, prId]);
    if (rec?.length && currentCompanyId() && Number(rec[0].company_id) !== currentCompanyId()) throw new BadRequestException('该发票已登记在其他对账单，请核对');
    if (rec?.length) throw new BadRequestException(`发票号 ${no} 已登记在对账单 ${rec[0].reconcile_no}（防重复付款）`);
  }

  /** 锁住单头再操作行（追加/撤回/审批/驳回共用） */
  private async _lockPr(manager: EntityManager, id: number): Promise<PaymentRequest> {
    const pr = await manager.findOne(PaymentRequest, { where: { ...companyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
    if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
    return pr;
  }

  /**
   * #157 批准后追加一行（qiao：每月一笔国际快递费记在同一张单上）。
   * 只给非合同付款、已批准/已付款、未结束的单；建单人和财务/管理员能加（老板 10-07 按方案推荐项开工）。
   * 追加的行是「待审批」，单独审批；批准前不进应付，已批准的部分照常付款。
   */
  async appendLine(id: number, dto: PrLineDto, user: { id: number; role?: string }): Promise<PaymentRequestLine> {
    const [line] = this._normLines(ReconcileType.NO_CONTRACT, [dto])!;
    return this.dataSource.transaction(async (manager) => {
      const pr = await this._lockPr(manager, id);
      if (pr.type !== ReconcileType.NO_CONTRACT) {
        throw new BadRequestException('追加费用行只用于非合同付款');
      }
      if (![PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID].includes(pr.approval_status)) {
        throw new BadRequestException('批准后才能追加行；草稿请点「编辑」直接加行，待审批的请先审批');
      }
      if (pr.closed_at) throw new BadRequestException('这张申请已结束，不能再追加；请新建一张');
      const privileged = isAdminRole(user.role) || user.role === UserRole.FINANCE;
      if (!privileged && Number(pr.created_by) !== Number(user.id)) {
        throw new ForbiddenException('只能在自己创建的付款申请上追加');
      }
      await this._assertInvoiceFree(manager, +pr.id, line.invoice_no as string);
      const [{ mx }] = await manager.query(
        'SELECT COALESCE(MAX(line_no), 0) mx FROM payment_request_line WHERE pr_id = ?', [pr.id]);
      const now = new Date();
      const saved = await manager.save(PaymentRequestLine, manager.create(PaymentRequestLine, {
        pr_id: pr.id, line_no: Number(mx) + 1, line_type: PrLineType.EXPENSE,
        expense_name: line.expense_name, period: line.period ?? null, style_no: line.style_no ?? null, amount: line.amount,
        invoice_no: line.invoice_no ?? null, invoice_url: line.invoice_url ?? null, remark: line.remark ?? null,
        line_status: PrLineStatus.APPROVED, added_after_approval: 1,
        approved_by: user.id, approved_at: now, created_by: user.id,
      }));
      const prevPayable = pr.actual_pay != null ? +pr.actual_pay : r4(+pr.amount - +(pr.prepay_offset ?? 0));
      pr.amount = r4(+pr.amount + line.amount);
      pr.actual_pay = r4(prevPayable + line.amount);
      if (pr.approval_status === PaymentApprovalStatus.PAID && r4(pr.actual_pay - +(pr.paid_total ?? 0)) > 0.005) {
        pr.approval_status = PaymentApprovalStatus.APPROVED;
      }
      await manager.save(PaymentRequest, pr);
      return saved;
    });
  }

  /** 撤回批准后追加、还没审批的行（加错了）。追加人本人或财务/管理员 */
  async withdrawLine(id: number, lineId: number, user: { id: number; role?: string }): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const pr = await this._lockPr(manager, id);
      if (pr.approval_status === PaymentApprovalStatus.VOIDED) throw new BadRequestException('已作废的申请不能撤回明细');
      const line = await manager.findOne(PaymentRequestLine, { where: { id: lineId, pr_id: id, deleted: 0 } });
      if (!line) throw new NotFoundException(`明细行 #${lineId} 不存在`);
      if (line.line_status !== PrLineStatus.PENDING || !line.added_after_approval) {
        throw new BadRequestException('只有批准后追加、还没审批的行可以撤回');
      }
      const privileged = isAdminRole(user.role) || user.role === UserRole.FINANCE;
      if (!privileged && Number(line.created_by) !== Number(user.id)) {
        throw new ForbiddenException('只能撤回自己追加的行');
      }
      await manager.update(PaymentRequestLine, { id: line.id }, { deleted: 1 });
      pr.amount = r4(+pr.amount - +line.amount);
      pr.pending_line_count = Math.max(0, Number(pr.pending_line_count ?? 0) - 1);
      await manager.save(PaymentRequest, pr);
    });
  }

  /** 给某一行传/换发票：只动这一行的发票号与附件，不碰金额与状态（与 #155 单头补传同一口径） */
  async attachLineInvoice(id: number, lineId: number, dto: AttachLineInvoiceDto): Promise<PaymentRequestLine> {
    return this.dataSource.transaction(async (manager) => {
      const pr = await this._lockPr(manager, id);
      if ([PaymentApprovalStatus.REJECTED, PaymentApprovalStatus.VOIDED].includes(pr.approval_status)) throw new BadRequestException('已驳回或已作废的申请不能传发票');
      const line = await manager.findOne(PaymentRequestLine, { where: { id: lineId, pr_id: id, deleted: 0 } });
      if (!line) throw new NotFoundException(`明细行 #${lineId} 不存在`);
      if (line.line_status === PrLineStatus.REJECTED) throw new BadRequestException('已驳回的行不能传发票');
      const patch: Partial<PaymentRequestLine> = {};
      if (dto.invoice_no !== undefined) patch.invoice_no = String(dto.invoice_no).trim() || null;
      if (dto.invoice_url !== undefined) patch.invoice_url = String(dto.invoice_url).trim() || null;
      if (patch.invoice_no) await this._assertInvoiceFree(manager, +pr.id, patch.invoice_no);
      if (Object.keys(patch).length) await manager.update(PaymentRequestLine, { id: line.id }, patch);
      return { ...line, ...patch } as PaymentRequestLine;
    });
  }

  /** 结束本单（财务）：已付清、没有待审批的行；之后不能再追加（长期挂着的按月费用单收尾用） */
  async closeRequest(id: number, userId: number): Promise<PaymentRequest> {
    return this.dataSource.transaction(async (manager) => {
      const pr = await this._lockPr(manager, id);
      if (pr.closed_at) throw new BadRequestException('这张申请已经结束了');
      if (pr.approval_status !== PaymentApprovalStatus.PAID) throw new BadRequestException('付清后才能结束本单');
      if (Number(pr.pending_line_count ?? 0) > 0) throw new BadRequestException('还有待审批的行，先审批或撤回后再结束');
      pr.closed_at = new Date();
      pr.closed_by = userId;
      return manager.save(PaymentRequest, pr);
    });
  }

  // ===== 分批付款（设计稿 06 v1.1）：多次付款自动累计已付/未付，余额=0 整单转已付清 =====
  async addPaymentRecord(id: number, dto: AddPaymentRecordDto, userId: number) {
    // 水单必填(P3#40/对账E2):付款动作必须留水单凭证
    if (!dto?.slip_url) throw new BadRequestException('请上传银行水单后再登记付款');
    // B057：控制器此前 body 是 any，"5000" 这种字符串会让 paidTotal + amount 变成字符串拼接；
    // 现在 DTO 已 @Type(() => Number)，这里再显式转数，service 单独被调用时也不吃字符串
    const amount = Number(dto.amount);
    if (!(amount > 0)) throw new BadRequestException('本次付款金额须大于 0');
    if (!dto.pay_date) throw new BadRequestException('请选择付款日期'); // '' 写 DATE NOT NULL 列必 500，前置拦截（举一反三 B8）
    if (!isRealYmd(dto.pay_date)) throw new BadRequestException('付款日期格式不正确（应为 YYYY-MM-DD）'); // B127
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const pr = await manager.findOne(PaymentRequest, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' }, // 串行化同一申请的并发付款，防累计超付
      });
      if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
      if (pr.approval_status !== PaymentApprovalStatus.APPROVED) {
        throw new BadRequestException(
          pr.approval_status === PaymentApprovalStatus.PAID
            ? '该付款申请已付清，不可再付款'
            : '只有已审批状态才可登记付款',
        );
      }
      await this.assertSourceCompany(manager, 'payment_request', +pr.id);
      const payable = +(pr.actual_pay ?? pr.amount); // 应付总额
      const paidTotal = +(pr.paid_total ?? 0);
      if (paidTotal + amount > payable + 0.01) {
        throw new BadRequestException(
          `本次付款后累计 ${(paidTotal + amount).toFixed(2)} 超过应付总额 ${payable.toFixed(2)}（已付 ${paidTotal.toFixed(2)}）`,
        );
      }

      if (pr.type === ReconcileType.CONTRACT) await lockPaymentFactory(manager, Number(pr.factory_id));
      const record = await manager.save(PaymentRecord, manager.create(PaymentRecord, {
        pr_id: id,
        pay_method: dto.pay_method || 'BANK', // '' 写 ENUM 列 1265（举一反三 B8）
        pay_date: dto.pay_date,
        amount: +amount.toFixed(4),
        slip_url: dto.slip_url ?? null,
        bank_serial_no: serialNo(dto.bank_serial_no), // #214 该笔水单流水号
        remark: dto.remark ?? null,
        created_by: userId,
      }));

      pr.paid_total = +(paidTotal + amount).toFixed(4);
      // 余额=0（±0.01）→ 整单转已付清 + 联动对账单已付款
      if (payable - pr.paid_total <= 0.01) {
        pr.approval_status = PaymentApprovalStatus.PAID;
        pr.paid_by = userId;
        pr.slip_uploaded_at = new Date();
        if (dto.slip_url) pr.slip_url = dto.slip_url;
        // #214 付清时单头同步这张水单的流水号（与 slip_url 同口径：只记最后一张）
        if (dto.bank_serial_no !== undefined) pr.bank_serial_no = serialNo(dto.bank_serial_no);
        await this._syncPaidReconciles(manager, pr);
      }
      const saved = await manager.save(PaymentRequest, pr);
      return { record, request: saved, paid_total: +saved.paid_total, balance: +(payable - +saved.paid_total).toFixed(4) };
    });
  }

  async getPaymentRecords(id: number) {
    if (currentCompanyId() && !await this.prRepo.existsBy({ ...companyWhere(), id, deleted: 0 })) {
      throw new NotFoundException('当前公司下未找到该付款申请');
    }
    return this.recordRepo.find({ where: { pr_id: id }, order: { id: 'ASC' } });
  }

  // 付款申请列表检索。入参原为 10 个散参，收敛为 DTO（加 reconcile_id 反查时顺手重构）；
  // DTO 键是 snake_case（对齐前端 query），这里解构改回驼峰仅为行内可读，条件语义不变。
  /** #167 申请人下拉：提过付款申请的人（去重，带姓名），按档案姓名排序 */
  async listApplicants(): Promise<Array<{ id: number; name: string }>> {
    const rows: any[] = (await this.dataSource.query(
      `SELECT DISTINCT p.created_by AS id, NULLIF(TRIM(u.real_name), '') AS name
         FROM payment_request p LEFT JOIN sys_user u ON u.id = p.created_by
        WHERE p.deleted = 0 AND p.created_by IS NOT NULL${companySql('p')}`)) ?? [];
    return rows
      .map((r) => ({ id: Number(r.id), name: String(r.name || '姓名待维护') }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }

  async findPaymentRequests(query: QueryPaymentRequestDto = {}) {
    const {
      factory_id: factoryId, approval_status: approvalStatus, reconcile_id: reconcileId,
      start_date: startDate, end_date: endDate, due_start: dueStart, due_end: dueEnd,
      paid_start: paidStart, paid_end: paidEnd, created_by: createdBy,
    } = query;
    let { page = 1, size = 20 } = query;
    const where: any = { ...companyWhere(), deleted: 0 };
    if (factoryId) where.factory_id = factoryId;
    if (createdBy) where.created_by = createdBy; // #167 按申请人筛
    if (approvalStatus) where.approval_status = approvalStatus;
    // 对账→付款申请反查（关联单据 chip）。#135 合并申请（单头不挂、明细行挂）也要查得到
    let mergedIds: number[] = [];
    if (reconcileId) {
      where.reconcile_id = reconcileId;
      const rows: any[] = await this.dataSource.query(
        'SELECT DISTINCT pr_id FROM payment_request_line WHERE reconcile_id = ? AND deleted = 0', [reconcileId]);
      mergedIds = (rows ?? []).map((r) => Number(r.pr_id)).filter(Boolean);
    }
    // 供应商(工厂)+申请日期组合检索（付款申请设计稿 检索区）
    if (startDate && endDate) {
      where.created_at = Between(`${startDate} 00:00:00`, `${endDate} 23:59:59`);
    } else if (startDate) {
      where.created_at = MoreThanOrEqual(`${startDate} 00:00:00`);
    } else if (endDate) {
      where.created_at = LessThanOrEqual(`${endDate} 23:59:59`);
    }
    // 到期日范围（设计稿 06 应付汇总筛选）
    if (dueStart && dueEnd) where.due_date = Between(dueStart, dueEnd);
    else if (dueStart) where.due_date = MoreThanOrEqual(dueStart);
    else if (dueEnd) where.due_date = LessThanOrEqual(dueEnd);
    // 付款日范围(P3#40/对账A3:检索维度切换——按实际付款时间 slip_uploaded_at)
    if (paidStart && paidEnd) where.slip_uploaded_at = Between(`${paidStart} 00:00:00`, `${paidEnd} 23:59:59`);
    else if (paidStart) where.slip_uploaded_at = MoreThanOrEqual(`${paidStart} 00:00:00`);
    else if (paidEnd) where.slip_uploaded_at = LessThanOrEqual(`${paidEnd} 23:59:59`);

    size = Math.min(Math.max(Number(size) || 20, 1), 100); page = Math.max(Number(page) || 1, 1); // 分页钳制
    // #157：「待审批」也要列出批准后追加了行、行还没审的单（单头仍是已批准/已付款）
    let variants: any[] = approvalStatus === PaymentApprovalStatus.PENDING
      ? [where, { ...where, approval_status: In([PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID]), pending_line_count: MoreThan(0) }]
      : [where];
    if (mergedIds.length) {
      variants = variants.flatMap((v) => {
        const { reconcile_id: _r, ...rest } = v;
        return [v, { ...rest, id: In(mergedIds) }];
      });
    }
    const whereArg = variants.length === 1 ? variants[0] : variants;
    const [items, total] = await this.prRepo.findAndCount({
      where: whereArg,
      skip: (page - 1) * size,
      take: size,
      order: { id: 'DESC' },
    });
    await this.enrichNames(items as any[]);
    await attachSupplierInvoices(this.dataSource, items);
    return { items, total, page, size };
  }

  // ——————————————————————————————————————————
  // 工厂账单（2026-08-11 qiao：「可以按工厂名称，下载EXCEL文件，拉出这个公司的所有账单吗」）
  // ——————————————————————————————————————————
  /**
   * 一次取齐一家工厂的往来账：付款申请 + 每笔实付记录 + 预付款 + 对账单 + 汇总。
   *
   * 【为什么单开接口，不让前端循环调列表】列表分页上限 100，而「某张付款申请下的实付记录」
   * 只有 `requests/:id/records` 这条按 ID 取的接口——前端要拼账单就是 N+1 次请求。
   * 今天全库才 5 张申请看不出问题，一家供应商做满一年就是几百张，浏览器要发几百个请求。
   *
   * 【日期区间的口径】三类单据各按自己的自然日期过滤：付款申请按**申请日期**（created_at，
   * 与列表检索同一口径）、预付款按**付款日期**（pay_date）、对账单按**创建日期**。
   * 口径原样回给前端写进表头——否则业务拿着一份「7月账单」，不知道 7 月指的是谁的 7 月。
   *
   * 【合计只算数得上的那些】已驳回的申请一律不进合计（但明细里照列，否则对不上条数）；
   * 「应付/未付」只算**已批准+已付款**——草稿和待审批还不构成欠款，混进去会把应付虚高。
   */
  async getFactoryStatement(factoryId: number, startDate?: string, endDate?: string) {
    for (const value of [startDate, endDate]) {
      if (!value) continue;
      const date = new Date(value + 'T00:00:00Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value)
        throw new BadRequestException('请输入有效日期');
    }
    if (startDate && endDate && startDate > endDate) throw new BadRequestException('开始日期不能晚于结束日期');
    const [factory] = await this.dataSource.query(
      'SELECT id, name, short_name, factory_no, display_no FROM factory WHERE id = ?', [factoryId],
    );
    if (!factory) throw new NotFoundException(`工厂 #${factoryId} 不存在`);

    // datetime 列要带时分秒（否则 `2026-08-11` 会把当天 00:00 之后的全漏掉），date 列不能带
    const dtRange = () => {
      if (startDate && endDate) return Between(`${startDate} 00:00:00`, `${endDate} 23:59:59`);
      if (startDate) return MoreThanOrEqual(`${startDate} 00:00:00`);
      if (endDate) return LessThanOrEqual(`${endDate} 23:59:59`);
      return undefined;
    };
    const dRange = () => {
      if (startDate && endDate) return Between(startDate, endDate);
      if (startDate) return MoreThanOrEqual(startDate);
      if (endDate) return LessThanOrEqual(endDate);
      return undefined;
    };

    const prWhere: any = { ...companyWhere(), factory_id: factoryId, deleted: 0 };
    const dt = dtRange();
    if (dt) prWhere.created_at = dt;
    const requests: any[] = await this.prRepo.find({ where: prWhere, order: { id: 'ASC' } });

    await this.applicantNames(requests);
    const prepayWhere: any = { ...companyWhere(), factory_id: factoryId };
    const d = dRange();
    if (d) prepayWhere.pay_date = d;
    const prepayments: any[] = await this.prepayRepo.find({ where: prepayWhere, order: { id: 'ASC' } });

    const recWhere: any = { ...companyWhere(), factory_id: factoryId, deleted: 0 };
    if (dt) recWhere.created_at = dt;
    const reconciliations: any[] = await this.reconcileRepo.find({ where: recWhere, order: { id: 'ASC' } });

    // 实付记录一次取回按 pr_id 归位（N+1 就是在这里省掉的）
    const prIds = requests.map((r) => +r.id);
    const records: any[] = prIds.length
      ? await this.recordRepo.find({ where: { pr_id: In(prIds) }, order: { id: 'ASC' } })
      : [];
    const byPr = new Map<number, any[]>();
    for (const rec of records) {
      const k = +rec.pr_id;
      if (!byPr.has(k)) byPr.set(k, []);
      byPr.get(k)!.push(rec);
    }

    // 付款申请上补对账单号/合同号/款号：账单要能顺着单号往回查，只给个 reconcile_id 没法用
    const recIds = [...new Set(requests.map((r) => +r.reconcile_id).filter(Boolean))];
    const recMeta = new Map<number, any>();
    if (recIds.length) {
      const rows = await this.dataSource.query(
        'SELECT r.id, r.reconcile_no, r.style_no, c.contract_no FROM reconciliation r'
        + ' LEFT JOIN contract c ON c.id = r.contract_id' + companySql('c') + ' WHERE r.id IN (?)' + companySql('r'), [recIds],
      );
      rows.forEach((x: any) => recMeta.set(+x.id, x));
    }
    // #135 合并申请：单头不挂对账单，对账单号/合同号从明细行汇总
    const mergedPrIds = requests.filter((r) => !r.reconcile_id).map((r) => +r.id);
    const mergedMeta = new Map<number, { recs: string[]; contracts: string[] }>();
    if (mergedPrIds.length) {
      const rows: any[] = await this.dataSource.query(
        'SELECT l.pr_id, r.reconcile_no, c.contract_no FROM payment_request_line l JOIN reconciliation r ON r.id = l.reconcile_id'
        + ' LEFT JOIN contract c ON c.id = r.contract_id' + companySql('c') + ' WHERE l.pr_id IN (?) AND l.deleted = 0 AND l.reconcile_id IS NOT NULL' + companySql('r') + ' ORDER BY l.line_no',
        [mergedPrIds]);
      for (const x of rows ?? []) {
        const k = +x.pr_id;
        if (!mergedMeta.has(k)) mergedMeta.set(k, { recs: [], contracts: [] });
        const m = mergedMeta.get(k)!;
        if (x.reconcile_no) m.recs.push(x.reconcile_no);
        if (x.contract_no) m.contracts.push(x.contract_no);
      }
    }
    requests.forEach((r) => {
      const meta = r.reconcile_id ? recMeta.get(+r.reconcile_id) : null;
      const mm = r.reconcile_id ? null : mergedMeta.get(+r.id);
      r.reconcile_no = meta?.reconcile_no ?? (mm?.recs.length ? mm.recs.join('、') : null);
      r.contract_no = meta?.contract_no ?? (mm?.contracts.length ? mm.contracts.join('、') : null);
      r.style_no = r.related_style_no || meta?.style_no || null;
      r.records = byPr.get(+r.id) ?? [];
      // B008：markPaid 现在会同步补一条实付记录；但在此之前「确认付款」只写 paid_total 不留流水，
      // 这些历史已付清单据若只按流水合计，账单上会全额躺在「未付」里。状态 PAID 就是付清了——
      // 没有流水的按 paid_total（早期为空则按应付）计已付，不让供应商拿着账单来要一笔已经付过的钱。
      const recordSum = (r.records as any[]).reduce((sn: number, x: any) => sn + (Number(x.amount) || 0), 0);
      const payableOf = r.actual_pay != null ? Number(r.actual_pay) || 0 : (Number(r.amount) || 0) - (Number(r.prepay_offset) || 0);
      const paidNoRecords = r.approval_status === PaymentApprovalStatus.PAID ? (Number(r.paid_total) || payableOf) : 0;
      r.paid_sum = +((r.records as any[]).length ? recordSum : paidNoRecords).toFixed(2);
    });

    // 预付款/对账单的合同号
    const withContract = [...prepayments, ...reconciliations, ...requests.filter((r) => r.contract_id)];
    const cIds = [...new Set(withContract.map((r) => +r.contract_id).filter(Boolean))];
    if (cIds.length) {
      const rows = await this.dataSource.query('SELECT id, contract_no FROM contract WHERE id IN (?)' + companySql(), [cIds]);
      const m = new Map(rows.map((x: any) => [+x.id, x.contract_no]));
      withContract.forEach((r) => {
        r.contract_no = r.contract_id ? m.get(+r.contract_id) ?? null : null;
      });
    }

    const n = (v: unknown) => Number(v) || 0;
    const r2 = (x: number) => +x.toFixed(2);
    const activeRequests = requests.filter(r => ![PaymentApprovalStatus.REJECTED, PaymentApprovalStatus.VOIDED].includes(r.approval_status));
    const owed = requests.filter(
      (r) => r.approval_status === PaymentApprovalStatus.APPROVED || r.approval_status === PaymentApprovalStatus.PAID,
    );
    const payableTotal = r2(owed.reduce((sm, r) => sm + (r.actual_pay != null ? n(r.actual_pay) : n(r.amount) - n(r.prepay_offset)), 0));
    const paidTotal = r2(owed.reduce((sm, r) => sm + n(r.paid_sum), 0));

    return {
      factory: { id: +factory.id, name: factory.name, short_name: factory.short_name, factory_no: factory.factory_no, display_no: factory.display_no },
      range: { start_date: startDate ?? null, end_date: endDate ?? null },
      summary: {
        request_count: requests.length,
        rejected_count: requests.filter(r => r.approval_status === PaymentApprovalStatus.REJECTED).length,
        voided_count: requests.filter(r => r.approval_status === PaymentApprovalStatus.VOIDED).length,
        request_amount: r2(activeRequests.reduce((sm, r) => sm + n(r.amount), 0)),
        prepay_offset_total: r2(activeRequests.reduce((sm, r) => sm + n(r.prepay_offset), 0)),
        payable_total: payableTotal,
        paid_total: paidTotal,
        unpaid_total: r2(payableTotal - paidTotal),
        prepay_count: prepayments.length,
        prepay_amount: r2(prepayments.reduce((sm, r) => sm + n(r.amount), 0)),
        prepay_used: r2(prepayments.reduce((sm, r) => sm + n(r.used_amount), 0)),
        prepay_balance: r2(prepayments.reduce((sm, r) => sm + n(r.balance), 0)),
        reconcile_count: reconciliations.length,
        reconcile_amount: r2(reconciliations.reduce((sm, r) => sm + n(r.total_amount), 0)),
      },
      requests,
      prepayments,
      reconciliations,
    };
  }

  // B065 同类：状态流转「先查后存」改为事务内锁行再判断——与 approve/markPaid 同一范式，
  // 否则「提交」与「改草稿」并发时，改单读到的还是草稿、写回去就把已进审批的金额换掉了
  async submitPaymentRequest(id: number, user: { id: number; role: UserRole }, input?: SelectOffsetsDto): Promise<PaymentRequest> {
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const pr = await manager.findOne(PaymentRequest, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
      if (pr.approval_status !== PaymentApprovalStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可提交');
      }
      await this.assertSourceCompany(manager, 'payment_request', +pr.id);
      if (user.role === UserRole.BUSINESS && Number(pr.created_by) !== Number(user.id)) {
        throw new ForbiddenException('业务员只能提交本人创建的付款申请');
      }
      const now = new Date();
      // 草稿上旧的拟冲抵金额不能作为扣款授权。提交时须逐笔指定来源，或明确选择不冲抵。
      if (+pr.prepay_offset > 0 && !input?.sources) throw new BadRequestException('草稿有拟冲抵金额，请重新选择来源或确认不冲抵');
      const parts = await contractPlan(manager,pr,true);
      checkPlan(input?.plan,parts);
      const selection = {...input,sources: input?.sources ?? combine(parts)};
      const offset = selectedTotal(selection);
      await applySources(manager,pr,user.id,offset,selection,+pr.amount,parts);
      pr.prepay_offset = offset;
      const actualPay = r4(+pr.amount - offset);
      pr.actual_pay = actualPay;
      const nothingToPay = actualPay <= 0.005;

      pr.approval_status = nothingToPay ? PaymentApprovalStatus.PAID : PaymentApprovalStatus.APPROVED;
      pr.submitted_by = user.id;
      pr.submitted_at = now;
      pr.approved_by = user.id;
      pr.approved_at = now;
      pr.pending_line_count = 0;
      if (nothingToPay) {
        pr.paid_by = user.id;
        pr.paid_total = 0;
      }
      await manager.save(PaymentRequest, pr);
      await manager.update(PaymentRequestLine,
        { pr_id: id, deleted: 0, line_status: PrLineStatus.DRAFT },
        { line_status: PrLineStatus.APPROVED, approved_by: user.id, approved_at: now });
      if (nothingToPay) await this._syncPaidReconciles(manager, pr);
      return pr;
    });
  }

  /**
   * @param prepayOffset #160（2026-10-07 老板拍板 A）：财务批准时定冲抵预付多少，覆盖建单时填的；
   *   不传 = 沿用建单时的。门户自动建的申请建单时都是 0，只能在这一步冲。
   */
  async approvePaymentRequest(id: number, userId: number, prepayOffset?: number, input?: SelectOffsetsDto): Promise<PaymentRequest> {
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const pr = await manager.findOne(PaymentRequest, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
      await this.assertSourceCompany(manager, 'payment_request', +pr.id);
      // #157：已批准/已付款的单上有批准后追加的行 → 只审这些行，已批准的部分不动
      if ([PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID].includes(pr.approval_status)
        && Number(pr.pending_line_count ?? 0) > 0) {
        if (prepayOffset !== undefined || input?.sources?.length) {
          throw new BadRequestException('这张申请已批准过，追加的行批准时不改冲抵；要用预付抵扣，请在「付款」里点「用预付冲抵」');
        }
        return this._approveAppendedLines(manager, pr, userId);
      }
      if (pr.approval_status !== PaymentApprovalStatus.PENDING) {
        throw new BadRequestException('只有待审批状态才可审批');
      }
      if (prepayOffset !== undefined) {
        const offset = r4(Number(prepayOffset));
        // 首次审批前一分钱都没扣过（冲抵在批准这一步才扣），所以可以整笔改；单头金额此时就是全部明细合计
        await this._assertPrepayOffset(pr.factory_id, +pr.amount, offset, manager);
        pr.prepay_offset = offset;
        pr.actual_pay = r4(+pr.amount - offset);
      }

      const plan = input?.plan != null ? await contractPlan(manager,pr,true) : [];
      checkPlan(input?.plan,plan);
      await applySources(manager,pr,userId,Number(pr.prepay_offset ?? 0),input,+pr.amount,plan);
      // 10-01 老板拍板：全额冲抵预付款、实付为 0 的申请，批准即「已付」。
      // 付款登记要求本次金额 > 0（addPaymentRecord），实付 0 的单原本会永远停在「已批准」，关联对账单也变不成「已付」，
      // 结算单就一直不把这笔货款算进成本。#160 qiao 问「预付款怎么转货款」正是要走这条路。没有钱出去，不补付款流水。
      const payable = pr.actual_pay != null ? +pr.actual_pay : +pr.amount - +(pr.prepay_offset ?? 0);
      const nothingToPay = payable <= 0.005;
      pr.approval_status = nothingToPay ? PaymentApprovalStatus.PAID : PaymentApprovalStatus.APPROVED;
      pr.approved_by = userId;
      pr.approved_at = new Date();
      if (nothingToPay) {
        pr.paid_by = userId;
        pr.paid_total = 0;
      }
      pr.pending_line_count = 0;
      await manager.save(PaymentRequest, pr);
      await manager.update(PaymentRequestLine,
        { pr_id: id, deleted: 0, line_status: PrLineStatus.PENDING },
        { line_status: PrLineStatus.APPROVED, approved_by: userId, approved_at: new Date() });

      // 与付清时同一条联动：对账单 CONFIRMED→PAID（状态漂移则整笔回滚，批准也不生效）、已确认结算单标待重算
      if (nothingToPay) await this._syncPaidReconciles(manager, pr);

      return pr;
    });
  }

  /**
   * #160 用预付冲抵（2026-10-07 老板拍板 A）：已批准、还没付清的申请，从该厂预付余额里抵掉一部分或全部未付。
   * 批准时已经能定冲抵（approvePaymentRequest），这里管的是此前已经批准、当时没冲的单（上线时生产就有 3 张）。
   * 冲抵累加到 prepay_offset、应付（actual_pay）同额减少；不记付款流水（没有钱出去）。
   * 抵完已付 ≥ 应付即转「已付款」，与付款登记付清时同一条联动：对账单转已付、结算标重算。
   */
  async offsetWithPrepay(id: number, amount: number, userId: number, input?: SelectOffsetsDto) {
    const amt = r4(Number(amount));
    if (!(amt > 0)) throw new BadRequestException('冲抵金额须大于 0');
    const w = (v: number) => Math.round(v * 10000); // 与 _assertPrepayOffset 同口径，按万分位整数比
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const pr = await this._lockPr(manager, id);
      if (pr.approval_status !== PaymentApprovalStatus.APPROVED) {
        throw new BadRequestException(pr.approval_status === PaymentApprovalStatus.PAID
          ? '这张申请已付清，不用再冲抵'
          : '只有已批准、还没付清的申请才能用预付冲抵（待审批的请在批准时填冲抵）');
      }
      await this.assertSourceCompany(manager, 'payment_request', +pr.id);
      const payable = pr.actual_pay != null ? +pr.actual_pay : +pr.amount - +(pr.prepay_offset ?? 0);
      const paidTotal = +(pr.paid_total ?? 0);
      const unpaid = r4(payable - paidTotal);
      if (w(amt) > w(unpaid)) {
        throw new BadRequestException(`冲抵 ${amt.toFixed(2)} 超过未付余额 ${unpaid.toFixed(2)}`);
      }
      const available = await this.getAvailablePrepayBalance(pr.factory_id, manager);
      if (w(amt) > w(available)) {
        throw new BadRequestException(`冲抵 ${amt.toFixed(2)} 超过该厂可用预付余额 ${available.toFixed(2)}`);
      }
      await applySources(manager,pr,userId,amt,input,unpaid);
      pr.prepay_offset = r4(+(pr.prepay_offset ?? 0) + amt);
      pr.actual_pay = r4(payable - amt);
      if (r4(pr.actual_pay - paidTotal) <= 0.005) {
        pr.approval_status = PaymentApprovalStatus.PAID;
        pr.paid_by = userId;
        await this._syncPaidReconciles(manager, pr);
      }
      const saved = await manager.save(PaymentRequest, pr);
      return { request: saved, offset: amt, balance: r4(+saved.actual_pay - paidTotal) };
    });
  }

  /**
   * #157 审批批准后追加的行：这些行转已批准、应付加上它们；单头已付款的若因此有了余额，回到「已批准」等付款。
   * 冲抵预付只在首次审批时扣（追加的行不再冲抵）。
   */
  private async _approveAppendedLines(manager: EntityManager, pr: PaymentRequest, userId: number): Promise<PaymentRequest> {
    const lines = await manager.find(PaymentRequestLine, { where: { pr_id: pr.id, deleted: 0, line_status: PrLineStatus.PENDING } });
    const add = sum4(lines);
    if (lines.length) {
      await manager.update(PaymentRequestLine, { id: In(lines.map((l) => l.id)) },
        { line_status: PrLineStatus.APPROVED, approved_by: userId, approved_at: new Date() });
    }
    const payableBefore = pr.actual_pay != null ? +pr.actual_pay : +pr.amount - add - +(pr.prepay_offset ?? 0);
    pr.actual_pay = r4(payableBefore + add);
    pr.pending_line_count = 0;
    pr.approval_status = +(pr.paid_total ?? 0) >= pr.actual_pay - 0.01 ? PaymentApprovalStatus.PAID : PaymentApprovalStatus.APPROVED;
    const saved = await manager.save(PaymentRequest, pr);
    (saved as any).approved_line_count = lines.length;
    return saved;
  }

  async rejectPaymentRequest(id: number, userId: number, reason: string): Promise<PaymentRequest> {
    return this.dataSource.transaction(async (manager) => {
      const pr = await this._lockPr(manager, id);
      // #157：已批准/已付款的单上只驳回批准后追加的行，单头金额扣掉它们，已批准的部分不动
      if ([PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID].includes(pr.approval_status)
        && Number(pr.pending_line_count ?? 0) > 0) {
        const lines = await manager.find(PaymentRequestLine, { where: { pr_id: id, deleted: 0, line_status: PrLineStatus.PENDING } });
        if (lines.length) {
          await manager.update(PaymentRequestLine, { id: In(lines.map((l) => l.id)) },
            { line_status: PrLineStatus.REJECTED, reject_reason: reason ?? null, approved_by: userId, approved_at: new Date() });
        }
        pr.amount = r4(+pr.amount - sum4(lines));
        pr.pending_line_count = 0;
        const saved = await manager.save(PaymentRequest, pr);
        (saved as any).rejected_line_count = lines.length;
        return saved;
      }
      if (pr.approval_status !== PaymentApprovalStatus.PENDING) {
        throw new BadRequestException('只有待审批状态才可驳回');
      }
      pr.approval_status = PaymentApprovalStatus.REJECTED;
      pr.approved_by = userId;
      pr.approved_at = new Date();
      pr.reject_reason = reason;
      pr.pending_line_count = 0;
      await manager.update(PaymentRequestLine,
        { pr_id: id, deleted: 0, line_status: PrLineStatus.PENDING },
        { line_status: PrLineStatus.REJECTED, reject_reason: reason ?? null });
      return manager.save(PaymentRequest, pr);
    });
  }

  // 一次性付清(L10):与 addPaymentRecord 同口径——事务内悲观锁读取申请,串行化并发付款,
  // 防「分批流水与标记付清并发」时 paid_total 被盖成全额且不留差额流水
  /**
   * 传水单（#130 起业务/船务可传）。
   * 2026-10-12 #166 qiao「上传水单以后能不能直接显示已付清」，老板拍板「乙」（推翻 9-09 的 A1「只挂水单不记账」）：
   *  - **已批准**的单传水单 = 按未付余额付清：补一条付款记录（金额 = 未付余额、付款日 = 今天、水单 = 这张、记账人 = 上传人），
   *    整单转「已付款」，关联对账单一起转已付、已确认结算单标重算（与付款登记付清走同一条联动，状态漂移整笔回滚）；
   *  - **已付款**的单再传只是换水单（传错了要能补），金额与状态不动。
   * 应付口径与 addPaymentRecord / markPaid 一致：actual_pay（空则 amount）。锁申请行串行化并发付款。
   */
  async attachSlip(id: number, slipUrl: string, userId: number, bankSerialNo?: string): Promise<PaymentRequest> {
    const url = String(slipUrl ?? '').trim();
    if (!url) throw new BadRequestException('请先上传水单');
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const pr = await this._lockPr(manager, id);
      if (![PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID].includes(pr.approval_status)) {
        throw new BadRequestException('付款申请批准后才能传水单（草稿/待审批的请先走审批）');
      }
      pr.slip_url = url;
      // #214 不传=不改（可能只是换原件）；传空串=清空
      if (bankSerialNo !== undefined) pr.bank_serial_no = serialNo(bankSerialNo);
      if (pr.approval_status === PaymentApprovalStatus.PAID) return manager.save(PaymentRequest, pr);

      await this.assertSourceCompany(manager, 'payment_request', +pr.id);
      const payable = +(pr.actual_pay ?? pr.amount);
      const paidBefore = +(pr.paid_total ?? 0);
      if (pr.type === ReconcileType.CONTRACT) await lockPaymentFactory(manager, Number(pr.factory_id));
      const remaining = r4(payable - paidBefore);
      if (remaining > 0.005) {
        await manager.save(PaymentRecord, manager.create(PaymentRecord, {
          pr_id: id,
          pay_method: 'BANK',
          pay_date: todayLocal(),
          amount: remaining,
          slip_url: url,
          bank_serial_no: serialNo(bankSerialNo), // #214
          remark: '上传水单，按未付余额付清',
          created_by: userId,
        }));
      }
      pr.paid_total = r4(Math.max(payable, paidBefore));
      pr.approval_status = PaymentApprovalStatus.PAID;
      pr.paid_by = userId;
      pr.slip_uploaded_at = new Date();
      const saved = await manager.save(PaymentRequest, pr);
      await this._syncPaidReconciles(manager, pr);
      (saved as any).auto_paid = remaining > 0.005 ? remaining : 0;
      return saved;
    });
  }

  async markPaid(id: number, slipUrl: string, paidBy: number, bankSerialNo?: string): Promise<PaymentRequest> {
    if (!slipUrl) throw new BadRequestException('请上传银行水单后再标记付款');
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const pr = await manager.findOne(PaymentRequest, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' }, // 与 addPaymentRecord 互斥,防并发覆盖 paid_total
      });
      if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
      if (pr.approval_status !== PaymentApprovalStatus.APPROVED) {
        throw new BadRequestException('只有已审批状态才可标记付款');
      }
      await this.assertSourceCompany(manager, 'payment_request', +pr.id);
      const payable = +(pr.actual_pay ?? pr.amount);
      const paidBefore = +(pr.paid_total ?? 0);
      if (pr.type === ReconcileType.CONTRACT) await lockPaymentFactory(manager, Number(pr.factory_id));
      pr.approval_status = PaymentApprovalStatus.PAID;
      pr.slip_url = slipUrl;
      if (bankSerialNo !== undefined) pr.bank_serial_no = serialNo(bankSerialNo); // #214
      pr.paid_by = paidBy;
      pr.slip_uploaded_at = new Date();
      pr.paid_total = payable; // 一次性付清兼容口径：已付=应付
      const saved = await manager.save(PaymentRequest, pr);

      // B008：工厂账单的已付/未付只统计 payment_record；此前「确认付款」只写 paid_total 不留流水，
      // 导出供应商账单时这笔仍全额躺在「未付合计」里。这里把差额（应付−此前分批已付）补成一条实付记录，
      // 与分批付款的口径对齐；已被分批付满（差额≤0）就不再补空记录。
      const remaining = +(payable - paidBefore).toFixed(4);
      if (remaining > 0) {
        await manager.save(PaymentRecord, manager.create(PaymentRecord, {
          pr_id: id,
          pay_method: 'BANK',
          pay_date: todayLocal(),
          amount: remaining,
          slip_url: slipUrl,
          bank_serial_no: serialNo(bankSerialNo), // #214
          remark: '确认付款（一次性付清）',
          created_by: paidBy,
        }));
      }

      // 付款完成后联动关联对账单进入已付款状态（系统开发手册·状态流转规则）
      await this._syncPaidReconciles(manager, pr);
      return saved;
    });
  }

  /**
   * 修改草稿态付款申请（2026-08-10 King：「非合同付款草稿可以调整吗？」）。
   *
   * 【为什么此前一直改不了】付款申请从来只有「建/提交/审批/付款/删除」，**没有编辑端点**——
   * 建错了只能删掉重建，而删除还是管理员限定，业务自己建的草稿等于卡死。
   *
   * 【只放行草稿】一旦提交进审批流，金额就是审批依据；已批准/已付款的更不能改，
   * 否则「审的是 A、付的是 B」，且已付金额与申请金额的勾稽会当场断掉。
   * 【业务只能改自己建的】经办人可编辑并提交本人草稿。
   */
  async updatePaymentRequest(
    id: number,
    dto: UpdatePaymentRequestDto,
    user: { id: number; role?: string },
  ): Promise<PaymentRequest> {
    // B009/B010/B011（2026-09-20 审查）：改草稿此前一道闸都不过——1 元草稿建成后 PATCH 成全额可双倍付款、
    // 改 factory_id 能把钱付给别的厂、prepay_offset 传负数实付反而比申请额多。
    // 现在与 create 共用同一组闸门，并在事务内锁申请行 + 对账单行（B065 同类：先查后存无锁）。
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const pr = await manager.findOne(PaymentRequest, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
      if (pr.approval_status !== PaymentApprovalStatus.DRAFT) {
        throw new BadRequestException(
          `只有草稿状态可以修改（当前 ${pr.approval_status}）；已提交的请先驳回，已付款的不可修改`,
        );
      }
      // 【用 isAdminRole，别手写 role === ADMIN】主管权限视同 ADMIN（2026-07-22 拍板）；
      // 手写比较会漏掉 SUPERVISOR：前端按 hasRole(ADMIN) 把「编辑」按钮显示给主管、
      // 控制器的 RolesGuard 也放行，结果卡在这一行 403——按钮看得见、点不动。
      // 2026-08-13 由前端错误上报抓到（主管点了 3 次）。
      const privileged = isAdminRole(user.role) || user.role === UserRole.FINANCE;
      if (!privileged && Number(pr.created_by) !== Number(user.id)) {
        throw new ForbiddenException('只能修改自己创建的付款申请草稿');
      }
      const factoryId = Number(dto.factory_id ?? pr.factory_id);
      // undefined = 不改、null = 清空（B115 口径）：页面把「冲抵预付」清空发的是 null，原来 ?? 回落到旧值，清不掉
      const offset = dto.prepay_offset === undefined ? Number(pr.prepay_offset ?? 0) : Number(dto.prepay_offset ?? 0);
      // #157：传了 lines 就整批替换明细、金额取各行合计；没传则按单金额改（只有一行的才允许）
      const lines = this._normLines(pr.type, dto.lines);
      // #135 合并付款的草稿：传 reconcile_lines 就整批替换挑的对账单（只给单头没挂对账单的合并申请用）
      const recLines = this._normRecLines(pr.type, dto.reconcile_lines);
      if (recLines && pr.reconcile_id) {
        throw new BadRequestException('这张申请挂的是单张对账单，直接改金额即可');
      }
      const existingLines = await manager.find(PaymentRequestLine, { where: { pr_id: id, deleted: 0 } });
      if (!lines && !recLines && existingLines.length > 1 && dto.amount !== undefined && Math.abs(Number(dto.amount) - +pr.amount) > 0.005) {
        throw new BadRequestException('这张申请有多行明细，请在明细里改金额');
      }
      const amount = lines ? sum4(lines) : recLines ? sum4(recLines) : Number(dto.amount ?? pr.amount);
      if (!(amount > 0)) throw new BadRequestException('申请金额须大于 0');
      // 冲抵预付：不能为负、不超申请额、不超该工厂可用余额——与创建时同一道闸门，改单同样要过
      await this._assertPrepayOffset(factoryId, amount, offset, manager);
      // 挂了对账单的：工厂须与对账单一致（改 factory_id 绕不过去）、累计申请（不含本单）≤ 对账应付
      if (pr.reconcile_id) {
        await this._assertReconcileGates(manager, {
          reconcileId: +pr.reconcile_id, factoryId, amount, excludePrId: +pr.id,
        });
      }
      // 合并申请：挑的对账单逐张过闸（不含本单）；没改挑选、只改了工厂的也要逐张复核工厂一致
      const recsForLines: Reconciliation[] = [];
      const recheck = recLines ?? (Number(factoryId) !== Number(pr.factory_id)
        ? existingLines.filter((l) => l.reconcile_id).map((l) => ({ reconcile_id: Number(l.reconcile_id), amount: +l.amount }))
        : []);
      for (const l of [...recheck].sort((a, b) => a.reconcile_id - b.reconcile_id)) {
        recsForLines.push(await this._assertReconcileGates(manager, {
          reconcileId: l.reconcile_id, factoryId, amount: l.amount, excludePrId: +pr.id,
        }));
      }

      const hasReconciliation = !!pr.reconcile_id || !!recLines?.length
        || (!lines && existingLines.some((line) => !!line.reconcile_id));
      const retainedContract = !hasReconciliation && factoryId === Number(pr.factory_id) ? pr.contract_id : null;
      const directContractId = await this.directPaymentContract(manager,
        dto.contract_id === undefined ? retainedContract : dto.contract_id, factoryId, pr.type, hasReconciliation);
      Object.assign(pr, {
        contract_id: directContractId,
        factory_id: factoryId,
        amount,
        prepay_offset: offset,
        actual_pay: +(amount - offset).toFixed(4),
        description: dto.description ?? pr.description,
        bank_serial_no: dto.bank_serial_no !== undefined ? serialNo(dto.bank_serial_no) : pr.bank_serial_no, // #214
        bank_name: dto.bank_name ?? pr.bank_name,
        bank_account: dto.bank_account ?? pr.bank_account,
        invoice_no: dto.invoice_no ?? pr.invoice_no,     // #92
        invoice_url: dto.invoice_url ?? pr.invoice_url,
        related_style_no: dto.related_style_no ?? pr.related_style_no,
        account_period_days: dto.account_period_days ?? pr.account_period_days,
        due_date: (dto.due_date ?? pr.due_date) as any,
      });
      const saved = await manager.save(PaymentRequest, pr);
      if (lines || recLines) {
        if (existingLines.length) await manager.update(PaymentRequestLine, { id: In(existingLines.map((l) => l.id)) }, { deleted: 1 });
        if (lines) await this._insertLines(manager, saved, lines, Number(user.id));
        else await this._insertRecLines(manager, saved, recLines!, recsForLines, Number(user.id));
      } else if (existingLines.length === 1) {
        await manager.update(PaymentRequestLine, { id: existingLines[0].id }, { amount });
      } else if (!existingLines.length) {
        await manager.save(PaymentRequestLine, manager.create(PaymentRequestLine, singleLineOf(saved, PrLineStatus.DRAFT)));
      }
      return saved;
    });
  }

  /**
   * #230/#231（2026-12-22 YSM）：非合同付款补关联合同。
   * 原封不动保留原单号（PR-NC-...）、原付款状态（草稿/待付款/已付款）、已付金额、预付冲抵、水单与发票附件，
   * 将单据类型转为 CONTRACT 并写入 contract_id，使其计入目标合同的付款余额追溯与主体关联图。
   */
  async linkPaymentRequestContract(
    id: number,
    contractId: number,
    user: { id: number; role?: string },
  ): Promise<PaymentRequest & { contract_no: string }> {
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const pr = await this._lockPr(manager, id);
      await this.assertSourceCompany(manager, 'payment_request', id);
      const privileged = isAdminRole(user.role) || user.role === UserRole.FINANCE;
      if (!privileged && Number(pr.created_by) !== Number(user.id)) {
        throw new ForbiddenException('仅经办人本人、财务、主管或管理员可补关联合同');
      }
      if (pr.type !== ReconcileType.NO_CONTRACT) {
        throw new BadRequestException('仅非合同付款支持补关联合同');
      }
      if (pr.approval_status === PaymentApprovalStatus.VOIDED || pr.approval_status === PaymentApprovalStatus.REJECTED) {
        throw new BadRequestException('已驳回或已作废的付款申请不能补关联合同');
      }
      if (pr.reconcile_id != null) {
        throw new BadRequestException('该申请已关联对账单，无需再补关联合同');
      }
      const existingRecLines: any[] = await manager.query(
        "SELECT id FROM payment_request_line WHERE pr_id = ? AND deleted = 0 AND line_status <> 'REJECTED' AND reconcile_id IS NOT NULL LIMIT 1",
        [id],
      );
      if (existingRecLines.length) {
        throw new BadRequestException('该申请已关联对账单，无需再补关联合同');
      }
      const contracts: any[] = await manager.query(
        'SELECT id, contract_no, factory_id, order_id, style_nos, status FROM contract WHERE id = ? AND deleted = 0' + companySql() + ' FOR SHARE',
        [contractId],
      );
      if (!contracts.length) {
        throw new NotFoundException('所选合同不存在或不属于当前公司');
      }
      const contract = contracts[0];
      if (contract.status === 'CANCELLED') {
        throw new BadRequestException('已作废的合同不能关联');
      }
      if (Number(contract.factory_id) !== Number(pr.factory_id)) {
        throw new BadRequestException('所选合同与付款申请的工厂不一致，只能关联同一工厂的合同');
      }
      pr.contract_id = Number(contract.id);
      pr.type = ReconcileType.CONTRACT;
      if (!String(pr.related_style_no ?? '').trim() && contract.style_nos) {
        pr.related_style_no = String(contract.style_nos).slice(0, 200);
      }
      const saved = await manager.save(PaymentRequest, pr);
      await manager.query(
        "INSERT INTO change_log (biz_type,biz_id,field,old_value,new_value,operator_id) VALUES ('PAYMENT_REQUEST',?,'LINK_CONTRACT',?,?,?)",
        [id, 'NO_CONTRACT', `CONTRACT:${contract.contract_no}(#${contract.id})`, Number(user.id) || 0],
      );
      if (contract.order_id) {
        await manager.query(
          "UPDATE settlement SET needs_recalc = 1 WHERE order_id = ? AND status = 'CONFIRMED' AND deleted = 0" + companySql(),
          [contract.order_id],
        );
      }
      return { ...saved, contract_no: contract.contract_no } as any;
    });
  }

  async voidRequest(id: number, reason: string, operator: { id: number; role?: string }): Promise<PaymentRequest> {
    if (operator.role !== UserRole.FINANCE && !isAdminRole(operator.role)) {
      throw new ForbiddenException('仅财务、主管或管理员可作废重复付款申请');
    }
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 300) {
      throw new BadRequestException('请填写作废原因，最多 300 字');
    }
    return this.dataSource.transaction('READ COMMITTED', async manager => {
      const pr = await this._lockPr(manager, id);
      if (pr.approval_status !== PaymentApprovalStatus.APPROVED) {
        throw new BadRequestException('仅已批准、尚未付款的申请可作废');
      }
      await this.assertSourceCompany(manager, 'payment_request', id);
      if (+pr.prepay_offset || +pr.paid_total || pr.slip_url || pr.slip_uploaded_at || pr.paid_by ||
          await manager.existsBy(PaymentRecord, { pr_id: id })) {
        throw new BadRequestException('已有付款记录、银行水单或预付冲抵，不能作废');
      }
      pr.approval_status = PaymentApprovalStatus.VOIDED;
      pr.voided_by = operator.id;
      pr.voided_at = new Date();
      pr.void_reason = reason.trim();
      pr.pending_line_count = 0;
      return manager.save(PaymentRequest, pr);
    });
  }

  async removePaymentRequest(id: number, user: { id: number; role?: string }): Promise<void> {
    const pr = await this.prRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
    if (pr.approval_status !== PaymentApprovalStatus.DRAFT) {
      throw new BadRequestException('只有草稿状态才可删除');
    }
    // #152（2026-09-24 YSM：「我咋撤回呢」——草稿建错了自己删不掉）：删除从仅管理员放开到财务与业务；
    // 业务只能删自己建的，与「改草稿」（updatePaymentRequest）同一口径
    const privileged = isAdminRole(user.role) || user.role === UserRole.FINANCE;
    if (!privileged && Number(pr.created_by) !== Number(user.id)) {
      throw new ForbiddenException('只能删除自己创建的付款申请草稿');
    }
    pr.deleted = 1;
    await this.prRepo.save(pr);
    await this.lineRepo.update({ pr_id: id }, { deleted: 1 });
  }

  /**
   * #155（2026-09-24 YSM）：批准后才到的发票补传进系统。只改发票号/发票附件两列，不碰金额与状态。
   * 草稿走「编辑」；待审批/已驳回不开放——与挂水单同一口径，批准后才进入付款环节。
   * 用 update 只写这两列：save 会把整行按读出时的值写回，与同时进行的付款登记互相覆盖。
   */
  async attachInvoice(id: number, dto: AttachPrInvoiceDto): Promise<PaymentRequest> {
    const pr = await this.prRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
    // 10-01 #163 qiao「货款是批准以后才能上传发票吗」→ 老板拍板待审批也开放：发票只是凭证，不动金额与状态，
    // 审批人还能先看到票。草稿走「编辑」（表单里本来就有发票两栏）；已驳回的要改要先退回草稿，这里仍不收。
    const allowed = [PaymentApprovalStatus.PENDING, PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID];
    if (!allowed.includes(pr.approval_status)) {
      throw new BadRequestException('待审批、已批准、已付款的付款申请可以补传发票；草稿请点「编辑」填写');
    }
    const patch: Partial<PaymentRequest> = {};
    if (dto.invoice_no !== undefined) patch.invoice_no = String(dto.invoice_no).trim() || (null as any);
    if (dto.invoice_url !== undefined) patch.invoice_url = String(dto.invoice_url).trim() || (null as any);
    if (Object.keys(patch).length) {
      const changed = await this.prRepo.update({ ...companyWhere(), id, deleted: 0, approval_status: In(allowed) }, patch);
      if (!changed.affected) throw new BadRequestException('申请状态已变更，请刷新后核对');
    }
    return { ...pr, ...patch } as PaymentRequest;
  }

  /**
   * #151（2026-09-24 YSM：「付款后打不开看详情页」）：付款申请只读详情。列表只带了工厂名与申请人，
   * 详情再补对账单号/合同号、提交/审批/付款经办人姓名与分批付款流水。
   */
  async getPaymentRequestDetail(id: number): Promise<any> {
    const pr: any = await this.prRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!pr) throw new NotFoundException(`付款申请 #${id} 不存在`);
    await this.enrichNames([pr]); // factory_name / created_by_name
    const uids = [...new Set([pr.submitted_by, pr.approved_by, pr.paid_by, pr.voided_by].map(Number).filter(Boolean))];
    const nameOf = new Map<number, string>();
    if (uids.length) {
      const rows = await this.dataSource.query(
        "SELECT id, NULLIF(TRIM(real_name), '') nm FROM sys_user WHERE id IN (?)", [uids]);
      for (const x of rows) nameOf.set(+x.id, x.nm);
    }
    const nm = (uid: unknown) => (uid ? nameOf.get(Number(uid)) ?? null : null);
    pr.submitted_by_name = nm(pr.submitted_by);
    pr.approved_by_name = nm(pr.approved_by);
    pr.paid_by_name = nm(pr.paid_by);
    pr.voided_by_name = nm(pr.voided_by);
    pr.reconcile_no = null;
    pr.contract_no ??= null;
    if (pr.reconcile_id) {
      const [rec] = await this.dataSource.query(
        'SELECT r.reconcile_no, c.contract_no FROM reconciliation r LEFT JOIN contract c ON c.id = r.contract_id' + companySql('c') + ' WHERE r.id = ?' + companySql('r'),
        [pr.reconcile_id]);
      pr.reconcile_no = rec?.reconcile_no ?? null;
      pr.contract_no = rec?.contract_no ?? null;
    } else if (pr.contract_id) {
      const [c] = await this.dataSource.query(
        'SELECT contract_no FROM contract WHERE id = ? AND deleted = 0' + companySql(),
        [pr.contract_id],
      );
      pr.contract_no = c?.contract_no ?? null;
    }
    pr.offsets = await this.dataSource.query(
      `SELECT e.id,e.prepayment_id,e.mode,e.amount,e.created_at,e.reversed_at,e.reason,c.contract_no,
        a.real_name AS operator,b.real_name AS reviewer
       FROM payment_offset e LEFT JOIN contract c ON c.id=e.contract_id AND c.company_id=? LEFT JOIN sys_user a ON a.id=e.created_by LEFT JOIN sys_user b ON b.id=e.reversed_by
       WHERE e.pr_id=? ORDER BY e.id DESC`,[pr.company_id,id]);
    if (units(pr.prepay_offset)>pr.offsets.reduce((n:number,e:any)=>n+(e.reversed_at?0:units(e.amount)),0)) {
      const legacy=await uniqueLegacy(this.dataSource.manager,pr);
      if(legacy) pr.offsets.push(legacy);
    }
    pr.offset_corrections = await this.dataSource.query(
      "SELECT created_at,old_value,new_value FROM change_log WHERE biz_type='PAYMENT_REQUEST' AND biz_id=? AND field='REVERSE_PREPAY'",[id]);
    pr.records = await this.recordRepo.find({ where: { pr_id: id }, order: { id: 'ASC' } });
    // #157 明细行 + 追加人/审批人姓名
    const lines: any[] = await this.lineRepo.find({ where: { pr_id: id, deleted: 0 }, order: { line_no: 'ASC', id: 'ASC' } });
    const lineUids = [...new Set([...lines.flatMap((l) => [l.created_by, l.approved_by]), pr.closed_by].map(Number).filter(Boolean))]
      .filter((u) => !nameOf.has(u));
    if (lineUids.length) {
      const rows = await this.dataSource.query(
        "SELECT id, NULLIF(TRIM(real_name), '') nm FROM sys_user WHERE id IN (?)", [lineUids]);
      for (const x of rows) nameOf.set(+x.id, x.nm);
    }
    const recIds = [...new Set(lines.map((l) => +l.reconcile_id).filter(Boolean))];
    const recNo = new Map<number, any>();
    if (recIds.length) {
      const rows = await this.dataSource.query(
        'SELECT r.id, r.reconcile_no, c.contract_no FROM reconciliation r LEFT JOIN contract c ON c.id = r.contract_id' + companySql('c') + ' WHERE r.id IN (?)' + companySql('r'), [recIds]);
      for (const x of rows) recNo.set(+x.id, x);
    }
    pr.lines = lines.map((l) => ({
      ...l,
      created_by_name: l.created_by ? nm(l.created_by) || '姓名待维护' : null,
      approved_by_name: nm(l.approved_by),
      reconcile_no: l.reconcile_id ? recNo.get(+l.reconcile_id)?.reconcile_no ?? null : null,
      contract_no: l.reconcile_id ? recNo.get(+l.reconcile_id)?.contract_no ?? null : null,
    }));
    const activeSourceIds = lines.filter(l => l.line_status !== 'REJECTED').map(l => Number(l.reconcile_id));
    const sources = [...new Set([Number(pr.reconcile_id), ...activeSourceIds].filter(Boolean))];
    pr.source_groups = sources.length ? await paymentSources(this.dataSource, sources) : [];
    if (!pr.related_style_no) pr.related_style_no = [...new Set(pr.source_groups.flatMap((g:any)=>g.rows.map((r:any)=>r.style_no)).filter(Boolean))].join('、') || null;
    await attachSupplierInvoices(this.dataSource, [pr]);
    pr.closed_by_name = nm(pr.closed_by);
    return pr;
  }

  /**
   * 付清联动：单头挂一张对账单的照旧；#135 合并付款（单头 reconcile_id 为空）把各明细行的对账单逐张转已付。
   * 按 id 升序处理，任何一张状态不对就整笔报错回滚（与单张同一口径）。
   */
  private async _syncPaidReconciles(manager: any, pr: PaymentRequest, reverse = false): Promise<void> {
    if (pr.reconcile_id) { await this._syncReconcilePaid(manager, +pr.reconcile_id, +pr.id, +pr.amount, reverse); return; }
    const lines: PaymentRequestLine[] = await manager.find(PaymentRequestLine,
      { where: { pr_id: pr.id, deleted: 0, line_status: PrLineStatus.APPROVED } });
    const byRec = new Map<number, number>();
    for (const l of lines) {
      if (l.reconcile_id) byRec.set(Number(l.reconcile_id), r4((byRec.get(Number(l.reconcile_id)) ?? 0) + +l.amount));
    }
    for (const rid of [...byRec.keys()].sort((a, b) => a - b)) await this._syncReconcilePaid(manager, rid, +pr.id, byRec.get(rid)!, reverse);
  }

  // 付清联动(H8):对账单须由 CONFIRMED 翻 PAID 且恰好命中一行;
  // 0 行说明对账单状态已漂移(如被退回/未确认),抛错回滚,保证「付款申请 PAID ⇒ 对账单 PAID」原子一致
  // 【分次付款】（2026-11-04 老板拍板修）：同一张对账单可以拆成几张付款申请（闸门③按累计申请 ≤ 应付放行），
  // 原来任何一张付清就整张翻 PAID——剩下的再也申请不了，已建好的第二张付清时联动 0 行、整笔回滚，永远付不掉；
  // 结算还把整张当已付。现在「本单这次付的 + 其它已付清申请」累计够应付才翻；不够时只核对仍是已确认（漂移照旧回滚）
  private async _syncReconcilePaid(manager: any, reconcileId: number, prId: number, mine: number, reverse = false): Promise<void> {
    const recon = await manager.findOne(Reconciliation, {
      where: { ...companyWhere(), id: reconcileId }, lock: { mode: 'pessimistic_write' },
    });
    if (reverse && recon?.status === ReconciliationStatus.CONFIRMED) return;
    const before = reverse ? ReconciliationStatus.PAID : ReconciliationStatus.CONFIRMED;
    const after = reverse ? ReconciliationStatus.CONFIRMED : ReconciliationStatus.PAID;
    if (!recon || recon.status !== before || recon.deleted) {
      throw new BadRequestException(reverse ? '关联对账单状态已变化，请财务核对' : `对账单 #${reconcileId} 非已确认状态，无法联动已付款`);
    }
    const [row] = await manager.query(
      `SELECT (SELECT COALESCE(SUM(p.amount), 0) FROM payment_request p
                WHERE p.reconcile_id = ? AND p.deleted = 0 AND p.approval_status = 'PAID' AND p.id <> ?${companySql('p')})
            + (SELECT COALESCE(SUM(l.amount), 0) FROM payment_request_line l JOIN payment_request p ON p.id = l.pr_id
                WHERE l.reconcile_id = ? AND l.deleted = 0 AND l.line_status = 'APPROVED'
                  AND p.deleted = 0 AND p.approval_status = 'PAID' AND p.reconcile_id IS NULL AND p.id <> ?${companySql('p')}) AS s`,
      [reconcileId, prId, reconcileId, prId],
    );
    const others = Number(row?.s ?? 0);
    if (reverse ? others >= +recon.total_amount : r4(others + mine) < +recon.total_amount - 0.01) return;
    const upd = await manager.update(Reconciliation,
      { ...companyWhere(), id: reconcileId, status: before },
      { status: after });
    if (!upd?.affected) {
      throw new BadRequestException(`对账单 #${reconcileId} 非已确认状态，无法联动已付款`);
    }
    // 软锁(P2#22):上游对账/付款变动后,已确认结算单标「待重算」(刷新付款汇总时清除)
    await manager.query(
      `UPDATE settlement s
         JOIN contract c ON c.order_id = s.order_id
         JOIN reconciliation r ON r.contract_id = c.id
          SET s.needs_recalc = 1
        WHERE r.id = ?${companySql('c')}${companySql('r')}${companySql('s')} AND s.status = 'CONFIRMED' AND s.deleted = 0`,
      [reconcileId],
    );
    // 软锁(L7-①):无合同费用对账按款号归入结算期间费用,合同链路 join 不到,按款号补标
    const rec = await manager.findOne(Reconciliation, { where: { ...companyWhere(), id: reconcileId } });
    if (rec?.type === ReconcileType.NO_CONTRACT && rec.style_no) {
      await manager.query(
        `UPDATE settlement s
           JOIN order_main o ON o.id = s.order_id
            SET s.needs_recalc = 1
          WHERE o.style_no = ?${companySql('s')}${companySql('o')} AND o.deleted = 0 AND s.status = 'CONFIRMED' AND s.deleted = 0`,
        [rec.style_no],
      );
    }
  }

  async offsetOptions(id: number) {
    const pr = await this.prRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!pr) throw new NotFoundException('付款申请不存在');
    const parts = [PaymentApprovalStatus.DRAFT,PaymentApprovalStatus.PENDING].includes(pr.approval_status)
      ? await contractPlan(this.dataSource.manager,pr,false) : [];
    const list = await this.getPrepayBalanceBreakdown(+pr.factory_id);
    const matches = combine(parts);
    return { plan: JSON.stringify(parts), items:list.items.map(p => ({
      ...p, suggested: matches.find(e=>e.prepayment_id===p.id)?.amount ?? 0,
    })) };
  }

  async reverseOffset(id: number, offsetId: number, reason: string, actor: { id: number; role: UserRole }) {

    return this.dataSource.transaction('READ COMMITTED', async manager => {
      const pr = await this._lockPr(manager,id);
      if (actor.role !== UserRole.FINANCE && !isAdminRole(actor.role)
        && !(actor.role === UserRole.BUSINESS && Number(pr.created_by) === Number(actor.id)))
        throw new ForbiddenException('业务员只能撤销本人付款申请的冲抵');
      await this.assertSourceCompany(manager,'payment_request',id);
      const wasPaid = pr.approval_status === PaymentApprovalStatus.PAID;
      const result = await reverseSource(manager, pr, offsetId, actor.id, reason);
      if (wasPaid) await this._syncPaidReconciles(manager,pr,true);
      return result;
    });
  }
}
