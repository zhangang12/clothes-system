"""Read the original tax workbook (declaration / invoice / bank), auto-detect when asked.

CLI: python3 tax-declaration.py <file_path> [mode]
  mode = declaration (default, 100% backward compatible) | invoice | bank | auto

Output:
  {"kind": "...", "sheet": "...", "rows": [[...]]}   on success
  {"error": "..."}                                   on failure

Keep text identifiers (21-digit declaration no / 20-digit e-invoice no) exact:
cells that are unsafe floats are kept as numbers so the caller can reject them,
never silently rounded into a different identifier.
"""
import datetime
import json
import re
import sys
import zipfile
from pathlib import Path

MAX_ROWS = 5012          # declaration: unchanged legacy limit
MAX_ROWS_WIDE = 10020    # invoice / bank: full-quarter exports can exceed 5k rows
MAX_COLS = 100
HEADER_SCAN = 30
ZIP_MEMBER_LIMIT = 3000
ZIP_BYTES_LIMIT = 60 * 1024 * 1024
DECLARATION_SHEET = "报关单数据管理"
MODES = ("declaration", "invoice", "bank", "refund_purchase", "refund_export", "auto")

DECLARATION_HEADER = "出口货物报关单号"
INVOICE_HEADER = "数电发票号码"
INVOICE_MIN_HEADERS = ("发票号码", "销方名称", "税额")
BANK_TIME_HEADERS = ("交易时间", "交易日期", "记账日期", "入账日期")
BANK_CREDIT_HEADERS = ("贷方发生额", "收入金额", "转入金额", "贷方金额", "收入")
REFUND_PURCHASE_HEADERS = ("关联号", "进货凭证号", "可退税额")
REFUND_EXPORT_HEADERS = ("关联号", "出口发票号", "出口货物报关单号")

_WS_RE = re.compile(r"[\s\u3000\xa0\ufeff]+")
_UNIT_SUFFIX_RE = re.compile(r"[\(（][^\)）]*[\)）]$")


def text(raw):
    return "" if raw is None else str(raw).strip()


def norm_header(raw):
    cleaned = _WS_RE.sub("", text(raw))
    return _UNIT_SUFFIX_RE.sub("", cleaned)


def kind_of(cells):
    texts = set()
    for c in cells:
        t = text(c)
        if t:
            texts.add(t)
        n = norm_header(c)
        if n:
            texts.add(n)
    # 出口退税申报表须在普通报关单之前判定：出口明细申报表也含「出口货物报关单号」列
    if all(h in texts for h in REFUND_PURCHASE_HEADERS):
        return "refund_purchase"
    if all(h in texts for h in REFUND_EXPORT_HEADERS):
        return "refund_export"
    if DECLARATION_HEADER in texts:
        return "declaration"
    if INVOICE_HEADER in texts:
        return "invoice"
    if all(h in texts for h in INVOICE_MIN_HEADERS):
        return "invoice"
    if texts.intersection(BANK_TIME_HEADERS) and texts.intersection(BANK_CREDIT_HEADERS):
        return "bank"
    return None


def value(raw):
    if isinstance(raw, datetime.datetime):
        # date-only cells: the business compares/aggregates by day, keep YYYY-MM-DD
        if raw.hour == raw.minute == raw.second == raw.microsecond == 0:
            return raw.date().isoformat()
        return raw.isoformat(sep=" ", timespec="seconds")
    if isinstance(raw, datetime.date):
        return raw.isoformat()
    if isinstance(raw, float):
        # abs >= 1e15 means a 16+ digit identifier: keep the float so the caller sees
        # the precision loss instead of receiving a silently "rounded" id string.
        if abs(raw) >= 1e15:
            return raw
        if raw.is_integer():
            return int(raw)
    return raw


def row_limit(kind):
    return MAX_ROWS if kind == "declaration" else MAX_ROWS_WIDE


def check_size(rows, cols, kind=None):
    if cols > MAX_COLS:
        raise ValueError("单个文件最多支持 100 列，请分段下载。")
    if rows > row_limit(kind or "invoice"):
        if (kind or "invoice") == "declaration":
            raise ValueError("单个文件最多支持 5,000 条明细、100 列，请在税务系统分段下载。")
        raise ValueError("单个文件最多支持 10,020 行明细、100 列，请分段下载。")


