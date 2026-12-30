"""Read tax invoice workbooks (.xlsx / .xls) in three modes:
  acquired       - 全量发票查询导出结果（按 20 位数电号或代码+号码整票汇总去重）
  usage_confirm  - 用途确认信息（主读「发票」页，显式跳过「发票 (2)」，另读「异常发票」）
  refund_confirm - 出口退税用途确认发票明细（读取「专票类」与「缴款书类」）

CLI: python3 tax-invoice-general.py <file_path> <mode>
"""
import datetime
import json
import re
import sys
import zipfile
from collections import OrderedDict
from pathlib import Path

MAX_ROWS = 20000
MAX_COLS = 100
HEADER_SCAN = 20
ZIP_MEMBER_LIMIT = 3000
ZIP_BYTES_LIMIT = 60 * 1024 * 1024

_WS_RE = re.compile(r"[\s\u3000\xa0\ufeff]+")
_UNIT_RE = re.compile(r"[\(（][^\)）]*[\)）]$")


def clean(raw):
    if raw is None:
        return ""
    if isinstance(raw, float):
        if abs(raw) >= 1e15:
            return f"{raw:.0f}"
        if raw.is_integer():
            return str(int(raw))
    return str(raw).strip()


def norm_head(raw):
    s = _WS_RE.sub("", clean(raw))
    return _UNIT_RE.sub("", s)


def parse_money(raw):
    if raw is None:
        return 0.0
    if isinstance(raw, (int, float)):
        return round(float(raw), 2)
    s = clean(raw).replace(",", "").replace("，", "").replace("￥", "").replace("¥", "")
    if not s or s in ("-", "--"):
        return 0.0
    s = re.sub(r"[^0-9.\-]", "", s)
    if not s or s in ("-", "."):
        return 0.0
    try:
        return round(float(s), 2)
    except ValueError:
        return 0.0


def parse_date(raw):
    if isinstance(raw, datetime.datetime):
        return raw.date().isoformat()
    if isinstance(raw, datetime.date):
        return raw.isoformat()
    s = clean(raw)
    if not s:
        return None
    m = re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", s)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m2 = re.match(r"^(\d{4})(\d{2})(\d{2})", s)
    if m2:
        return f"{m2.group(1)}-{m2.group(2)}-{m2.group(3)}"
    return None


def parse_datetime(raw):
    if isinstance(raw, datetime.datetime):
        return raw.isoformat(sep=" ", timespec="seconds")
    if isinstance(raw, datetime.date):
        return raw.isoformat()
    s = clean(raw)
    return s[:19] if s else None


def find_col(headers, aliases):
    for a in aliases:
        na = norm_head(a)
        for i, h in enumerate(headers):
            if h == na:
                return i
    for a in aliases:
        na = norm_head(a)
        for i, h in enumerate(headers):
            if na and na in h:
                return i
    return -1


def load_sheets(path_str):
    path = Path(path_str)
    ext = path.suffix.lower()
    sheets = OrderedDict()
    if ext == ".xlsx":
        from openpyxl import load_workbook
        with zipfile.ZipFile(path) as zf:
            members = zf.infolist()
            if len(members) > ZIP_MEMBER_LIMIT or sum(m.file_size for m in members) > ZIP_BYTES_LIMIT:
                raise ValueError("工作簿体积过大，请分段导出后再上传。")
        wb = load_workbook(path, read_only=True, data_only=True)
        try:
            for name in wb.sheetnames:
                ws = wb[name]
                ws.reset_dimensions()
                rows = []
                for r in ws.iter_rows(values_only=True):
                    if len(r) > MAX_COLS:
                        continue
                    rows.append(list(r))
                    if len(rows) > MAX_ROWS:
                        raise ValueError("单个工作表行数超出 20,000 行上限，请按期间分段导出。")
                sheets[name] = rows
        finally:
            wb.close()
    elif ext == ".xls":
        import xlrd
        wb = xlrd.open_workbook(str(path), on_demand=True)
        try:
            for name in wb.sheet_names():
                sh = wb.sheet_by_name(name)
                if sh.nrows > MAX_ROWS:
                    raise ValueError("单个工作表行数超出 20,000 行上限，请按期间分段导出。")
                rows = []
                for i in range(sh.nrows):
                    row = []
                    for cell in sh.row(i):
                        if cell.ctype == xlrd.XL_CELL_DATE:
                            row.append(xlrd.xldate_as_datetime(cell.value, wb.datemode))
                        else:
                            row.append(cell.value)
                    rows.append(row)
                sheets[name] = rows
        finally:
            wb.release_resources()
    else:
        raise ValueError("仅支持 .xlsx 或 .xls 格式的税务导出文件。")
    return sheets


