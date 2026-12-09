import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  TAX_DECLARATION_COLUMNS, type TaxDeclarationStatusChange, type TaxImportAction, type TaxImportLine,
  type TaxImportPreview,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { TaxDeclaration } from './tax-declaration.entity';
import { type TaxWorkbook } from './tax-workbook';

function activeCompany() {
  const id = currentCompanyId();
  if (!id) throw new BadRequestException('请选择报关单所属公司。');
  return id;
}

export function planTaxImport(book: TaxWorkbook, companyId: number, existing: Map<string, TaxDeclaration>): TaxImportPreview {
  const counts = { add: 0, update: 0, unchanged: 0, older: 0 };
  // 重导「可使用 → 已使用」等状态变更行：前端预览浅绿高亮 +「状态已同步」标签（§4.8 兼容增强）
  const statusChanges: TaxDeclarationStatusChange[] = [];
  const fingerprint = createHash('sha256').update(JSON.stringify([companyId, book.filename, book.duplicateRows]));
  const lines = book.records.map(({ row, values }): TaxImportLine => {
    const declarationNo = values['出口货物报关单号'];
    const prior = existing.get(declarationNo);
    const changes = prior ? TAX_DECLARATION_COLUMNS.filter(field => values[field] !== prior.source_values[field])
      .map(field => ({ field, before: prior.source_values[field], after: values[field] })) : [];
    const older = prior?.file_date && book.fileDate && prior.file_date > book.fileDate;
    const action: TaxImportAction = !prior ? 'add' : !changes.length ? 'unchanged' : older ? 'older' : 'update';
    const line = { row, declarationNo, contractNo: values['出口合同号'], action, changes };
    counts[action]++;
    const before = prior?.source_values?.['数据类型'];
    const after = values['数据类型'];
    if (prior && before !== after) {
      statusChanges.push({ declarationNo, contractNo: values['出口合同号'], before: before ?? '', after: after ?? '' });
    }
    fingerprint.update(JSON.stringify([line, prior?.file_date, TAX_DECLARATION_COLUMNS.map(key => values[key])]));
    return line;
  });
  return { companyId, token: fingerprint.digest('hex'), counts, duplicateRows: book.duplicateRows, lines, statusChanges };
}

@Injectable()
export class ExportTaxService {
  constructor(private readonly db: DataSource) {}

  async list(page: number, size: number, keyword = '', state = '') {
    const query = this.db.getRepository(TaxDeclaration).createQueryBuilder('d')
      .where('d.company_id = :company', { company: activeCompany() });
    const term = keyword.trim();
    if (term) query.andWhere('(d.declaration_no LIKE :term OR d.contract_no LIKE :term)', { term: '%' + term + '%' });
    if (state) query.andWhere("JSON_UNQUOTE(JSON_EXTRACT(d.source_values, '$.\"数据类型\"')) = :state", { state });
    page = Math.max(page, 1);
    size = Math.min(100, Math.max(size, 1));
    const [items, total] = await query.orderBy('d.export_date', 'DESC').addOrderBy('d.declaration_no', 'ASC')
      .skip((page - 1) * size).take(size).getManyAndCount();
    return { items, total, page, size };
  }

  private async previous(manager: EntityManager, company: number, book: TaxWorkbook) {
    const numbers = book.records.map(r => r.values['出口货物报关单号']);
    const rows = await manager.findBy(TaxDeclaration, { company_id: company, declaration_no: In(numbers) });
    return new Map(rows.map(row => [row.declaration_no, row]));
  }

  async preview(book: TaxWorkbook) {
    const company = activeCompany();
    return planTaxImport(book, company, await this.previous(this.db.manager, company, book));
  }

  async confirm(book: TaxWorkbook, token: string, userId: number) {
    const company = activeCompany();
    return this.db.transaction('READ COMMITTED', async manager => {
      // 同一公司的导入排队；核对预览后整批提交，避免两次上传交错覆盖。
      await manager.query('SELECT id FROM company_profile WHERE id=? FOR UPDATE', [company]);
      const existing = await this.previous(manager, company, book);
      const plan = planTaxImport(book, company, existing);
      if (!token || token !== plan.token) throw new ConflictException('预览已变更，请重新预览后确认导入。');
      const stamp = new Date();
      const additions: TaxDeclaration[] = [];
      const newerFiles: string[] = [];
      for (let index = 0; index < book.records.length; index++) {
        const { values } = book.records[index];
        const { declarationNo, action } = plan.lines[index];
        const prior = existing.get(declarationNo);
        if (action === 'older') continue;
        if (action === 'unchanged') {
          if (book.fileDate && (!prior.file_date || book.fileDate > prior.file_date)) newerFiles.push(declarationNo);
          continue;
        }
        const record = manager.create(TaxDeclaration, {
          company_id: company, declaration_no: declarationNo, contract_no: values['出口合同号'],
          export_date: values['出口日期'], source_values: values, source_file: book.filename,
          file_date: book.fileDate ?? prior?.file_date ?? null, imported_by: userId, imported_at: stamp,
        });
        if (action === 'add') additions.push(record);
        else await manager.update(TaxDeclaration, { company_id: company, declaration_no: declarationNo }, record);
      }
      for (let offset = 0; offset < additions.length; offset += 200) {
        await manager.insert(TaxDeclaration, additions.slice(offset, offset + 200));
      }
      if (newerFiles.length) {
        await manager.update(TaxDeclaration, { company_id: company, declaration_no: In(newerFiles) }, {
          file_date: book.fileDate, source_file: book.filename, imported_at: stamp, imported_by: userId,
        });
      }
      return plan.counts;
    });
  }
}
