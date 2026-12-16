import { DataSource } from 'typeorm';
import { calculateCostSheet } from '@i9/types';
import { withCompany } from '../src/common/company-scope';
import { ChangeLog } from '../src/common/changelog/change-log.entity';
import { Settlement } from '../src/modules/settlement/settlement.entity';
import { SettlementService } from '../src/modules/settlement/settlement.service';
import { costDocumentLinks, loadSettlementCosts, publicOrderCosts } from '../src/modules/settlement/order-costs';

describe('#203 结算单按款核对费用', () => {
  const db = new DataSource({type: 'mysql', host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
    username: process.env.DB_USER, password: process.env.DB_PASS, database: process.env.DB_NAME,
    entities: [Settlement, ChangeLog]});
  beforeAll(() => db.initialize());
  afterAll(() => db.isInitialized && db.destroy());
  it('三款分行计价、溯源、待分摊、同款多单和草稿手填费用', async () => {
    const qr = db.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await withCompany(1, async () => {
        const m = qr.manager, tag = 'F203' + Date.now().toString(36);
        const insert = async (table: string, fields: Record<string, unknown>) => {
          const cols = Object.keys(fields);
          const r = await m.query('INSERT INTO ' + table + ' (' + cols.join(',') + ') VALUES (' + cols.map(() => '?').join(',') + ')', Object.values(fields));
          return Number(r.insertId);
        };
        const first = tag+'G', second = tag+'B', style = tag+'M';
        const order = async (suffix: string, st: string, qty: number, customer = 1, company = 1) =>
          insert('order_main', {order_no:tag+suffix, style_no:st, customer_id:customer, company_id:company, qty_total:qty, created_by:1});
        const head = await order('H',first,2896), target = await order('T',style,4729);
        await order('B',second,3126);
        const contract = await insert('contract',{contract_no:tag+'C', company_id:1, order_id:head,type:'PROCESS',
          factory_id:1,total_amount:672955,portal_status:'STAMPED',created_by:1});
        const amounts = [[first,2896,45,2900],[second,3126,45,3130],[style,4729,85,4733]] as const;
        const rec = await insert('reconciliation',{reconcile_no:tag+'R', company_id:1, contract_id:contract,style_no:first,
          type:'CONTRACT', total_amount:666829, status:'CONFIRMED', created_by:1});
        const ship = await insert('contract_shipment',{contract_id:contract,qty:10763,amount:673655, approval_status:'APPROVED'});
        await insert('reconciliation_shipment',{reconcile_id:rec,shipment_id:ship,contract_id:contract,item_name:'批次',
          qty:10763,snapshot_unit_price:1,amount:673655});
        for (const [st,qty,price,actual] of amounts) {
          const line = await insert('contract_material',{contract_id:contract,style_no:st,item_name:'加工费',qty,unit_price:price,amount:qty*price});
          await insert('contract_shipment_item',{shipment_id:ship,material_id:line,qty:actual,unit_price:price,amount:actual*price});
        }
        for (const [name, amount] of [['空运',-8500],['装柜',1674]])
          await insert('reconciliation_expense_item',{reconcile_id:rec,expense_name:name,amount});
        const fee = await insert('reconciliation',{reconcile_no:tag+'E', company_id:1, style_no:style,type:'NO_CONTRACT',
          sub_type:'EXPENSE', total_amount:130, status:'CONFIRMED',created_by:1});
        await insert('reconciliation_expense_item',{reconcile_id:fee,expense_name:'验货',style_no:style,amount:130});
        // 同客户的另一订单贡献独立用料，料的订单用量须以本订单件数计算。
        const sibling = await order('S',style,10);
        await insert('order_material',{order_id:sibling,item_name:'贴标',net_usage:2});
        await insert('order_shipment',{order_id:target,shipment_date:'2026-12-01',qty:100,created_by:1});
        const read = () => loadSettlementCosts(m,target);
        const report = await read(), links = await costDocumentLinks(m,report), ws = report.style_sheet;
        expect(ws.order_count).toBe(2);
        expect(ws.sources.filter(r => r.category === '加工')).toHaveLength(1);
        expect(ws.sources.find(r => r.category === '加工')).toMatchObject({contract_amount:401965,confirmed:402305,shipped:4733});
        expect(ws.pending.filter(r => r.kind === '待分配').map(r=>r.amount).sort((a,b)=>a-b)).toEqual([-8500,1674]);
        expect(links[tag+'C']).toEqual({type:'contract',id:String(contract)});
        expect(links[tag+'R']).toEqual({type:'reconciliation',id:String(rec)});
        const calc = (edits = {}) => calculateCostSheet(ws.sources, ws.order_qty, ws.shipped, edits);
        expect(calc().rows.find(r=>r.name==='贴标').ordered).toBe(20);
        expect(calc().total).toBe(402435);
        expect((await read()).style_sheet.sources).toEqual(ws.sources);
        expect(publicOrderCosts(report,false)).not.toHaveProperty('worksheet');
        expect(publicOrderCosts(report,false,true)).toHaveProperty('worksheet');
        const set = await insert('settlement',{settlement_no:tag+'JS',company_id:1,order_id:target,created_by:1});
        const service: SettlementService = Object.assign(Object.create(SettlementService.prototype),
          {dataSource:{transaction: (first: string | Function, fn?: Function) => (typeof first === 'function' ? first : fn)(m)},
            config:{getNumber: async () => 7}});
        const row = { key:'manual-'+'0'.repeat(32),name:'临时运费',amount:300 };
        expect(await service.saveCostSheet(set,{revision:0,rows:[row]},1)).toEqual({revision:1});
        const stored = async () => {
          const [r] = await m.query('SELECT cost_sheet_edits FROM settlement WHERE id=?',[set]);
          return typeof r.cost_sheet_edits === 'string' ? JSON.parse(r.cost_sheet_edits) : r.cost_sheet_edits;
        };
        expect(calc(await stored())).toMatchObject({total:402735,unit:4027.35});
        await expect(service.saveCostSheet(set,{revision:0,rows:[]},1)).rejects.toThrow('其他人员');
        await expect(service.saveCostSheet(set,{revision:1,rows:[{...row,name:' '}]},1)).rejects.toThrow('名称');
        await expect(service.saveCostSheet(set,{revision:1,rows:[{key:'unknown',amount:9}]},1)).rejects.toThrow('成本行');
        await expect(withCompany(2,()=>service.saveCostSheet(set,{revision:1,rows:[]},1))).rejects.toThrow('当前公司');
        await service.saveCostSheet(set,{revision:1,rows:[{...row,amount:200}]},1);
        expect(calc(await stored()).total).toBe(402635);
        await service.saveCostSheet(set,{revision:2,rows:[]},1);
        expect(calc(await stored()).total).toBe(402435);
        expect(await m.countBy(ChangeLog,{biz_type:'SETTLEMENT',biz_id:set,field:'手填费用'})).toBe(3);
        await m.query('UPDATE settlement SET profit_ready=1 WHERE id=?', [set]);
        await expect(service.confirm(set)).rejects.toThrow('补齐已付款成本');
        await m.query('UPDATE settlement SET goods_amount_tax=?, needs_recalc=0 WHERE id=?',[402435,set]);
        await service.confirm(set);
        await m.query('UPDATE reconciliation_expense_item SET amount=990 WHERE reconcile_id=?', [fee]);
        const frozen = await service.orderCosts(0,false,set,true);
        expect(frozen.snapshot).toBe('结算确认时的快照');
        expect(frozen.worksheet.sources.find(r => r.name === '验货').confirmed).toBe(130);
        expect((await read()).style_sheet.sources.find(r => r.name === '验货').confirmed).toBe(990);
        await expect(service.saveCostSheet(set,{revision:3,rows:[row]},1)).rejects.toThrow('草稿');
        // 跨主体、换客户后均无法领取这份合同的加工费。
        const foreignCo = await order('X',style,10,1,2);
        const otherCustomer = await order('Y',style,10,2);
        const foreign = await withCompany(2,()=>loadSettlementCosts(m,foreignCo));
        expect(foreign.style_sheet.sources).toHaveLength(0);
        expect((await loadSettlementCosts(m,otherCustomer)).style_sheet.sources).toHaveLength(0);
        const ambiguous = (await read()).style_sheet;
        expect(ambiguous.sources.some(r => r.name === '验货')).toBe(false);
        expect(ambiguous.pending.some(r => r.description.includes('多个客户') && r.amount == null)).toBe(true);
      });
    } finally { await qr.rollbackTransaction(); await qr.release(); }
  });
});