def locate_header(rows, required_sets):
    limit = min(HEADER_SCAN, len(rows))
    for i in range(limit):
        nh = [norm_head(c) for c in rows[i]]
        if not any(nh):
            continue
        for req in required_sets:
            if all(find_col(nh, [k]) >= 0 for k in req):
                return i, nh
    return -1, []


def is_digital_no(val):
    return bool(re.fullmatch(r"\d{20}", val))


def is_summary_or_noise(seq_val, inv_no, seller_val):
    joined = f"{seq_val} {inv_no} {seller_val}"
    if any(k in joined for k in ("合计", "小计", "总计", "汇总", "注：")):
        return True
    if not inv_no:
        return True
    return False


def parse_acquired(sheets):
    header_idx = -1
    nh = []
    target_rows = None
    for _, rows in sheets.items():
        idx, h = locate_header(rows, [("数电发票号码",), ("发票号码", "销方名称", "税额"), ("发票号码", "销售方纳税人名称", "税额")])
        if idx >= 0:
            header_idx, nh, target_rows = idx, h, rows
            break
    if target_rows is None:
        raise ValueError("未找到取得发票表表头（需包含数电发票号码或发票号码、销方名称、税额）。")

    c_dig = find_col(nh, ["数电发票号码"])
    c_code = find_col(nh, ["发票代码"])
    c_no = find_col(nh, ["发票号码"])
    c_date = find_col(nh, ["开票日期"])
    c_sname = find_col(nh, ["销方名称", "销售方纳税人名称", "销售方名称"])
    c_stax = find_col(nh, ["销方识别号", "销售方纳税人识别号", "销方税号"])
    c_bname = find_col(nh, ["购买方名称", "购方名称", "购买方纳税人名称"])
    c_btax = find_col(nh, ["购方识别号", "购买方识别号", "购买方纳税人识别号"])
    c_amt = find_col(nh, ["金额", "不含税金额"])
    c_tax = find_col(nh, ["税额", "票面税额"])
    c_tot = find_col(nh, ["价税合计", "合计"])
    c_type = find_col(nh, ["票种", "发票票种"])
    c_biz = find_col(nh, ["业务类型", "发票来源"])
    c_status = find_col(nh, ["发票状态"])
    c_rlvl = find_col(nh, ["发票风险等级"])
    c_rstat = find_col(nh, ["风险状态"])
    c_red = find_col(nh, ["红字锁定标志"])
    c_remark = find_col(nh, ["备注"])

    grouped = OrderedDict()
    for raw in target_rows[header_idx + 1:]:
        if not raw or not any(clean(c) for c in raw):
            continue

        def at(idx):
            return raw[idx] if 0 <= idx < len(raw) else None

        dig = clean(at(c_dig))
        code = clean(at(c_code))
        pno = clean(at(c_no))
        inv_no = dig or (f"{code}{pno}" if code and pno else pno)
        sname = clean(at(c_sname))
        if is_summary_or_noise("", inv_no, sname):
            continue
        issue_date = parse_date(at(c_date))
        if not issue_date:
            continue

        amt = parse_money(at(c_amt))
        tax = parse_money(at(c_tax))
        tot = parse_money(at(c_tot)) if c_tot >= 0 else round(amt + tax, 2)
        if tot == 0 and (amt != 0 or tax != 0):
            tot = round(amt + tax, 2)

        remark = clean(at(c_remark))
        status_val = clean(at(c_status)) or "正常"
        if "作废" in status_val:
            status_val = "作废"
        elif "红冲" in status_val or "已冲" in status_val:
            status_val = "已红冲"

        if inv_no not in grouped:
            grouped[inv_no] = {
                "invoiceNo": inv_no,
                "invoiceCode": code or None,
                "paperNo": pno or None,
                "isDigital": is_digital_no(dig or inv_no),
                "issueDate": issue_date,
                "sellerName": sname[:160] or None,
                "sellerTaxNo": clean(at(c_stax))[:40] or None,
                "buyerName": clean(at(c_bname))[:160] or None,
                "buyerTaxNo": clean(at(c_btax))[:40] or None,
                "amount": round(amt, 2),
                "taxAmount": round(tax, 2),
                "totalAmount": round(tot, 2),
                "invoiceType": clean(at(c_type))[:60] or None,
                "bizType": clean(at(c_biz))[:40] or None,
                "invoiceStatus": status_val[:20],
                "riskLevel": clean(at(c_rlvl))[:20] or None,
                "riskStatus": clean(at(c_rstat))[:20] or None,
                "redLockFlag": clean(at(c_red))[:20] or None,
                "remark": remark[:500] or None,
                "lineCount": 1,
            }
        else:
            item = grouped[inv_no]
            item["amount"] = round(item["amount"] + amt, 2)
            item["taxAmount"] = round(item["taxAmount"] + tax, 2)
            item["totalAmount"] = round(item["totalAmount"] + tot, 2)
            item["lineCount"] += 1
            if remark and remark not in (item["remark"] or ""):
                joined = f"{item['remark']} {remark}".strip() if item["remark"] else remark
                item["remark"] = joined[:500]

    rows_out = list(grouped.values())
    if not rows_out:
        raise ValueError("未读取到有效取得发票记录，请核对文件数据。")
    return {"mode": "acquired", "rows": rows_out}


