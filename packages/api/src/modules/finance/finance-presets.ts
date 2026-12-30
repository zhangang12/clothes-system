import type { FinAccountCategory, FinAuxType, FinBankParserFormat, FinNormalDir } from '@i9/types';

export interface PresetAccountDef {
  code: string;
  name: string;
  parent_code: string | null;
  category: FinAccountCategory;
  normal_dir: FinNormalDir;
  is_leaf: number;
  aux_type: FinAuxType;
  currency_mode: string;
  remark?: string;
}

export interface PresetBankDef {
  account_code: string;
  bank_name: string;
  currency: string;
  parser_format: FinBankParserFormat;
  purpose: string;
}

/** 达泰现行 4-2-2-2 纯数字科目体系清册（零新增 122105；222102 借方余额即未退税余额） */
export const PRESET_FIN_ACCOUNTS: PresetAccountDef[] = [
  // 资产类
  { code: '1002', name: '银行存款', parent_code: null, category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '100201', name: '银行存款-人民币', parent_code: '1002', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '10020101', name: '南京银行大行宫基本户', parent_code: '100201', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'BANK', currency_mode: 'CNY', remark: '主结算、国库退库、批量代发' },
  { code: '10020102', name: '民生银行城南户', parent_code: '100201', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'BANK', currency_mode: 'CNY', remark: '代付薪资过渡户' },
  { code: '10020103', name: '宁波银行人民币户', parent_code: '100201', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'BANK', currency_mode: 'CNY', remark: '结汇转入与内部划转' },
  { code: '10020108', name: '南京银行1206户', parent_code: '100201', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'BANK', currency_mode: 'CNY', remark: '内销收款与还贷专户' },
  { code: '100202', name: '银行存款-美元', parent_code: '1002', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'USD' },
  { code: '10020204', name: '宁波银行美元户', parent_code: '100202', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'BANK', currency_mode: 'USD', remark: '外销收汇与同流水号结汇' },
  { code: '10020205', name: '南京银行美元户', parent_code: '100202', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'BANK', currency_mode: 'USD', remark: '跨境汇入即期外汇交易' },

  { code: '1122', name: '应收账款', parent_code: null, category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '112201', name: '内销应收', parent_code: '1122', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'CUSTOMER', currency_mode: 'CNY' },
  { code: '112202', name: '外销应收', parent_code: '1122', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'CUSTOMER', currency_mode: 'USD' },

  { code: '1123', name: '预付账款', parent_code: null, category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '112301', name: '供应商预付', parent_code: '1123', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'SUPPLIER', currency_mode: 'CNY' },

  { code: '1221', name: '其他应收款', parent_code: null, category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '122101', name: '员工往来', parent_code: '1221', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'EMPLOYEE', currency_mode: 'CNY' },
  { code: '122102', name: '代扣社保', parent_code: '1221', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY', remark: '工资个人代扣社保（Q-05）' },
  { code: '122103', name: '代扣公积金', parent_code: '1221', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY', remark: '工资个人代扣公积金（Q-05）' },
  { code: '122104', name: '代扣个税', parent_code: '1221', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY', remark: '工资个人代扣个税（Q-05）' },

  { code: '1405', name: '库存商品', parent_code: null, category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '140501', name: '内销库存', parent_code: '1405', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '140502', name: '外销库存', parent_code: '1405', category: 'ASSET', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },

  // 负债类
  { code: '2001', name: '短期借款', parent_code: null, category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '20010101', name: '短期借款-南京银行', parent_code: '2001', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },

  { code: '2202', name: '应付账款', parent_code: null, category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '220201', name: '材料应付', parent_code: '2202', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'SUPPLIER', currency_mode: 'CNY' },
  { code: '220202', name: '包装应付', parent_code: '2202', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'SUPPLIER', currency_mode: 'CNY' },

  { code: '2211', name: '应付职工薪酬', parent_code: null, category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '221101', name: '应付工资', parent_code: '2211', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },

  { code: '2221', name: '应交税费', parent_code: null, category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '222101', name: '应交增值税', parent_code: '2221', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '22210101', name: '进项税额', parent_code: '222101', category: 'LIABILITY', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY', remark: '预留扩展 2221010102 进项税额-进口（Q-16）' },
  { code: '2221010101', name: '进项税额-国内', parent_code: '22210101', category: 'LIABILITY', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '22210102', name: '销项税额', parent_code: '222101', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '22210108', name: '进项税额转出', parent_code: '222101', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '222102', name: '待抵扣进项税', parent_code: '2221', category: 'LIABILITY', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY', remark: '核算待勾选采购进项及出口退税进项；借方余额即为未退税余额（方案 C）' },

  { code: '2241', name: '其他应付款', parent_code: null, category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '224103', name: '单位社保', parent_code: '2241', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '224104', name: '单位公积金', parent_code: '2241', category: 'LIABILITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },

  // 所有者权益
  { code: '4001', name: '实收资本', parent_code: null, category: 'EQUITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '400101', name: '实收资本', parent_code: '4001', category: 'EQUITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '4103', name: '本年利润', parent_code: null, category: 'EQUITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '410301', name: '本年利润', parent_code: '4103', category: 'EQUITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '4104', name: '利润分配', parent_code: null, category: 'EQUITY', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '410406', name: '未分配利润', parent_code: '4104', category: 'EQUITY', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },

  // 损益类
  { code: '6001', name: '主营业务收入', parent_code: null, category: 'PL', normal_dir: 'CREDIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '600101', name: '内销收入', parent_code: '6001', category: 'PL', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '600102', name: '外销收入', parent_code: '6001', category: 'PL', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },

  { code: '6401', name: '主营业务成本', parent_code: null, category: 'PL', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '640101', name: '内销成本', parent_code: '6401', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '640102', name: '外销成本', parent_code: '6401', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY', remark: '外销商品成本及出口退税尾差归集' },

  { code: '6601', name: '销售费用', parent_code: null, category: 'PL', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660113', name: '差旅费', parent_code: '6601', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660115', name: '运输、仓储费', parent_code: '6601', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660116', name: '样品费', parent_code: '6601', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660117', name: '检测费', parent_code: '6601', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660118', name: '快递费', parent_code: '6601', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660119', name: '报关费', parent_code: '6601', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },

  { code: '6602', name: '管理费用', parent_code: null, category: 'PL', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '66020101', name: '工资', parent_code: '6602', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '66020105', name: '单位社保', parent_code: '6602', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '66020106', name: '单位公积金', parent_code: '6602', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660209', name: '办公费', parent_code: '6602', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '66020906', name: '交通费', parent_code: '6602', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },

  { code: '6603', name: '财务费用', parent_code: null, category: 'PL', normal_dir: 'DEBIT', is_leaf: 0, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660301', name: '利息收入', parent_code: '6603', category: 'PL', normal_dir: 'CREDIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660302', name: '利息支出', parent_code: '6603', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660303', name: '手续费', parent_code: '6603', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
  { code: '660304', name: '汇兑损益', parent_code: '6603', category: 'PL', normal_dir: 'DEBIT', is_leaf: 1, aux_type: 'NONE', currency_mode: 'CNY' },
];

export const PRESET_BANK_ACCOUNTS: PresetBankDef[] = [
  { account_code: '10020101', bank_name: '南京银行大行宫基本户', currency: 'CNY', parser_format: 'NJCB', purpose: '主结算、国库退库、批量代发' },
  { account_code: '10020102', bank_name: '民生银行城南户', currency: 'CNY', parser_format: 'CMBC', purpose: '代付过渡户薪资发放' },
  { account_code: '10020103', bank_name: '宁波银行人民币户', currency: 'CNY', parser_format: 'NBCB', purpose: '结汇转入与内部划转' },
  { account_code: '10020108', bank_name: '南京银行1206户', currency: 'CNY', parser_format: 'NJCB', purpose: '内销收款、还贷与入息' },
  { account_code: '10020204', bank_name: '宁波银行美元户', currency: 'USD', parser_format: 'NBCB', purpose: '外销收汇与同流水号结汇' },
  { account_code: '10020205', bank_name: '南京银行美元户', currency: 'USD', parser_format: 'NJCB', purpose: '跨境汇入即期外汇交易' },
];
