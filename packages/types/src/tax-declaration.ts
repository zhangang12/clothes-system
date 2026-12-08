export const TAX_DECLARATION_COLUMNS = [
  '出口货物报关单号', '出口合同号', '出口日期', '数据类型', '征免类型', '申报业务',
  '海关商品代码', '海关商品名称', '监管方式', '成交方式', '成交单位', '成交数量',
  '成交货币', '成交总价', '美元离岸价', '人民币离岸价', '法定单位', '法定出口数量',
  '第二计量单位', '第二单位出口数量', '导入时间',
] as const;

export type TaxColumn = typeof TAX_DECLARATION_COLUMNS[number];
export type TaxSourceValues = Record<TaxColumn, string>;
export type TaxImportAction = 'add' | 'update' | 'unchanged' | 'older';

export interface TaxImportLine {
  row: number;
  declarationNo: string;
  contractNo: string;
  action: TaxImportAction;
  changes: { field: TaxColumn; before: string; after: string }[];
}
export interface TaxImportPreview {
  companyId: number;
  token: string;
  counts: Record<TaxImportAction, number>;
  duplicateRows: number;
  lines: TaxImportLine[];
}
export interface TaxDeclarationItem {
  declaration_no: string;
  source_values: TaxSourceValues;
  source_file: string;
}
