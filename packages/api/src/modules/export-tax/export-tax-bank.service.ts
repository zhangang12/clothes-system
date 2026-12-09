import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { BankRefundImportResult, BankRefundStatementItem } from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { BankRefundStatement } from './bank-refund-statement.entity';
import { planBankImport, type BankGrid, type BankImportContext, type BankImportPlan } from './bank-statement-workbook';

function activeCompany() {
  const id = currentCompanyId();
  if (!id) throw new BadRequestException('请选择公司主体。');
  return id;
}

function bankRow(record: BankImportPlan['records'][number], fileName: string, userId: number): Partial<BankRefundStatement> {
  return {
    company_id: record.companyId,
    bank_serial_no: record.bankSerialNo,
    tx_time: record.txTime as unknown as Date,
    tx_date: record.txDate,
    summary: record.summary ?? null,
    credit_amount: record.creditAmount,
    counterparty_name: record.counterpartyName ?? null,
    counterparty_account: record.counterpartyAccount ?? null,
    counterparty_bank: record.counterpartyBank ?? null,
    remark: record.remark ?? null,
    allocated_amount: 0,
    match_status: 'UNMATCHED',
    source_values: record.sourceValues,
    source_file: fileName,
    imported_by: userId,
  };
}

@Injectable()
export class ExportTaxBankService {
  constructor(private readonly db: DataSource) {}

  async importContext(manager: EntityManager): Promise<BankImportContext> {
    const companyId = activeCompany();
    const [profile] = await manager.query('SELECT name,tax_no FROM company_profile WHERE id=? AND deleted=0', [companyId]);
    if (!profile) throw new BadRequestException('当前公司主体不存在，请重新选择公司。');
    const existing: Array<{ bank_serial_no: string }> = await manager.query(
      'SELECT bank_serial_no FROM bank_refund_statement WHERE company_id=?', [companyId]);
    return { companyId, company: { name: profile.name, taxNo: profile.tax_no ?? null }, existing };
  }

  async preview(grid: BankGrid): Promise<BankImportPlan> {
    return planBankImport(grid, await this.importContext(this.db.manager));
  }

  async confirm(grid: BankGrid, token: string, userId: number): Promise<BankRefundImportResult> {
    const companyId = activeCompany();
    return this.db.transaction('READ COMMITTED', async manager => {
      await manager.query('SELECT id FROM company_profile WHERE id=? FOR UPDATE', [companyId]);
      const plan = planBankImport(grid, await this.importContext(manager));
      if (!token || token !== plan.token) throw new ConflictException('预览已变更，请重新预览后确认导入。');
      const additions = plan.records.map(record => bankRow(record, grid.filename, userId));
      for (let offset = 0; offset < additions.length; offset += 200) {
        await manager.insert(BankRefundStatement, additions.slice(offset, offset + 200));
      }
      return { added: additions.length, duplicate: plan.counts.duplicate };
    });
  }

  async list(query: {
    page?: number; size?: number; matchStatus?: string; keyword?: string; dateFrom?: string; dateTo?: string;
  }) {
    const companyId = activeCompany();
    const page = Math.max(1, Math.floor(Number(query.page) || 1));
    const size = Math.min(100, Math.max(1, Math.floor(Number(query.size) || 20)));
    const where = ['company_id = ?'];
    const params: unknown[] = [companyId];
    const statuses = String(query.matchStatus ?? '').split(',').map(v => v.trim()).filter(Boolean);
    if (statuses.length) {
      for (const status of statuses) {
        if (!['UNMATCHED', 'PARTIAL', 'MATCHED'].includes(status)) throw new BadRequestException('matchStatus 取值无效：' + status);
      }
      where.push('match_status IN (' + statuses.map(() => '?').join(',') + ')');
      params.push(...[...new Set(statuses)]);
    }
    const keyword = String(query.keyword ?? '').trim();
    if (keyword) {
      where.push('(bank_serial_no LIKE ? OR counterparty_name LIKE ? OR remark LIKE ?)');
      const like = '%' + keyword + '%';
      params.push(like, like, like);
    }
    const day = /^\d{4}-\d{2}-\d{2}$/;
    for (const [value, column, label] of [
      [query.dateFrom, 'tx_date >=', 'dateFrom'], [query.dateTo, 'tx_date <=', 'dateTo'],
    ] as Array<[string | undefined, string, string]>) {
      if (value == null || value === '') continue;
      if (!day.test(value)) throw new BadRequestException(label + ' 应为 YYYY-MM-DD');
      where.push(column + ' ?');
      params.push(value);
    }
    const clause = 'WHERE ' + where.join(' AND ');
    const [countRow] = await this.db.query('SELECT COUNT(*) AS total FROM bank_refund_statement ' + clause, params);
    const rows = await this.db.query(
      `SELECT id,bank_serial_no,DATE_FORMAT(tx_time,'%Y-%m-%d %H:%i:%s') AS tx_time,
        DATE_FORMAT(tx_date,'%Y-%m-%d') AS tx_date,summary,credit_amount,counterparty_name,counterparty_account,
        counterparty_bank,remark,allocated_amount,match_status,source_file,
        DATE_FORMAT(imported_at,'%Y-%m-%d %H:%i:%s') AS imported_at,
        (SELECT GROUP_CONCAT(m.contract_no ORDER BY m.contract_no)
           FROM export_tax_refund_match m
          WHERE m.company_id = bank_refund_statement.company_id
            AND m.bank_statement_id = bank_refund_statement.id) AS contract_nos
       FROM bank_refund_statement ` + clause +
      ' ORDER BY tx_date DESC, id DESC LIMIT ? OFFSET ?',
      [...params, size, (page - 1) * size]);
    return { items: rows.map(this.toItem), total: Number(countRow?.total ?? 0), page, size };
  }

  private toItem(row: Record<string, any>): BankRefundStatementItem {
    return {
      id: Number(row.id), bankSerialNo: row.bank_serial_no,
      txTime: row.tx_time instanceof Date ? row.tx_time.toISOString().slice(0, 19).replace('T', ' ') : String(row.tx_time).slice(0, 19),
      txDate: String(row.tx_date).slice(0, 10), summary: row.summary ?? null,
      creditAmount: Number(row.credit_amount),
      counterpartyName: row.counterparty_name ?? null,
      counterpartyAccount: row.counterparty_account ?? null,
      counterpartyBank: row.counterparty_bank ?? null,
      remark: row.remark ?? null,
      allocatedAmount: Number(row.allocated_amount),
      matchStatus: row.match_status,
      contractNos: row.contract_nos ? String(row.contract_nos).split(',') : [],
      sourceFile: row.source_file,
      importedAt: row.imported_at ? new Date(row.imported_at).toISOString() : undefined,
    } as BankRefundStatementItem;
  }
}
