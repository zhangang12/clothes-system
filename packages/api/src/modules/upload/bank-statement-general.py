"""Read multi-bank statement files (.xlsx / .xls / .csv) into normalized JSON rows.

CLI: python3 bank-statement-general.py <file_path> [format_hint]
  format_hint = AUTO (default) | NJCB | CMBC | NBCB | GENERIC

Output JSON:
  {"detectedFormat": "...", "detectedAccountNo": "...|null", "rows": [...]}
  {"error": "..."}
"""
import csv
import datetime
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

MAX_ROWS = 10050
MAX_COLS = 80
HEADER_SCAN = 35
ZIP_MEMBER_LIMIT = 3000
ZIP_BYTES_LIMIT = 60 * 1024 * 1024

_WS_RE = re.compile(r"[\s\u3000\xa0\ufeff]+")
_NUM_RE = re.compile(r"[^0-9.\-]")
_ACCT_HINT_RE = re.compile(r"(?:本方账号|我方账号|查询账号|交易账号|账号|卡号)[：:\s]*([0-9A-Za-z\-]{8,32})")
_FX_PAIR_RE = re.compile(r"([A-Za-z0-9]{8,28})")

DATE_HEADERS = (
    "交易日期", "交易时间", "记账日期", "入账日期", "发生日期", "日期", "时间",
)
TIME_HEADERS = ("交易时间", "发生时间", "记账时间")
DEBIT_HEADERS = (
    "支出金额", "支出", "借方发生额", "借方金额", "付款金额", "付方金额", "借方", "转出金额",
)
CREDIT_HEADERS = (
    "收入金额", "收入", "贷方发生额", "贷方金额", "收款金额", "收方金额", "贷方", "转入金额",
)
AMOUNT_HEADERS = ("交易金额", "发生额", "金额")
DC_FLAG_HEADERS = ("借贷标志", "借贷方向", "收支标志", "收支方向", "借/贷", "方向")
BALANCE_HEADERS = ("账户余额", "当前余额", "本次余额", "余额", "交易后余额")
CP_NAME_HEADERS = (
    "对方户名", "对方账户名称", "对方名称", "对手户名", "交易对手", "收(付)方名称", "收/付方名称", "收付款人名称", "户名",
)
CP_ACCT_HEADERS = ("对方账号", "对方账户", "对手账号", "收(付)方账号", "收/付方账号")
SUMMARY_HEADERS = ("摘要", "用途", "附言", "备注", "业务摘要", "交易备注", "摘要信息", "交易说明")
SERIAL_HEADERS = ("交易流水号", "银行流水号", "流水号", "核心流水号", "传票号", "交易编号", "凭证号", "交易序号")


def clean(raw):
    if raw is None:
        return ""
    return str(raw).strip()


def norm_head(raw):
    s = _WS_RE.sub("", clean(raw))
    return re.sub(r"[\(（][^\)）]*[\)）]$", "", s)


def parse_amount(raw):
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return round(float(raw), 2)
    s = clean(raw).replace(",", "").replace("￥", "").replace("¥", "").replace("$", "")
    if not s or s in ("-", "--"):
        return None
    s = _NUM_RE.sub("", s)
    if not s or s in ("-", "."):
        return None
    try:
        return round(float(s), 2)
    except ValueError:
        return None


