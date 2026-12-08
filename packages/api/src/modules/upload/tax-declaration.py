"""Read the original tax workbook. Keep text identifiers and flag imprecise numeric cells."""
import datetime
import json
import sys
import zipfile
from pathlib import Path

MAX_ROWS = 5012
MAX_COLS = 100
SHEET = "报关单数据管理"


def sheet_name(names):
    if SHEET in names:
        return SHEET
    if len(names) == 1:
        return names[0]
    raise ValueError("未找到“报关单数据管理”工作表，请选择税务系统下载的出口报关单文件。")


def check_size(rows, cols):
    if rows > MAX_ROWS or cols > MAX_COLS:
        raise ValueError("单个文件最多支持 5,000 条明细、100 列，请在税务系统分段下载。")


def value(raw):
    if isinstance(raw, datetime.datetime):
        if not raw.time():
            return raw.date().isoformat()
        return raw.isoformat(sep=" ", timespec="seconds")
    if isinstance(raw, datetime.date):
        return raw.isoformat()
    if isinstance(raw, float) and raw.is_integer():
        return int(raw)
    return raw


def read(path):
    if path.suffix.lower() == ".xls":
        import xlrd
        book = xlrd.open_workbook(str(path), on_demand=True)
        try:
            sheet = book.sheet_by_name(sheet_name(book.sheet_names()))
            check_size(sheet.nrows, sheet.ncols)
            return [[value(xlrd.xldate_as_datetime(c.value, book.datemode)
                           if c.ctype == xlrd.XL_CELL_DATE else c.value)
                     for c in sheet.row(i)] for i in range(sheet.nrows)]
        finally:
            book.release_resources()
    from openpyxl import load_workbook
    with zipfile.ZipFile(path) as archive:
        if len(archive.infolist()) > 3000 or sum(e.file_size for e in archive.infolist()) > 40 * 1024 * 1024:
            raise ValueError("工作簿过大，请在税务系统分段下载。")
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        sheet = book[sheet_name(book.sheetnames)]
        check_size(sheet.max_row or 0, sheet.max_column or 0)
        rows = []
        for row in sheet.iter_rows(values_only=True):
            check_size(len(rows) + 1, len(row))
            rows.append([value(c) for c in row])
        return rows
    finally:
        book.close()


if __name__ == "__main__":
    try:
        result = {"rows": read(Path(sys.argv[1]))}
    except ImportError:
        raise
    except ValueError as exc:
        result = {"error": str(exc) if str(exc).startswith(("未找到", "单个文件", "工作簿过大")) else "无法读取工作簿，请重新选择税务系统下载的原文件。"}
    except Exception:
        result = {"error": "无法读取工作簿，请重新选择税务系统下载的原文件。"}
    print(json.dumps(result, ensure_ascii=False))
