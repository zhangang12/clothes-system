import { execFile } from 'child_process';
import { join } from 'path';
import { existsSync } from 'fs';

export interface Candidate {
  number: string;
  score: number;
  box: number[];
}
export interface Result {
  candidates: Candidate[];
  automatic?: boolean;
  message?: string;
}
let running = false;
export async function readInvoiceNumber(file: string): Promise<Result> {
  if (running) return { candidates: [], message: '识别服务正在处理另一张票，请重试或手填票号' };
  running = true;
  try {
    return await new Promise<Result>((resolve) => {
      const bundled = join(__dirname, '../../../../../.venv-invoice-ocr/bin/python');
      execFile(
        process.env.INVOICE_OCR_PYTHON || (existsSync(bundled) ? bundled : 'python3'),
        [join(__dirname, 'invoice-number.py'), file],
        {
          timeout: 45000,
          maxBuffer: 128 * 1024,
          env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
        },
        (error, stdout) => {
          if (!error) {
            try {
              const parsed = JSON.parse(stdout.trim().split('\n').pop());
              if (Array.isArray(parsed.candidates)) return resolve(parsed);
            } catch {
              /* manual entry remains available */
            }
          }
          resolve({ candidates: [], message: '原件已保存，本次未能识别，请核对后手填或重新选择图片' });
        }
      );
    });
  } finally {
    running = false;
  }
}