def parse_date_and_time(raw):
    if isinstance(raw, datetime.datetime):
        d = raw.date().isoformat()
        t = None if (raw.hour == raw.minute == raw.second == 0) else raw.isoformat(sep=" ", timespec="seconds")
        return d, t
    if isinstance(raw, datetime.date):
        return raw.isoformat(), None
    s = clean(raw)
    if not s:
        return None, None
    # Excel numeric serial? leave handled by reader
    # Match YYYY-MM-DD / YYYY/MM/DD / YYYYMMDD optionally followed by HH:MM:SS
    m = re.match(r"^(\d{4})[-/\.](\d{1,2})[-/\.](\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?", s)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1990 <= y <= 2100 and 1 <= mo <= 12 and 1 <= d <= 31:
            iso = f"{y:04d}-{mo:02d}-{d:02d}"
            if m.group(4) is not None:
                hh, mm, ss = int(m.group(4)), int(m.group(5)), int(m.group(6) or 0)
                return iso, f"{iso} {hh:02d}:{mm:02d}:{ss:02d}"
            return iso, None
    m2 = re.match(r"^(\d{4})(\d{2})(\d{2})(?:\s*(\d{2})(\d{2})(\d{2})?)?$", s)
    if m2:
        y, mo, d = int(m2.group(1)), int(m2.group(2)), int(m2.group(3))
        if 1990 <= y <= 2100 and 1 <= mo <= 12 and 1 <= d <= 31:
            iso = f"{y:04d}-{mo:02d}-{d:02d}"
            if m2.group(4) is not None:
                return iso, f"{iso} {int(m2.group(4)):02d}:{int(m2.group(5)):02d}:{int(m2.group(6) or 0):02d}"
            return iso, None
    return None, None


def find_col(normed_headers, candidates, exclude=None):
    exclude = exclude or set()
    for cand in candidates:
        for idx, h in enumerate(normed_headers):
            if idx in exclude:
                continue
            if h == cand:
                return idx
    for cand in candidates:
        for idx, h in enumerate(normed_headers):
            if idx in exclude:
                continue
            if cand and cand in h:
                return idx
    return -1


def detect_bank_format(meta_text, normed_headers, header_idx, hint):
    if hint and hint != "AUTO":
        return hint
    joined = meta_text + " " + " ".join(normed_headers)
    if "南京银行" in joined or "NJCB" in joined.upper():
        return "NJCB"
    if "民生银行" in joined or "CMBC" in joined.upper() or header_idx >= 10:
        if "收入" in normed_headers or "支出" in normed_headers or "民生" in joined or "CMBC" in joined.upper():
            return "CMBC"
    if "宁波银行" in joined or "NBCB" in joined.upper():
        return "NBCB"
    if "借方发生额" in normed_headers and "贷方发生额" in normed_headers and header_idx <= 5:
        return "NBCB"
    if "支出" in normed_headers and "收入" in normed_headers:
        return "NJCB"
    return "GENERIC"


def classify_biz_kind(direction, cp_name, summary):
    text = f"{cp_name} {summary}"
    if any(k in text for k in ("电子退库", "国库", "出口退税", "退税款")):
        return "TAX_REFUND"
    if any(k in text for k in ("结汇", "售汇", "即期外汇", "外汇交易")):
        return "FX_SETTLE"
    if any(k in text for k in ("内部划转", "资金归集", "同名划转")):
        return "INTERNAL_TRANSFER"
    if any(k in text for k in ("代发工资", "批量代发", "工资", "薪资")):
        return "PAYROLL"
    if any(k in text for k in ("还贷", "归还贷款", "贷款本金", "借款归还")):
        return "LOAN_REPAY"
    if any(k in text for k in ("结息", "利息")):
        return "INTEREST"
    if any(k in text for k in ("手续费", "汇款费", "电汇费", "工本费", "年费", "账户管理费")):
        return "FEE"
    return "RECEIPT" if direction == "IN" else "PAYMENT"


def extract_account_no(meta_rows):
    for row in meta_rows:
        line = " ".join(clean(c) for c in row if clean(c))
        if not line:
            continue
        m = _ACCT_HINT_RE.search(line)
        if m:
            val = m.group(1).strip("- ")
            if len(re.sub(r"\D", "", val)) >= 8:
                return val
    return None


def read_xlsx(path):
    from openpyxl import load_workbook
    with zipfile.ZipFile(path) as archive:
        members = archive.infolist()
        if len(members) > ZIP_MEMBER_LIMIT or sum(e.file_size for e in members) > ZIP_BYTES_LIMIT:
            raise ValueError("工作簿体积过大，请按月份分段导出后再导入。")
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        best_rows = []
        for name in wb.sheetnames:
            ws = wb[name]
            ws.reset_dimensions()
            rows = []
            for r in ws.iter_rows(values_only=True):
                if len(r) > MAX_COLS:
                    raise ValueError("单个文件最多支持 80 列，请核对银行导出模板。")
                rows.append(list(r))
                if len(rows) > MAX_ROWS:
                    raise ValueError("单个文件最多支持 10,000 行流水，请分段导出。")
            if any(any(clean(c) for c in row) for row in rows):
                best_rows = rows
                break
        return best_rows
    finally:
        wb.close()