class XlsxBook:
    def __init__(self, path):
        from openpyxl import load_workbook
        with zipfile.ZipFile(path) as archive:
            members = archive.infolist()
            if len(members) > ZIP_MEMBER_LIMIT or sum(e.file_size for e in members) > ZIP_BYTES_LIMIT:
                raise ValueError("工作簿过大，请分段下载。")
        self.book = load_workbook(path, read_only=True, data_only=True)

    def close(self):
        self.book.close()

    def locate(self, wanted):
        for name in self.book.sheetnames:
            sheet = self.book[name]
            # 南京银行等网银直接导出的 .xlsx 常把 <dimension ref="A1"/> 写死为单格或未更新范围，
            # openpyxl 在 read_only=True 模式下若不 reset_dimensions() 会只读 A1 导致无法识别表头。
            sheet.reset_dimensions()
            rows = []
            kind = None
            for index, row in enumerate(sheet.iter_rows(values_only=True)):
                check_size(len(rows) + 1, len(row), kind)
                rows.append([value(c) for c in row])
                if kind is not None:
                    continue
                if index >= HEADER_SCAN:
                    break  # header not in the first HEADER_SCAN rows: stop reading this sheet
                hit = kind_of(row)
                if hit and (wanted == "auto" or hit == wanted):
                    kind = hit
            if kind:
                check_size(len(rows), max([len(r) for r in rows] or [0]), kind)
                return kind, name, rows
        return None


class XlsBook:
    def __init__(self, path):
        import xlrd
        self.xlrd = xlrd
        self.book = xlrd.open_workbook(str(path), on_demand=True)

    def close(self):
        self.book.release_resources()

    def _row(self, sheet, index):
        try:
            cells = sheet.row(index)
        except Exception:
            return []
        out = []
        for cell in cells:
            raw = (self.xlrd.xldate_as_datetime(cell.value, self.book.datemode)
                   if cell.ctype == self.xlrd.XL_CELL_DATE else cell.value)
            out.append(value(raw))
        return out

    def locate(self, wanted):
        for name in self.book.sheet_names():
            sheet = self.book.sheet_by_name(name)
            head = [self._row(sheet, i) for i in range(min(HEADER_SCAN, sheet.nrows))]
            kind = None
            for row in head:
                hit = kind_of(row)
                if hit and (wanted == "auto" or hit == wanted):
                    kind = hit
                    break
            if not kind:
                continue
            check_size(sheet.nrows, sheet.ncols, kind)
            return kind, name, [self._row(sheet, i) for i in range(sheet.nrows)]
        return None


MESSAGES = {
    "declaration": "未找到“报关单数据管理”工作表，请选择税务系统下载的出口报关单文件。",
    "invoice": "未找到全量发票导出表的表头（需包含“数电发票号码”或“发票号码/销方名称/税额”），请选择电子税务局下载的全量发票查询导出结果。",
    "bank": "未找到银行对账单表头（需包含交易时间与贷方发生额），请选择银行导出的对账流水原文件。",
    "refund_purchase": "未找到《外贸企业出口退税进货明细申报表》表头（需包含关联号、进货凭证号、可退税额）。",
    "refund_export": "未找到《外贸企业出口退税出口明细申报表》表头（需包含关联号、出口发票号、出口货物报关单号）。",
    "auto": "无法识别文件类型，请上传电子税务局报关单、全量发票导出表、退税明细申报表或银行对账单原文件。",
}


def read(path, mode):
    book = None
    try:
        book = XlsBook(path) if path.suffix.lower() == ".xls" else XlsxBook(path)
        found = book.locate(mode)
        if not found:
            raise ValueError(MESSAGES.get(mode, MESSAGES["declaration"]))
        kind, sheet, rows = found
        return {"kind": kind, "sheet": sheet, "rows": rows}
    finally:
        if book is not None:
            try:
                book.close()
            except Exception:
                pass


if __name__ == "__main__":
    mode = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] in MODES else "declaration"
    try:
        result = read(Path(sys.argv[1]), mode)
    except ImportError:
        raise
    except ValueError as exc:
        message = str(exc)
        result = {"error": message if message.startswith(("未找到", "单个文件", "工作簿过大", "无法识别")) else
                  "无法读取工作簿，请重新选择税务系统下载的原文件。"}
    except Exception:
        result = {"error": "无法读取工作簿，请重新选择税务系统下载的原文件。"}
    print(json.dumps(result, ensure_ascii=False))