def _read_usage_sheet(rows, is_abnormal=False):
    idx, nh = locate_header(rows, [("数电发票号码", "税额"), ("发票号码", "税额")])
    if idx < 0:
        return []
    c_seq = find_col(nh, ["序号"])
    c_dig = find_col(nh, ["数电发票号码"])
    c_code = find_col(nh, ["发票代码"])
    c_no = find_col(nh, ["发票号码"])
    c_date = find_col(nh, ["开票日期"])
    c_stax = find_col(nh, ["销售方纳税人识别号", "销方识别号"])
    c_sname = find_col(nh, ["销售方纳税人名称", "销方名称"])
    c_amt = find_col(nh, ["金额"])
    c_tax = find_col(nh, ["税额", "票面税额"])
    c_eff = find_col(nh, ["有效抵扣税额"])
    c_type = find_col(nh, ["票种"])
    c_status = find_col(nh, ["发票状态"])
    c_ttime = find_col(nh, ["勾选时间"])
    c_rlvl = find_col(nh, ["发票风险等级"])
    c_rstat = find_col(nh, ["风险状态"])

    out = []
    for raw in rows[idx + 1:]:
        if not raw or not any(clean(c) for c in raw):
            continue

        def at(ci):
            return raw[ci] if 0 <= ci < len(raw) else None

        seq_v = clean(at(c_seq))
        dig = clean(at(c_dig))
        code = clean(at(c_code))
        pno = clean(at(c_no))
        inv_no = dig or (f"{code}{pno}" if code and pno else pno)
        sname = clean(at(c_sname))
        if is_summary_or_noise(seq_v, inv_no, sname):
            continue
        amt = parse_money(at(c_amt))
        tax = parse_money(at(c_tax))
        eff = parse_money(at(c_eff)) if c_eff >= 0 else tax
        if eff == 0 and tax != 0 and not is_abnormal:
            eff = tax
        tick_time = parse_datetime(at(c_ttime))
        out.append({
            "invoiceNo": inv_no,
            "invoiceCode": code or None,
            "paperNo": pno or None,
            "issueDate": parse_date(at(c_date)),
            "sellerTaxNo": clean(at(c_stax))[:40] or None,
            "sellerName": sname[:160] or None,
            "amount": round(amt, 2),
            "taxAmount": round(tax, 2),
            "effectiveTaxAmount": round(eff, 2),
            "invoiceType": clean(at(c_type))[:60] or None,
            "invoiceStatus": clean(at(c_status))[:20] or ("异常" if is_abnormal else "正常"),
            "tickTime": tick_time,
            "riskLevel": clean(at(c_rlvl))[:20] or None,
            "riskStatus": clean(at(c_rstat))[:20] or None,
        })
    return out


def parse_usage_confirm(sheets):
    # 主读「发票」页，显式跳过「发票 (2)」等加工副本页
    main_sheet = None
    for name in sheets:
        if name.strip() == "发票":
            main_sheet = sheets[name]
            break
    if main_sheet is None:
        for name in sheets:
            if name.strip().startswith("发票") and "(2)" not in name and "（2）" not in name:
                main_sheet = sheets[name]
                break
    if main_sheet is None:
        raise ValueError("未找到《用途确认信息》中的「发票」工作表。")

    rows = _read_usage_sheet(main_sheet, is_abnormal=False)
    abnormal_rows = []
    for name in sheets:
        if "异常" in name:
            abnormal_rows.extend(_read_usage_sheet(sheets[name], is_abnormal=True))

    detected_period = None
    for r in rows:
        if r.get("tickTime") and len(r["tickTime"]) >= 7:
            detected_period = r["tickTime"][:7]
            break
    return {
        "mode": "usage_confirm",
        "detectedPeriod": detected_period,
        "rows": rows,
        "abnormalRows": abnormal_rows,
    }