def read_xls(path):
    import xlrd
    wb = xlrd.open_workbook(str(path), on_demand=True)
    try:
        sheet = wb.sheet_by_index(0)
        if sheet.ncols > MAX_COLS:
            raise ValueError("单个文件最多支持 80 列，请核对银行导出模板。")
        if sheet.nrows > MAX_ROWS:
            raise ValueError("单个文件最多支持 10,000 行流水，请分段导出。")
        out = []
        for i in range(sheet.nrows):
            cells = sheet.row(i)
            row = []
            for cell in cells:
                if cell.ctype == xlrd.XL_CELL_DATE:
                    row.append(xlrd.xldate_as_datetime(cell.value, wb.datemode))
                else:
                    row.append(cell.value)
            out.append(row)
        return out
    finally:
        wb.release_resources()


def read_csv(path):
    last_err = None
    for enc in ("utf-8-sig", "gb18030", "gbk"):
        try:
            with open(path, "r", encoding=enc, newline="") as f:
                reader = csv.reader(f)
                rows = []
                for r in reader:
                    if len(r) > MAX_COLS:
                        raise ValueError("单个文件最多支持 80 列，请核对银行导出模板。")
                    rows.append(r)
                    if len(rows) > MAX_ROWS:
                        raise ValueError("单个文件最多支持 10,000 行流水，请分段导出。")
                return rows
        except UnicodeDecodeError as exc:
            last_err = exc
    raise ValueError(f"无法读取 CSV 文件编码：{last_err}")


def locate_header(rows):
    limit = min(HEADER_SCAN, len(rows))
    for i in range(limit):
        nh = [norm_head(c) for c in rows[i]]
        if not any(nh):
            continue
        has_date = find_col(nh, DATE_HEADERS) >= 0
        has_dc = (find_col(nh, CREDIT_HEADERS) >= 0) or (find_col(nh, DEBIT_HEADERS) >= 0)
        has_amt = find_col(nh, AMOUNT_HEADERS) >= 0
        if has_date and (has_dc or has_amt):
            return i, nh
    return -1, []


