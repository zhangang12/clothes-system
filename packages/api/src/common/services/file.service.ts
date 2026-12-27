import { currentCompanyId } from '../company-scope';
import { Injectable, OnModuleInit, BadRequestException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { diskStorage, Options } from 'multer';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { UPLOAD_MAX_BYTES } from '@i9/types';

import { DataSource, EntityManager } from 'typeorm';
import { companyFile, fileGrant, storedCompanyFile, checkDocumentCompany } from './company-file-access';

export interface UploadedFileInfo {
  originalName: string;
  storedName: string;
  relativePath: string; // 相对于 uploadRoot 的路径，用于写入数据库
  size: number;
  mimeType: string;
}

@Injectable()
export class FileService implements OnModuleInit {
  private readonly uploadRoot: string;

  // 受支持的真实文件类型(magic bytes 判定)→ 规范扩展名 + 响应 Content-Type。
  // 只允许无法在浏览器内联执行脚本的类型(光栅图/PDF/Excel),杜绝 HTML/SVG/JS 上传后被内联渲染(存储型 XSS)。
  private static readonly CONTENT_TYPES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xls': 'application/vnd.ms-excel',
  };

  constructor(private readonly config: ConfigService, @Optional() private readonly db?: DataSource) {
    this.uploadRoot = config.get('UPLOAD_ROOT', '/data/uploads');
  }

  onModuleInit() {
    fs.mkdirSync(this.uploadRoot, { recursive: true });
  }

  /**
   * 生成 multer diskStorage 配置，按日期分子目录
   */
  getMulterOptions(subDir: string): Options {
    return {
      storage: diskStorage({
        destination: (req, _file, cb) => {
          const today = new Date();
          // 敏感附件(身份证/水单/发票等)落 private/ 子目录,读取须签名令牌(总览走查P0#7)
          const sensitive = this.isSensitiveUpload(req);
          const dir = path.join(
            this.uploadRoot,
            sensitive ? 'private' : subDir,
            String(today.getFullYear()),
            String(today.getMonth() + 1).padStart(2, '0'),
          );
          fs.mkdir(dir, { recursive: true }, (err) => cb(err ?? null, dir));
        },
        filename: (_req, file, cb) => {
          const ext = path.extname(file.originalname);
          cb(null, `${uuidv4()}${ext}`);
        },
      }),
      limits: { fileSize: UPLOAD_MAX_BYTES }, // 100MB（10-01 起），与前端上传前检查同一个数（@i9/types）
      fileFilter: (_req, file, cb) => {
        const allowed = [
          'image/jpeg', 'image/png', 'image/webp',
          'application/pdf',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.ms-excel',
          // 部分系统/浏览器把 xlsx/xls(乃至 pdf)报成通用容器 MIME(Windows 尤其常见);
          // 放行后由 finalizeUpload 的 magic-byte 内容校验兜底把关——HTML/SVG/JS 等无合法魔数者
          // 仍会被删除并返回 400,既修「合法 Excel 被误拒并 500」又不削弱防存储型 XSS。
          'application/octet-stream', 'application/zip', 'application/x-zip-compressed',
        ];
        // 不在名单者静默丢弃(controller 以 400「未接收到文件」兜底),避免 cb(Error) 造成 500。
        cb(null, allowed.includes(file.mimetype));
      },
    };
  }

  /**
   * 按文件头 magic bytes 判定真实类型,返回规范扩展名;不受支持返回 null。
   * (不信任客户端 Content-Type / 原始扩展名)
   */
  detectExt(fullPath: string): string | null {
    let fd: number | null = null;
    try {
      fd = fs.openSync(fullPath, 'r');
      const buf = Buffer.alloc(16);
      const n = fs.readSync(fd, buf, 0, 16, 0);
      if (n >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
      if (n >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
      if (n >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
      if (n >= 4 && buf.toString('ascii', 0, 4) === '%PDF') return '.pdf';
      if (n >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return '.xlsx'; // ZIP → xlsx
      if (n >= 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) return '.xls'; // OLE2 → xls
      return null;
    } catch {
      return null;
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }

  /**
   * 落盘后校验:按真实内容判定类型,不受支持则删除并抛错;
   * 扩展名与内容不符则改名对齐(防止 evil.html 伪装成 image/png 上传后被当 HTML 提供)。
   */
  finalizeUpload(file: Express.Multer.File): Express.Multer.File {
    const ext = this.detectExt(file.path);
    if (!ext) {
      try { fs.unlinkSync(file.path); } catch { /* ignore */ }
      throw new BadRequestException('文件内容不是受支持的类型(仅图片/PDF/Excel)');
    }
    const curExt = path.extname(file.path).toLowerCase();
    if (curExt !== ext) {
      const newPath = file.path.slice(0, file.path.length - curExt.length) + ext;
      fs.renameSync(file.path, newPath);
      file.path = newPath;
      file.filename = path.basename(newPath);
    }
    return file;
  }

  /** 按(已规范化的)扩展名返回安全响应 Content-Type;未知一律 octet-stream(附件下载) */
  contentTypeFor(relativePath: string): string {
    const ext = path.extname(relativePath).toLowerCase();
    return FileService.CONTENT_TYPES[ext] ?? 'application/octet-stream';
  }

  /**
   * 将已上传的 Express.Multer.File 转换为统一的 UploadedFileInfo
   */
  buildFileInfo(file: Express.Multer.File): UploadedFileInfo {
    const relativePath = path.relative(this.uploadRoot, file.path).replace(/\\/g, '/');
    return {
      originalName: file.originalname,
      storedName: file.filename,
      relativePath,
      size: file.size,
      mimeType: file.mimetype,
    };
  }

  /**
   * 判定本次上传是否按敏感附件处理（落 private/ 子目录）。
   * 客户端显式声明 sensitive=1 即敏感；此外供应商账号的上传入口只有发票/发货附件等
   * 敏感业务件，即使客户端漏传 sensitive 也强制私有兜底（L9：敏感标志不可纯客户端自声明）。
   */
  storeCheckDocument(file: Express.Multer.File) {
    if (!file || !currentCompanyId()) throw new BadRequestException('请选定公司及附件');
    this.finalizeUpload(file);
    return this.moveToPrivateFolder(file, 'check-documents', String(currentCompanyId()));
  }

  storeExportInvoice(file: Express.Multer.File) {
    if (!file) throw new BadRequestException('请选择发票附件');
    this.finalizeUpload(file);
    const company = currentCompanyId();
    if (!company) throw new BadRequestException('请先选择本司主体');
    return this.moveToPrivateFolder(file, 'export-invoices', String(company));
  }

  storeSupplierInvoice(file: Express.Multer.File, companyId: number, factoryId: number): string {
    if (!file) throw new BadRequestException('请选择发票照片或 PDF');
    this.finalizeUpload(file);
    if (!/\.(jpg|png|webp|pdf)$/i.test(file.path) || !(companyId > 0 && factoryId > 0)) {
      fs.unlinkSync(file.path);
      throw new BadRequestException('请核对公司，并选择发票照片或 PDF');
    }
    return this.moveToPrivateFolder(file, 'supplier-invoices', String(companyId), String(factoryId));
  }

  /** #236 供应商门户上传本厂电子章：仅限 magic-bytes 校验通过的图片，存 seals/<factoryId>/ 供两端合同 PDF 直接贴章 */
  storeSupplierSeal(file: Express.Multer.File, factoryId: number): string {
    if (!file) throw new BadRequestException('请选择电子章图片');
    this.finalizeUpload(file);
    if (!/\.(png|jpe?g|webp|gif)$/i.test(file.path) || !(Number(factoryId) > 0)) {
      fs.unlinkSync(file.path);
      throw new BadRequestException('电子章仅支持 PNG、JPG、WEBP 或 GIF 图片');
    }
    const dir = path.join(this.uploadRoot, 'seals', String(Number(factoryId)));
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, path.basename(file.path));
    fs.renameSync(file.path, dest);
    file.path = dest;
    return '/api/v1/uploads/file?p=' + encodeURIComponent(path.relative(this.uploadRoot, dest).split(path.sep).join('/'));
  }

  private moveToPrivateFolder(file: Express.Multer.File, ...folder: string[]): string {
    const dir = path.join(this.uploadRoot, 'private', ...folder);
    fs.mkdirSync(dir, {recursive:true});
    const dest = path.join(dir, path.basename(file.path));
    fs.renameSync(file.path, dest);
    file.path = dest;
    return '/api/v1/uploads/file?p=' + encodeURIComponent(path.relative(this.uploadRoot, dest).split(path.sep).join('/'));
  }

  async isExportInvoiceSource(url: string, manager: EntityManager): Promise<boolean> {
    const path = storedCompanyFile(url);
    return !!path && companyFile(path)?.type === 'export' && !!this.resolvePath(path)
      && (await fileGrant(manager, path, currentCompanyId(), true)) !== null;
  }

  async assertSupplierInvoiceSource(url: string, companyId: string | number, factoryId: number, manager = this.db?.manager) {
    const path = storedCompanyFile(url);
    const file = path && companyFile(path);
    if (!manager || !file || file.type !== 'supplier' || file.factory !== Number(factoryId) || !this.resolvePath(path)
      || (await fileGrant(manager, path, companyId, true)) === null) {
      throw new BadRequestException('发票原件无效，请重新选择文件并等待上传完成');
    }
  }

  isSensitiveUpload(req: any): boolean {
    if (req?.query?.sensitive === '1' || req?.body?.sensitive === '1') return true;
    if (req?.user?.type === 'supplier') return true;
    return false;
  }

  /**
   * 落盘后兜底（B001）：multer 的 destination 回调在解析到 file 字段那一刻触发，此时只有排在 file **之前**
   * 的普通字段进了 req.body——FormData 先 append('file') 再 append('sensitive','1') 的上传会落到公共目录，
   * 从此不需要令牌、还被打上一年期 immutable 缓存头。上传结束后 req.body 已完整，这里再判一次：
   * 声明了敏感却没落在 private/ 的，搬进 private/YYYY/MM/（文件名不变）。
   * 现有 web/portal 客户端都用 ?sensitive=1 走 query，destination 阶段就能判到；这里只兜 body 字段顺序这个坑。
   */
  relocateIfSensitive(req: any, file: Express.Multer.File): Express.Multer.File {
    if (!this.isSensitiveUpload(req)) return file;
    const rel = path.relative(this.uploadRoot, file.path).replace(/\\/g, '/');
    if (rel.startsWith('private/')) return file;
    const today = new Date();
    const dir = path.join(
      this.uploadRoot, 'private',
      String(today.getFullYear()), String(today.getMonth() + 1).padStart(2, '0'),
    );
    fs.mkdirSync(dir, { recursive: true });
    const newPath = path.join(dir, path.basename(file.path));
    fs.renameSync(file.path, newPath);
    file.path = newPath;
    file.destination = dir;
    return file;
  }

  /**
   * 把外部传入的相对路径归一成「正斜杠、无前导 /、无空段与 . 段」的形式；含 .. 段（路径穿越）或空路径返回 null。
   * B002：以前 isPrivate 只剥前导 /，而 resolvePath 走 path.join——`./private/x.pdf` 被 isPrivate 判成公开，
   * path.join 却把它还原成 private 目录下的同一文件，敏感附件签名校验就这样被绕过。
   * 现在 isPrivate / issueToken / resolvePath 三处都从这一份口径出发，判定与落盘指向的永远是同一个路径。
   * 允许 URL 解码一次：express 只解一层，`%2e%2fprivate` 这类双重编码变体解开后仍要按同一规则判。
   * （uuid 文件名 + 日期目录本身不含 %，合法路径不受影响；解码失败按原文处理。）
   */
  normalizeRelPath(relativePath: string): string | null {
    let p = String(relativePath ?? '');
    if (/%[0-9a-fA-F]{2}/.test(p)) {
      try { p = decodeURIComponent(p); } catch { /* 非法 % 序列：保持原样 */ }
    }
    const segs: string[] = [];
    for (const seg of p.replace(/\\/g, '/').split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') return null; // 路径穿越一律拒绝（不做消解，避免与判定口径再分叉）
      segs.push(seg);
    }
    return segs.length ? segs.join('/') : null;
  }

  /** 敏感附件判定：private/ 子目录下的文件读取须签名令牌（先归一化再判，`./private/`、`/./private/`、`.\private\` 等变体一律算敏感） */
  isPrivate(relativePath: string): boolean {
    const p = this.normalizeRelPath(relativePath);
    return p !== null && /^private\//i.test(p);
  }

  /** 归属验证与签名版本在同一次查询中取得。无权和文件不存在都返回 null。 */
  private async signingRevision(relativePath: string): Promise<string | null> {
    const path = this.normalizeRelPath(relativePath);
    if (!path?.startsWith('private/') || !this.resolvePath(path)) return null;
    if (!this.isCompanyFilePath(path)) return '0';
    return this.db ? fileGrant(this.db.manager, path, currentCompanyId()) : null;
  }

  isCompanyFilePath(relativePath: string): boolean {
    const path = this.normalizeRelPath(relativePath) || '';
    return /^private\/(?:export-invoices|supplier-invoices|check-documents)\//i.test(path);
  }

  async issueToken(relativePath: string): Promise<string | null> {
    const revision = await this.signingRevision(relativePath);
    if (revision === null) return null;
    const exp = Math.floor(Date.now() / 1000) + 300;
    return exp + '.' + this.tokenSignature(relativePath, exp, revision);
  }

  private tokenSignature(relativePath: string, exp: number, revision: string) {
    const value = relativePath + ':' + exp + (revision === '0' ? '' : ':v' + revision);
    return crypto.createHmac('sha256', this.signSecret()).update(value).digest('hex').slice(0, 32);
  }

  async verifyToken(relativePath: string, token?: string): Promise<boolean> {
    const match = /^(\d+)\.([a-f0-9]{32})$/.exec(token || '');
    if (!match || Number(match[1]) < Date.now() / 1000) return false;
    let revision = '0';
    if (this.isCompanyFilePath(relativePath)) {
      const path = this.normalizeRelPath(relativePath);
      if (!this.db || !companyFile(path)) return false;
      if (companyFile(path)?.type === 'check') {
        const company = await checkDocumentCompany(this.db,'/api/v1/uploads/file?p='+encodeURIComponent(path));
        if (company === null) return false;
        revision = 'doc' + company;
      } else {
        const [row] = await this.db.query('SELECT revision FROM company_file_transfer WHERE relative_path=?', [path.toLowerCase()]);
        revision = String(row?.revision ?? 0);
      }
    }
    const expected = this.tokenSignature(relativePath, Number(match[1]), revision);
    return crypto.timingSafeEqual(Buffer.from(match[2]), Buffer.from(expected));
  }

  private signSecret(): string {
    return this.config.get('JWT_SECRET', 'i9-file-sign-fallback');
  }

  /**
   * 将相对路径转换为 X-Accel-Redirect 内部路径（给 Nginx 用）
   */
  toAccelPath(relativePath: string): string {
    return `/internal/files/${relativePath}`;
  }

  /**
   * 将相对路径解析为磁盘绝对路径（防目录穿越）；归一化失败（含 ..）/ 越出根目录 / 不存在均返回 null。
   * 与 isPrivate 用同一份 normalizeRelPath（B002）。
   */
  resolvePath(relativePath: string): string | null {
    const clean = this.normalizeRelPath(relativePath);
    if (!clean) return null;
    const root = path.resolve(this.uploadRoot);
    const full = path.resolve(root, clean);
    if (!full.startsWith(root + path.sep)) return null;
    return fs.existsSync(full) ? full : null;
  }

  /**
   * 删除文件（逻辑删除时也删物理文件）
   */
  deleteFile(relativePath: string): void {
    const fullPath = path.join(this.uploadRoot, relativePath);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  }
}
