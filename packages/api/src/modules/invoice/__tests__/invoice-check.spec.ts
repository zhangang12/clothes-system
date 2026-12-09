import 'reflect-metadata';
import { UserRole } from '@i9/types';
import { CHECK_KINDS, invoiceChecklist } from '../invoice-check';
import { ExportInvoiceService } from '../export-invoice.service';

const finance = { id: 3, role: UserRole.FINANCE, menu_keys: ['export-invoices','orders','contracts','settlements'] };
const invoice: any = { id: 1, company_id: 1, invoice_no: 'TICKET-A', currency: 'USD', total_amount: 100, settled: true,
  receipt_total: 100, receipt_balance: 0, confirmed_fee: 0, collection_status: '已收齐', items: [{order_id: 2, order_no:'ORDER',amount:100}],
  receipts: [{id: 4, receipt_date:'2026-12-01', amount:100, conversion_amount:100, slip_url:'slip', fees:[]}] };
const order = {id:2,order_no:'ORDER',status:'CONFIRMED',att_po:'po',shipments:1};
const settlement = {id:10,order_id:2,settlement_no:'JS-A',status:'CONFIRMED',refund_status:'NOT_APPLICABLE',profit_reviewed_at:'2026-12-01',final_profit:50,needs_recalc:0};
const attached = CHECK_KINDS.slice(0,5).map((kind,i)=>({ id:i+1,kind,file_url:'file'+i,created_by:3 }));
const own = {settlement_id:10,invoice_id:1,receipt_id:4,amount:100};
function database(options: {
  docs?: any[]; orders?: any[]; contracts?: any[]; settlements?: any[]; allocations?: any[]; proofs?: any[];
  /** §4.7 单票核对联动：默认无税务系统记录，既有用例的完成态不受影响 */
  taxDeclarations?: any[]; taxInvoices?: any[];
} = {}) {
  return { query: jest.fn(async (sql: string) => {
    if (sql.includes('FROM invoice_check_document d')) return options.docs ?? attached;
    if (sql.includes('FROM order_main o WHERE')) return options.orders ?? [order];
    if (sql.includes('FROM contract WHERE')) return options.contracts ?? [];
    if (sql.includes('FROM settlement s JOIN')) return options.settlements ?? [settlement];
    if (sql.includes('FROM settlement_receipt a')) return options.allocations ?? [own];
    if (sql.includes('FROM settlement_refund_entry')) return options.proofs ?? [];
    if (sql.includes('FROM customs_doc c')) return []; // 管理级账号（ALL_MENUS 含 ai-tools）会查装箱单来源
    if (sql.includes('FROM export_tax_declaration')) return options.taxDeclarations ?? [];
    if (sql.includes('FROM export_tax_invoice_line')) return options.taxInvoices ?? [];
    throw new Error(sql);
  }) };
}
describe('出口单票核对', () => {
  it('必需原件按类别计数，原件与已完成的四个业务环节分别判定', async () => {
    const db = database({docs:attached.filter(d => d.kind!=='报关单').concat(attached[0])});
    const sheet = await invoiceChecklist(db as any,invoice,finance);
    expect(sheet.summary).toMatchObject({business_done:true,closed:false,archive_count:4,headline:'业务已办完 · 原件缺报关单'});
    expect((await invoiceChecklist(database() as any,invoice,finance)).summary.closed).toBe(true);
  });
  it('只计算本票的结算及退税，其他票的草稿和无主批次不挡已足额分摊的票', async () => {
    const other = {...settlement,id:11,settlement_no:'JS-B',status:'DRAFT'};
    const db = database({settlements:[settlement,other,{...other,id:12}],allocations:[own,{...own,settlement_id:11,invoice_id:9,receipt_id:40}]});
    const sheet = await invoiceChecklist(db as any,invoice,finance);
    expect(sheet.summary.closed).toBe(true);
    expect(JSON.stringify(sheet)).not.toContain('JS-B');
    expect(db.query.mock.calls.filter(([s])=>s.includes('FROM settlement_refund_entry'))).toHaveLength(1);
  });
  it('同单同批无来源显示待确认，部分分摊也不能判定完成', async () => {
    const db = database({settlements:[settlement,{...settlement,id:12}],allocations:[{...own,amount:40}]});
    const sheet=await invoiceChecklist(db as any,invoice,finance);
    expect(sheet.summary.blockers).toEqual(expect.arrayContaining(['结算归属待确认','分摊待核对']));
    expect(sheet.summary.closed).toBe(false);
  });
  it('电子签章看签章记录，纸章看照片，草稿订单已有出货仍然待核实', async () => {
    const db=database({orders:[{...order,status:'DRAFT'}],contracts:[
      {id:1,stamp_mode:'ESEAL',stamped_at:'2026-12-01',stamped_by_supplier:'supplier'},
      {id:2,stamp_mode:'PAPER'},{id:3,stamp_mode:'PAPER',stamp_paper_url:'paper'},{id:4,stamp_mode:'ESEAL'},
      {id:5,stamped_at:'2026-11-18',stamped_by_supplier:'经办人',snapshot_stamp:'2026-11-18T09:00:00.000Z'},
      {id:6,stamp_mode:'ESEAL',stamped_at:'2026-12-01',stamped_by_supplier:'supplier',revised:1},
      {id:7,stamped_at:'2026-12-01',stamped_by_supplier:'supplier',snapshot_stamp:'null'}]});
    const items=(await invoiceChecklist(db as any,invoice,finance)).stages[2].items;
    expect(items.filter(i=>i.key.startsWith('contract')).map(i=>i.status)).toEqual(['done','warn','done','warn','done','warn','warn']);
    expect(items.find(i=>i.key==='draft-2')?.state_label).toBe('订单草稿');
  });
  it('历史退税流水不足须补证，结算单净利始终指整张结算单', async () => {
    const db=database({settlements:[{...settlement,refund_status:'RECEIVED',tax_refund:20}],proofs:[{settlement_id:10,amount:10,bank_ref:'ref'}]});
    const items=(await invoiceChecklist(db as any,invoice,finance)).stages[3].items;
    expect(items[0]).toMatchObject({status:'warn',state_label:'历史凭证待补'});
    expect(items[1].detail).toContain('整张结算单');
  });
  it('无权限不返回财务金额、附件和订单行，永不显示办结', async () => {
    const db=database();
    const sheet=await invoiceChecklist(db as any,invoice,{id:9,role:UserRole.SHIPPING,menu_keys:['export-invoices']});
    expect(sheet.summary).toMatchObject({closed:false,has_restricted:true});
    expect(sheet.stages[3]).toMatchObject({status:'restricted',items:[]});
    expect(db.query.mock.calls.some(([s])=>s.includes('FROM settlement '))).toBe(false);
    expect(sheet.archives[0].uploaded_docs[0].can_delete).toBe(false);
  });
  it('零收汇时可登记收汇，结汇无空操作；核实扣费指向原收汇及费用类别', async () => {
    const empty = await invoiceChecklist(database() as any,{...invoice,settled:false,receipts:[],receipt_total:0,receipt_balance:100},finance);
    expect(empty.stages[0].items[0].action?.type).toBe('open_add_receipt');
    expect(empty.stages[1].items[0].action).toBeUndefined();
    const pending = await invoiceChecklist(database() as any,{...invoice,settled:false,receipt_balance:10,receipts:[{...invoice.receipts[0],amount:90,conversion_amount:null,
      fees:[{status:'PENDING',payer:'COMPANY',amount:10,fee_type:'DISCOUNT_INTEREST'}]}]},finance);
    expect(pending.stages[0].items.find(i=>i.key.startsWith('fee-'))?.action).toMatchObject({type:'open_fee',receipt_id:4,kind:'DISCOUNT_INTEREST'});
    expect(pending.stages[1].items[0].action).toMatchObject({type:'open_conversion',receipt_id:4});
  });
});
describe('归档原件删除', () => {
  function removal(uploader:number, slip=false, remaining=false, exists=true) {
    const query=jest.fn(async(sql:string)=>{
      if(sql.includes('FOR UPDATE'))return exists?[{file_url:'/api/v1/uploads/file?p=private%2Fcheck-documents%2F1%2F00000000-0000-0000-0000-000000000001.pdf',created_by:uploader}]:[];
      if(sql.includes('FROM invoice_receipt'))return slip?[{id:1}]:[];
      if(sql.startsWith('DELETE'))return [];
      return remaining?[{id:2}]:[];
    });
    let committed=false;
    const transaction=jest.fn(async(fn)=>{const value=await fn({findOne:jest.fn().mockResolvedValue({id:1}),query});committed=true;return value;});
    const resolvePath=jest.fn(()=>{expect(committed).toBe(true);return null;});
    const service=new ExportInvoiceService({} as any,{} as any,{} as any,{transaction} as any,{resolvePath} as any);
    return {service,query,resolvePath};
  }
  it('仅本人或管理、财务可删，仍在使用的水单和其他归档引用受到保护',async()=>{
    const actor={id:8,role:UserRole.BUSINESS};
    await expect(removal(3).service.removeCheckDocument(1,2,actor)).rejects.toMatchObject({status:403});
    await expect(removal(8,true).service.removeCheckDocument(1,2,actor)).rejects.toMatchObject({status:400});
    await expect(removal(8,false,false,false).service.removeCheckDocument(1,2,actor)).rejects.toMatchObject({status:404});
    const shared=removal(8,false,true);await shared.service.removeCheckDocument(1,2,actor);expect(shared.resolvePath).not.toHaveBeenCalled();
    for(const caller of [actor,finance,{id:9,role:UserRole.ADMIN}]) {
      const own=removal(8);await own.service.removeCheckDocument(1,2,caller);expect(own.resolvePath).toHaveBeenCalledTimes(1);
    }
  });
});

