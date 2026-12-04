import { NotFoundException } from '@nestjs/common';
import { withCompany } from '../../../common/company-scope';
import { QuoteSampleImportService } from '../quote-sample-import.service';
import { SampleMaterial } from '../sample-material.entity';
import { SampleQuoteSource } from '../sample-quote-source.entity';

describe('报价导入样衣', () => {
  function fixture() {
    const source = { id: 8, quote_no: 'Q-8', style_no: 'FW26-8', customer_id: 12, buyer_id: 13 };
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      find: jest.fn().mockResolvedValue([{ item_name: '里布', rmb_price: '1.9876', quote_usage: '2.1234', unit: '米' }]),
      save: jest.fn().mockResolvedValue({ id: 25 }), insert: jest.fn(), upsert: jest.fn(),
    };
    const db = { manager, transaction: (work: Function) => work(manager) };
    const quote = { lockForSampleImport: jest.fn().mockResolvedValue(source) };
    const customers = { visibleCustomerIds: jest.fn().mockResolvedValue([12, 13]) };
    const numbers = { next: jest.fn().mockResolvedValue('S-25') };
    const service = new QuoteSampleImportService(db as any, quote as any, customers as any, numbers as any);
    const run = (ids: number[]) => withCompany(3, () => service.import(ids, { id: 5, role: 'BUSINESS' }));
    return { manager, quote, numbers, run };
  }

  it('只对客户选定的报价创建快照，报价数量与实际耗用留给各自业务填写', async () => {
    const { run, manager, numbers } = fixture();
    expect(await run([8, 8])).toEqual([expect.objectContaining({ outcome: 'created', sample_id: 25 })]);
    expect(numbers.next).toHaveBeenCalledTimes(1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({ company_id: 3, customer_id: 12, buyer_id: 13, style_no: 'FW26-8', status: 'PENDING' });
    expect(manager.save.mock.calls[0][1]).not.toHaveProperty('sample_qty');
    const material = manager.insert.mock.calls.find(([type]) => type === SampleMaterial)[1][0];
    expect(material).toMatchObject({ item_name: '里布', qty: '2.1234', ref_price: '1.9876', unit: '米' });
    expect(material).not.toHaveProperty('actual_usage');
    expect(manager.upsert).toHaveBeenCalledWith(SampleQuoteSource, { company_id: 3, quote_id: 8, sample_id: 25, created_sample: 1 }, ['company_id', 'quote_id']);
  });

  it('原样衣继续使用，明确选中时登记来源关系；之后重复导入不再写入', async () => {
    const { run, manager, numbers } = fixture();
    const original = { sample_id: 31, sample_no: 'S-31', quote_id: 8 };
    manager.query.mockResolvedValueOnce([{ ...original, linked: 0 }]).mockResolvedValue([{ ...original, linked: 1 }]);
    expect((await run([8]))[0]).toMatchObject({ outcome: 'existing', sample_id: 31 });
    expect((await run([8]))[0]).toMatchObject({ outcome: 'existing', sample_id: 31 });
    expect(manager.upsert).toHaveBeenCalledTimes(1);
    expect(manager.upsert.mock.calls[0][1].created_sample).toBe(0);
    expect(numbers.next).not.toHaveBeenCalled();
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('无法访问的报价单项退回，不泄露客户款号，不阻断其余报价', async () => {
    const { run, quote } = fixture();
    quote.lockForSampleImport.mockRejectedValueOnce(new NotFoundException('报价单 #7 不存在'));
    const result = await run([7, 8]);
    expect(result[0]).toEqual({ quote_id: 7, outcome: 'failed', reason: '报价单 #7 不存在' });
    expect(result[1]).toMatchObject({ quote_id: 8, outcome: 'created' });
  });
});