def parse_refund_confirm(sheets):
    rows_out = []
    for name, rows in sheets.items():
        if "专票" in name:
            idx, nh = locate_header(rows, [("数电发票号码", "税额"), ("发票号码", "税额")])
            if idx < 0:
                continue
            c_dig = find_col(nh, ["数电发票号码"])
            c_code = find_col(nh, ["发票代码"])
            c_no = find_col(nh, ["发票号码"])
            c_date = find_col(nh, ["开票日期"])
            c_stax = find_col(nh, ["销售方纳税人识别号", "销方识别号"])
            c_sname = find_col(nh, ["销售方纳税人名称", "销方名称"])
            c_amt = find_col(nh, ["金额"])
            c_tax = find_col(nh, ["税额"])
            c_ttime = find_col(nh, ["勾选时间"])
            c_rlvl = find_col(nh, ["发票风险等级"])
            c_status = find_col(nh, ["发票状态"])
            c_rstat = find_col(nh, ["风险状态"])
            for raw in rows[idx + 1:]:
                if not raw or not any(clean(c) for c in raw):
                    continue
                def at(ci): return raw[ci] if 0 <= ci < len(raw) else None
                dig = clean(at(c_dig))
                code = clean(at(c_code))
                pno = clean(at(c_no))
                inv_no = dig or (f"{code}{pno}" if code and pno else pno)
                if not inv_no or "合计" in inv_no:
                    continue
                rows_out.append({
                    "kind": "SPECIAL",
                    "invoiceNo": inv_no,
                    "invoiceCode": code or None,
                    "paperNo": pno or None,
                    "issueDate": parse_date(at(c_date)),
                    "sellerTaxNo": clean(at(c_stax))[:40] or None,
                    "sellerName": clean(at(c_sname))[:160] or None,
                    "amount": parse_money(at(c_amt)),
                    "taxAmount": parse_money(at(c_tax)),
                    "tickTime": parse_datetime(at(c_ttime)),
                    "invoiceStatus": clean(at(c_status))[:20] or "正常",
                    "riskLevel": clean(at(c_rlvl))[:20] or None,
                    "riskStatus": clean(at(c_rstat))[:20] or None,
                })
        elif "缴款书" in name:
            idx, nh = locate_header(rows, [("缴款书号码", "税款金额")])
            if idx < 0:
                continue
            c_no = find_col(nh, ["缴款书号码"])
            c_taxno = find_col(nh, ["缴款单位税号"])
            c_tax = find_col(nh, ["税款金额"])
            c_date = find_col(nh, ["填发日期"])
            c_ttime = find_col(nh, ["勾选时间"])
            for raw in rows[idx + 1:]:
                if not raw or not any(clean(c) for c in raw):
                    continue
                def at(ci): return raw[ci] if 0 <= ci < len(raw) else None
                no = clean(at(c_no))
                if not no or "合计" in no:
                    continue
                rows_out.append({
                    "kind": "CUSTOMS",
                    "invoiceNo": no,
                    "invoiceCode": None,
                    "paperNo": no,
                    "issueDate": parse_date(at(c_date)),
                    "sellerTaxNo": clean(at(c_taxno))[:40] or None,
                    "sellerName": "海关进口增值税专用缴款书",
                    "amount": 0.0,
                    "taxAmount": parse_money(at(c_tax)),
                    "tickTime": parse_datetime(at(c_ttime)),
                    "invoiceStatus": "正常",
                    "riskLevel": "正常",
                    "riskStatus": "无风险",
                })

    if not rows_out:
        raise ValueError("未在文件中读取到有效的退税勾选专票或缴款书记录。")
    detected_period = None
    for r in rows_out:
        if r.get("tickTime") and len(r["tickTime"]) >= 7:
            detected_period = r["tickTime"][:7]
            break
    return {"mode": "refund_confirm", "detectedPeriod": detected_period, "rows": rows_out}


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(json.dumps({"error": "缺少文件路径或读取模式参数。"}, ensure_ascii=False))
        sys.exit(0)
    file_path, mode = sys.argv[1], sys.argv[2]
    try:
        sheets = load_sheets(file_path)
        if mode == "acquired":
            out = parse_acquired(sheets)
        elif mode == "usage_confirm":
            out = parse_usage_confirm(sheets)
        elif mode == "refund_confirm":
            out = parse_refund_confirm(sheets)
        else:
            out = {"error": f"不支持的读取模式：{mode}"}
    except ValueError as exc:
        out = {"error": str(exc)}
    except Exception:
        out = {"error": "无法读取税务导出工作簿，请确认文件为电子税务局原始下载件。"}
    print(json.dumps(out, ensure_ascii=False))