def parse_file(path_str, hint="AUTO"):
    path = Path(path_str)
    ext = path.suffix.lower()
    if ext == ".xlsx":
        rows = read_xlsx(path)
    elif ext == ".xls":
        rows = read_xls(path)
    elif ext == ".csv":
        rows = read_csv(path)
    else:
        raise ValueError("仅支持 .xlsx、.xls 或 .csv 格式的银行流水文件。")

    if not rows:
        raise ValueError("文件内容为空，请重新选择银行对账单。")

    header_idx, nh = locate_header(rows)
    if header_idx < 0:
        raise ValueError("未找到银行流水表头（需包含交易日期及借贷方发生额或交易金额）。")

    meta_rows = rows[:header_idx]
    meta_text = " ".join(clean(c) for r in meta_rows for c in r if clean(c))
    detected_format = detect_bank_format(meta_text, nh, header_idx, hint.upper())
    detected_account = extract_account_no(meta_rows)

    date_col = find_col(nh, DATE_HEADERS)
    time_col = find_col(nh, TIME_HEADERS)
    debit_col = find_col(nh, DEBIT_HEADERS)
    credit_col = find_col(nh, CREDIT_HEADERS, exclude={debit_col} if debit_col >= 0 else set())
    amt_col = find_col(nh, AMOUNT_HEADERS, exclude={debit_col, credit_col})
    dc_col = find_col(nh, DC_FLAG_HEADERS)
    bal_col = find_col(nh, BALANCE_HEADERS)
    cp_name_col = find_col(nh, CP_NAME_HEADERS)
    cp_acct_col = find_col(nh, CP_ACCT_HEADERS)
    serial_col = find_col(nh, SERIAL_HEADERS)
    summary_cols = [idx for idx, h in enumerate(nh) if any(k == h or k in h for k in SUMMARY_HEADERS)]

    parsed = []
    for offset, raw_row in enumerate(rows[header_idx + 1:]):
        excel_row = header_idx + offset + 2
        if not raw_row or not any(clean(c) for c in raw_row):
            continue

        def cell(idx):
            return raw_row[idx] if 0 <= idx < len(raw_row) else None

        tx_date, tx_time = parse_date_and_time(cell(date_col))
        if not tx_date:
            continue
        if time_col >= 0 and time_col != date_col and not tx_time:
            t_raw = clean(cell(time_col))
            if re.match(r"^\d{1,2}:\d{2}", t_raw):
                tx_time = f"{tx_date} {t_raw[:8].ljust(8, ':00')[:8]}"

        debit_val = parse_amount(cell(debit_col)) if debit_col >= 0 else None
        credit_val = parse_amount(cell(credit_col)) if credit_col >= 0 else None

        direction = None
        amount = None
        if (credit_val is not None and credit_val != 0) and (debit_val is None or debit_val == 0):
            direction = "IN"
            amount = abs(credit_val)
        elif (debit_val is not None and debit_val != 0) and (credit_val is None or credit_val == 0):
            direction = "OUT"
            amount = abs(debit_val)
        elif amt_col >= 0:
            raw_amt = parse_amount(cell(amt_col))
            if raw_amt is not None and raw_amt != 0:
                flag = clean(cell(dc_col)).upper() if dc_col >= 0 else ""
                if any(k in flag for k in ("贷", "收", "CR", "IN", "转入", "收入")):
                    direction = "IN"
                elif any(k in flag for k in ("借", "付", "支", "DR", "OUT", "转出", "支出")):
                    direction = "OUT"
                else:
                    direction = "IN" if raw_amt > 0 else "OUT"
                amount = abs(raw_amt)

        if not direction or not amount or amount <= 0:
            continue

        bal = parse_amount(cell(bal_col)) if bal_col >= 0 else None
        cp_name = clean(cell(cp_name_col))[:160] or None
        cp_acct = clean(cell(cp_acct_col))[:80] or None
        sum_parts = []
        for si in summary_cols:
            val = clean(cell(si))
            if val and val not in sum_parts:
                sum_parts.append(val)
        summary = " / ".join(sum_parts)[:255] or None

        serial = clean(cell(serial_col))[:100]
        if serial.endswith(".0") and serial[:-2].isdigit():
            serial = serial[:-2]
        if not serial:
            raw_key = f"{tx_date}|{direction}|{amount:.2f}|{cp_name or ''}|{summary or ''}|{excel_row}"
            serial = "AUTO-" + hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:20].upper()

        biz_kind = classify_biz_kind(direction, cp_name or "", summary or "")
        fx_pair_key = None
        if biz_kind == "FX_SETTLE" and not serial.startswith("AUTO-"):
            m_pair = _FX_PAIR_RE.search(serial)
            if m_pair:
                fx_pair_key = f"FX-{tx_date}-{m_pair.group(1)}"

        parsed.append({
            "rowNo": excel_row,
            "txDate": tx_date,
            "txTime": tx_time,
            "serialNo": serial,
            "direction": direction,
            "amount": round(amount, 2),
            "balanceAfter": bal,
            "counterpartyName": cp_name,
            "counterpartyAccount": cp_acct,
            "summary": summary,
            "bizKind": biz_kind,
            "fxPairKey": fx_pair_key,
        })

    if not parsed:
        raise ValueError("未读取到有效银行收支明细行，请核对文件日期列与金额列。")

    return {
        "detectedFormat": detected_format,
        "detectedAccountNo": detected_account,
        "rows": parsed,
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "缺少待读取的银行流水文件路径。"}, ensure_ascii=False))
        sys.exit(0)
    hint = sys.argv[2] if len(sys.argv) >= 3 else "AUTO"
    try:
        out = parse_file(sys.argv[1], hint)
    except ValueError as exc:
        out = {"error": str(exc)}
    except Exception:
        out = {"error": "无法读取银行对账单文件，请核对是否为网银导出的原始文件。"}
    print(json.dumps(out, ensure_ascii=False))
