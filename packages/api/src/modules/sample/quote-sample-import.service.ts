import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { SampleStatus } from '@i9/types';
import { DataSource, EntityManager } from 'typeorm';
import { currentCompanyId, sharedCompanyWhere } from '../../common/company-scope';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { todayLocal } from '../../common/utils/local-date';
import { CustomerService } from '../customer/customer.service';
import { QueryQuoteDto } from '../quote/dto/query-quote.dto';
import { Quotation } from '../quote/quotation.entity';
import { QuotationItem } from '../quote/quotation-item.entity';
import { QuoteService } from '../quote/quote.service';
import { SampleGarment } from './sample-garment.entity';
import { SampleMaterial } from './sample-material.entity';
import { SampleQuoteSource } from './sample-quote-source.entity';
import { SampleVersion } from './sample-version.entity';

interface ImportUser { id: number; role: string }
interface ExistingSample { quote_id: number; sample_id: number; sample_no: string; linked: number }

@Injectable()
export class QuoteSampleImportService {
  constructor(
    private readonly db: DataSource,
    private readonly quotes: QuoteService,
    private readonly customers: CustomerService,
    private readonly numbering: NumberingService,
  ) {}

  private company(): number {
    const id = currentCompanyId();
    if (!id) throw new BadRequestException('请先选择本司主体');
    return id;
  }

  // 先找本主体从该报价生成的样衣，再找报价原来引用的可见样衣。仅凭相同款号不能证明是同一单。
  private async existing(manager: EntityManager, company: number, ids: number[]): Promise<ExistingSample[]> {
    if (!ids.length) return [];
    return manager.query(
      `SELECT q.id AS quote_id, COALESCE(s.id, original.id) AS sample_id,
              COALESCE(s.sample_no, original.sample_no) AS sample_no, (s.id IS NOT NULL) AS linked
         FROM quotation q
         LEFT JOIN sample_quote_source src ON src.company_id = ? AND src.quote_id = q.id
         LEFT JOIN sample_garment s ON s.id = src.sample_id AND (s.company_id = ? OR s.company_id IS NULL) AND s.deleted = 0
         LEFT JOIN sample_garment original ON original.id = q.sample_id AND original.deleted = 0
                   AND (original.company_id = ? OR original.company_id IS NULL)
        WHERE q.id IN (?) AND (q.company_id = ? OR q.company_id IS NULL) AND q.deleted = 0
          AND (s.id IS NOT NULL OR original.id IS NOT NULL)`,
      [company, company, company, ids, company],
    );
  }

  async options(query: QueryQuoteDto, user: ImportUser) {
    const company = this.company();
    const page = await this.quotes.findAll({ ...query, list_view: 'daily' }, user, true);
    const existing = await this.existing(this.db.manager, company, page.items.map(q => +q.id));
    const byQuote = new Map(existing.map(row => [+row.quote_id, row]));
    return { ...page, items: page.items.map(q => ({
      id: Number(q.id), quote_no: q.quote_no, style_no: q.style_no,
      middleman_name: q.middleman_name, buyer_name: q.buyer_name, shared: q.company_id == null,
      sample_id: byQuote.get(+q.id)?.sample_id ?? null, sample_no: byQuote.get(+q.id)?.sample_no ?? null,
    })) };
  }

  async source(sampleId: number, user: ImportUser) {
    const company = this.company();
    const link = await this.db.manager.findOneBy(SampleQuoteSource, { company_id: company, sample_id: sampleId, created_sample: 1 });
    if (!link) return null;
    const quote = await this.db.manager.findOneBy(Quotation, { id: link.quote_id, deleted: 0, ...sharedCompanyWhere() });
    if (!quote) return null;
    const visible = await this.customers.visibleCustomerIds(user);
    if (!this.quotes.canReadQuote(quote, visible)) return null;
    return { id: Number(quote.id), quote_no: quote.quote_no };
  }

  async import(quoteIds: number[], user: ImportUser) {
    const company = this.company();
    const visible = await this.customers.visibleCustomerIds(user);
    const results = [];
    for (const id of new Set(quoteIds)) {
      try {
        // 发号服务需要独立连接。先在锁内判重，只有确须新增时才在事务外发号，再加锁复查。
        let result = await this.importOne(id, company, user, visible);
        if (!result) {
          const no = await this.numbering.next(NUM_PREFIX.SAMPLE);
          result = await this.importOne(id, company, user, visible, no);
        }
        results.push(result);
      } catch (error) {
        if (!(error instanceof BadRequestException || error instanceof NotFoundException)) throw error;
        results.push({ quote_id: id, outcome: 'failed', reason: error.message });
      }
    }
    return results;
  }

  private importOne(id: number, company: number, user: ImportUser, visible: number[] | null, sampleNo?: string) {
    return this.db.transaction(async manager => {
      const quote = await this.quotes.lockForSampleImport(manager, id, visible);
      const [existing] = await this.existing(manager, company, [id]);
      if (existing) {
        if (!Number(existing.linked)) {
          await manager.upsert(SampleQuoteSource, { company_id: company, quote_id: id, sample_id: existing.sample_id, created_sample: 0 }, ['company_id', 'quote_id']);
        }
        return { quote_id: id, quote_no: quote.quote_no, style_no: quote.style_no, sample_id: existing.sample_id, sample_no: existing.sample_no, outcome: 'existing' };
      }
      if (!quote.style_no?.trim()) throw new BadRequestException('请先在报价中补全客户款号');
      if (!sampleNo) return null;
      const items = await manager.find(QuotationItem, { where: { quote_id: id }, order: { sort_order: 'ASC', id: 'ASC' } });
      if (!items.length || items.some(item => !item.item_name?.trim())) {
        throw new BadRequestException('请先在报价明细中补全材料品名');
      }
      const sample = await manager.save(SampleGarment, {
        company_id: company, sample_no: sampleNo, status: SampleStatus.PENDING, make_date: todayLocal(),
        created_by: user.id, customer_id: quote.customer_id, middleman_name: quote.middleman_name,
        buyer_id: quote.buyer_id, buyer_name: quote.buyer_name, buyer_no: quote.buyer_no,
        style_no: quote.style_no, image1: quote.image1, image2: quote.image2,
      });
      await manager.insert(SampleMaterial, items.map((it, index) => ({
        sample_id: sample.id, sort_order: index, item_name: it.item_name, part: it.part, width: it.width,
        colors: it.color, supplier_name: it.supplier, unit: it.unit, qty: it.quote_usage, ref_price: it.rmb_price,
        code_band: it.code_band, puller: it.puller, zipper_teeth: it.zipper_teeth, remark: it.remark,
      })));
      // 原样衣软删后允许重建，只更换本主体的关联。报价 sample_id 专供「样衣转报价」，此处不写入。
      await manager.upsert(SampleQuoteSource, { company_id: company, quote_id: id, sample_id: sample.id, created_sample: 1 }, ['company_id', 'quote_id']);
      await manager.insert(SampleVersion, { sample_id: sample.id, version: 1, action: 'CREATE', operator_id: user.id, remark: '从客户报价导入' });
      return { quote_id: id, quote_no: quote.quote_no, style_no: quote.style_no, sample_id: sample.id, sample_no: sampleNo, outcome: 'created' };
    });
  }
}
