import type { TaxDeclarationItem, TaxImportPreview } from '@i9/types';
import { http } from './index';

function upload(file: File, token?: string) {
  const data = new FormData();
  data.append('file', file);
  if (token) data.append('token', token);
  return data;
}
export const exportTaxApi = {
  list: (params: { page: number; size: number; keyword: string; state: string }) =>
    http.get<unknown, { data: TaxDeclarationItem[]; total: number }>('/export-tax', { params }),
  preview: (file: File) =>
    http.post<unknown, { data: TaxImportPreview }>('/export-tax/preview', upload(file), { timeout: 60000 }),
  confirm: (file: File, token: string) =>
    http.post<unknown, { data: TaxImportPreview['counts'] }>('/export-tax/import', upload(file, token), { timeout: 120000 }),
};