// ===== 2026-12-09 单票核对业务闭环 §1.2 / §2.3 / §5.1：扣费直达入口与合同签章细分状态（TC-CHK-01~04）=====
describe('单票核对扣费入口与合同签章（TC-CHK）', () => {
  const actorOf = (role: UserRole) => ({ id: 9, role, menu_keys: ['export-invoices', 'orders', 'contracts', 'settlements'] });
  // 未收齐（部分收汇）的票：receipts 笔数、各笔 PENDING 扣费可定制
  const unpaid = (receiptCount = 1, feesByReceipt: Record<number, any[]> = {}) => ({
    ...invoice, settled: false, receipt_total: 90, receipt_balance: 10, collection_status: '部分收汇',
    receipts: Array.from({ length: receiptCount }, (_, i) => ({
      id: i + 1, receipt_date: '2026-12-0' + (i + 1), amount: 45, conversion_amount: 45, slip_url: 'slip',
      fees: feesByReceipt[i] ?? [],
    })),
  });
  const collectionItem = async (inv: any, actor: any) => {
    const sheet = await invoiceChecklist(database() as any, inv, actor);
    return sheet.stages[0].items.find((i) => i.key === 'collection');
  };

  it('TC-CHK-01 单笔收汇：主按钮补登收汇，次按钮 open_fee 直达扣费（ADMIN/FINANCE 核实、BUSINESS 登记）', async () => {
    const inv = unpaid(1);
    for (const [actor, label] of [
      [actorOf(UserRole.ADMIN), '核实扣费'],
      [finance, '核实扣费'],
      [actorOf(UserRole.FINANCE), '核实扣费'],
      [actorOf(UserRole.BUSINESS), '登记扣费'],
    ] as const) {
      const item = (await collectionItem(inv, actor as any))!;
      expect(item.action).toMatchObject({ type: 'open_add_receipt', label: '补登收汇' });
      expect(item.secondary_action).toEqual({ type: 'open_fee', receipt_id: 1, label });
    }
  });

  it('TC-CHK-02 多笔收汇：次按钮 open_receipts 定位逐笔收汇表', async () => {
    const inv = unpaid(2);
    expect((await collectionItem(inv, finance))!.secondary_action).toEqual({ type: 'open_receipts', label: '核实扣费' });
    expect((await collectionItem(inv, actorOf(UserRole.BUSINESS)))!.secondary_action).toEqual({ type: 'open_receipts', label: '登记扣费' });
  });

  it('TC-CHK-03 PENDING 扣费：ADMIN 与 FINANCE 返回 open_fee，BUSINESS 不返回确认按钮', async () => {
    const inv = unpaid(1, { 0: [{ status: 'PENDING', payer: 'COMPANY', amount: 10, fee_type: 'DISCOUNT_INTEREST' }] });
    const feeItem = async (actor: any) => {
      const sheet = await invoiceChecklist(database() as any, inv, actor);
      return sheet.stages[0].items.find((i) => i.key.startsWith('fee-'))!;
    };
    const byAdmin = await feeItem(actorOf(UserRole.ADMIN));
    expect(byAdmin).toMatchObject({ owner: '财务 / 管理员' });
    expect(byAdmin.action).toMatchObject({ type: 'open_fee', receipt_id: 1, kind: 'DISCOUNT_INTEREST', label: '核实扣费' });
    expect((await feeItem(finance)).action).toMatchObject({ type: 'open_fee', receipt_id: 1 });
    const byBusiness = await feeItem(actorOf(UserRole.BUSINESS));
    expect(byBusiness.action).toBeUndefined();
    expect(byBusiness.detail).toContain('财务或管理员');
  });

  it('TC-CHK-04 合同签章四种细分状态：未推送/改版待重签/待补纸质件/已有纸质件', async () => {
    const contracts = [
      { id: 11, contract_no: 'HT-DRAFT', portal_status: 'DRAFT', stamp_mode: null, stamp_paper_url: null, revised: 0 },
      { id: 12, contract_no: 'HT-REV', portal_status: 'PUSHED', revised: 1, stamp_mode: 'ESEAL', stamped_at: '2026-12-01', stamped_by_supplier: 'supplier' },
      { id: 13, contract_no: 'HT-PAPER-TODO', portal_status: 'PUSHED', stamp_mode: 'PAPER', stamp_paper_url: null, revised: 0 },
      { id: 14, contract_no: 'HT-PAPER-DONE', portal_status: 'STAMPED', stamp_mode: 'PAPER', stamp_paper_url: '/api/v1/uploads/file?p=paper%2Fstamp.png', revised: 0, stamped_at: '2026-12-01', stamped_by_supplier: 'PC补录:admin' },
    ];
    const sheet = await invoiceChecklist(database({ contracts }) as any, invoice, finance);
    const byKey = new Map(sheet.stages[2].items.filter((i) => i.key.startsWith('contract-')).map((i) => [i.key, i]));

    const draft = byKey.get('contract-11')!;
    expect(draft).toMatchObject({ status: 'warn', state_label: '合同未推送', owner: '业务' });
    expect(draft.detail).toBeTruthy();
    expect(draft.action).toMatchObject({ type: 'route', label: '去补盖章件' });
    expect((draft.action as any).route).toContain('#contract-stamp');

    const revised = byKey.get('contract-12')!;
    expect(revised.state_label).toBe('改版待重签');
    expect(revised.detail).toBeTruthy();
    expect((revised.action as any).label).toBe('去补盖章件');

    const paperTodo = byKey.get('contract-13')!;
    expect(paperTodo.state_label).toBe('待补纸质盖章件');
    expect(paperTodo.detail).toBeTruthy();
    expect((paperTodo.action as any).label).toBe('去补盖章件');

    const paperDone = byKey.get('contract-14')!;
    expect(paperDone).toMatchObject({ status: 'done', state_label: '已有纸质盖章件', detail: '' });
    expect(paperDone.action).toMatchObject({ type: 'route', label: '查看合同' });
    expect((paperDone.action as any).route).toBe('/contracts/14/edit#contract-stamp');
  });
});
