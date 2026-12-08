"""Read a single export invoice locally. Return an editable draft, never post an invoice."""

import datetime as dt
import json
from contextlib import closing
import re
import sys
import unicodedata
import zipfile
from decimal import Decimal, InvalidOperation
from pathlib import Path

HEADERS = {
    "invoice_no": ("出口合同号", "export contract no", "export contract number", "发票号", "发票号码", "商业发票号", "invoice no", "invoice number"),
    "invoice_date": ("开票日期", "发票日期", "invoice date", "date"),
    "etd": ("船期", "船期（ETD）", "ETD（船期）", "预计开船日期", "预计开船日期（ETD）", "ETD", "ETD date", "estimated date of departure", "estimated time of departure"),
    "customer_name": ("抬头客户", "客户名称", "客户", "buyer", "bill to", "sold to", "consignee"),
    "remark": ("备注", "remark", "remarks"),
    "order_no": (
        "订单号",
        "订单编号",
        "order no",
        "order number",
    ),
    "bds_order_no": ("BDS订单号", "BDS订单编号", "BDS order no", "BDS order number", "BDS order #"),
    "po_no": (
        "PO号",
        "PO",
        "客户PO号",
        "客户po",
        "采购订单号",
        "po no",
        "p.o. no",
        "purchase order no",
    ),
    "style_no": ("款号", "style", "style no", "style number", "style code"),
    "quantity": ("件数", "本票件数", "本次开票件数", "数量", "qty", "quantity", "pieces"),
    "unit_price": ("客人单价", "客户单价", "客人单价（USD）", "unit price", "unit price usd"),
    "freight": ("运费", "运费（USD）", "freight", "freight usd"),
    "deposit_rate": ("预付款比例", "预付比例", "预付款比例（%）", "deposit rate", "deposit %"),
    "currency": ("币种", "货币", "currency"),
    "amount": (
        "金额",
        "金额usd",
        "金额美元",
        "款项金额",
        "总价",
        "票面货值",
        "总价（USD）",
        "amount",
        "amountusd",
        "line amount",
        "total price",
    ),
}
ID = re.compile(r"[A-Z0-9][A-Z0-9./_-]{0,59}", re.I)
BANK_FIELD = re.compile(r"^(?:(?:[0-9.]+%)?预付款?金额|预付收款时间|预付收款日期|尾款金额|尾款付款时间|尾款收款时间|尾款收款日期|(?:预收|尾款)?结汇(?:金额.*|时间|日期)|汇率|折算人民币可用金额|人民币可用金额|实际收汇金额|收汇金额)$", re.I)
BANK_NOTICE = "原件含收款或结汇数据。请在发票详情按银行水单逐笔登记，并核对预付款与尾款。"
BANK_ENTRY = re.compile(r"(预付款?金额|预付收款(?:时间|日期)|尾款(?:金额|[付收]款时间)|结汇(?:金额|时间|日期)|折算人民币可用金额)\s*[:：]?\s*(?:(?:USD|CNY|[$¥￥])\s*)?\d", re.I)
LINE_FIELDS = ("order_no", "po_no", "bds_order_no", "style_no", "quantity", "unit_price", "freight", "amount")
OTHER_CURRENCY = re.compile(r"\b(?:EUR|CNY|RMB|GBP|JPY|HKD|AUD|CAD)\b|人民币|欧元|英镑|[€£¥￥]", re.I)

ETD = r"(?<![A-Za-z0-9])E\.?T\.?D\.?(?![A-Za-z0-9])(?:\s+date\b)?"
ETD_ZH = r"(?:预计开船日期|船期)"
DATE_LABEL = re.compile(
    rf"(?P<etd>{ETD_ZH}\s*\(\s*{ETD}\s*\)|{ETD}\s*\(\s*{ETD_ZH}\s*\)|{ETD_ZH}|{ETD}|\bestimated\s+(?:date|time)\s+of\s+departure\b)"
    r"|(?P<other>(?<![A-Za-z0-9])E\.?T\.?A\.?(?![A-Za-z0-9])(?:\s+date\b)?|预计到港日期|到港日期|\bestimated\s+(?:date|time)\s+of\s+arrival\b)"
    r"|(?P<invoice>开票日期|发票日期|\binvoice\s+date\b|\bdate\b)", re.I,
)
# Match a whole printed date. Numeric month/day/year is intentionally left for review.
PRINTED_DATE = re.compile(
    r"(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{4}年\d{1,2}月\d{1,2}日?"
    r"|\d{1,2}[- ][A-Za-z]{3,9}[- ]\d{4}|[A-Za-z]{3,9}\s+\d{1,2},\s*\d{4})"
    r"(?![A-Za-z0-9])", re.I,
)


def clean(v):
    return unicodedata.normalize("NFKC", str(v if v is not None else "")).strip()


def compact(v):
    return re.sub(r"[\s.:：#()（）$￥/-]", "", clean(v)).lower()


HEADER_KEYS = {compact(label): key for key, labels in HEADERS.items() for label in labels}


def header(v):
    return HEADER_KEYS.get(compact(v))


def date(v):
    if isinstance(v, (dt.datetime, dt.date)):
        return v.strftime("%Y-%m-%d")
    s = clean(v).replace("年", "-").replace("月", "-").replace("日", "")
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%d %b %Y", "%b %d, %Y", "%B %d, %Y", "%d-%b-%Y"):
        try:
            return dt.datetime.strptime(s, fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return ""


def dates_on_line(text):
    labels = list(DATE_LABEL.finditer(text))
    for i, label in enumerate(labels):
        key = label.lastgroup
        if key == "other":
            continue
        end = labels[i + 1].start() if i + 1 < len(labels) else len(text)
        value = text[label.end():end].strip().lstrip(":#").strip()
        match = PRINTED_DATE.match(value)
        if key == "etd":
            parsed = date(match.group()) if match else ""
            if match:
                tail = value[match.end():].strip()
                if PRINTED_DATE.match(tail) or re.match(
                    r"(?:[~,;/、–—-]\s*(?:\d|[A-Za-z]{3,9}\s+\d)|(?:or|to|through)\b|[至或到])", tail, re.I
                ):
                    parsed = ""
            yield "etd", parsed
        elif match:
            yield "invoice_date", date(match.group())


def set_etd(result, values):
    if len(values) == 1 and "" not in values:
        result["etd"] = next(iter(values))
    elif values:
        result["warnings"].append("船期（ETD）不明确或存在不同日期，请按原件核对后填写。")


def amount(v, allow_zero=False):
    s = re.sub(r"^(?:US\$|USD|\$)\s*", "", clean(v), flags=re.I)
    if not re.fullmatch(r"(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,4})?", s):
        return None
    try:
        d = Decimal(s.replace(",", ""))
        return float(d) if (d > 0 or (allow_zero and d == 0)) and d < 10**11 else None
    except InvalidOperation:
        return None


def empty():
    return {
        "invoice_no": "",
        "invoice_date": "",
        "etd": "",
        "currency": "USD",
        "deposit_rate": None,
        "customer_name": "",
        "remark": "",
        "items": [],
        "warnings": [],
    }


def fail(s):
    raise ValueError(s)


def rate(v):
    value = re.fullmatch(r"(\d{1,3}(?:\.\d{1,2})?)\s*%?", clean(v))
    if value:
        percent = float(value.group(1))
        if 0 < percent < 100:
            return percent
    return None


def set_deposit_rate(result, rates):
    if len(rates) == 1 and None not in rates:
        result["deposit_rate"] = rates.pop()
    elif rates:
        result["warnings"].append("预付款比例无效或前后不一致，请核对收款约定。")


def invoice_line(values, label, warnings):
    item = {k: clean(values.get(k)) for k in ("style_no", "order_no", "po_no", "bds_order_no")}
    for k, name in (("po_no", "PO 号"), ("order_no", "订单号"), ("bds_order_no", "BDS 订单号")):
        raw = values.get(k)
        if isinstance(raw, (int, float)):
            if raw != int(raw) or abs(raw) >= 10**15:
                item[k] = ""
            else:
                item[k] = str(int(raw))
            warnings.append(f"{label}的{name}为数字单元格，请核对前导零及位数。")
    for key, field in (("quantity", "件数"), ("unit_price", "客户单价"), ("freight", "运费"), ("amount", "总价")):
        value = amount(values.get(key), allow_zero=key == "freight")
        if key == "quantity" and value is not None:
            value = int(value) if value.is_integer() and value <= 2147483647 else None
        if key in values and clean(values[key]) and value is None:
            warnings.append(f"{label}{field}格式或数值有误，请核对。")
        item[key] = value
    if item["quantity"] and item["unit_price"]:
        subtotal = Decimal(str(item["unit_price"])) * item["quantity"]
        if item["amount"] is None and not clean(values.get("amount")) and subtotal < 10**11:
            item["amount"] = float(subtotal)
        elif item["amount"] is None or subtotal != Decimal(str(item["amount"])):
            item["unit_price"] = None
            warnings.append(f"{label}件数乘以单价与总价不符，已保留原件总价，请核对单价。")
    if item["amount"] is None:
        warnings.append(f"{label}金额待核对。")
    return item


def cell_value(value, format_code):
    if isinstance(value, (float, int)):
        if "%" in format_code:
            return format((Decimal(str(value)) * 100).normalize(), "f") + "%"
        if OTHER_CURRENCY.search(format_code):
            return "非美元 " + str(value)
    return value


def spreadsheet(path):
    if path.suffix.lower() == ".xlsx":
        from openpyxl import load_workbook

        with zipfile.ZipFile(path) as z:
            if len(z.infolist()) > 3000 or sum(x.file_size for x in z.infolist()) > 40 * 1024 * 1024:
                fail("工作簿过大，请使用模板仅保留本张发票。")
        wb = load_workbook(path, read_only=True, data_only=True)
        ws = wb["发票登记"] if "发票登记" in wb.sheetnames else wb.worksheets[0]
        if (ws.max_row or 0) > 5001 or (ws.max_column or 0) > 100:
            fail("模板最多支持 5000 行、100 列。")
        rows = []
        for cells in ws.iter_rows(max_col=100):
            if len(rows) > 5000:
                fail("单张发票最多支持 5000 行。")
            rows.append([cell_value(c.value, c.number_format or "") for c in cells])
        wb.close()
    else:
        import xlrd

        wb = xlrd.open_workbook(str(path), on_demand=True, formatting_info=True)
        ws = wb.sheet_by_name("发票登记") if "发票登记" in wb.sheet_names() else wb.sheet_by_index(0)
        if ws.nrows > 5001 or ws.ncols > 100:
            fail("模板最多支持 5000 行、100 列。")
        rows = [
            [
                xlrd.xldate_as_datetime(c.value, wb.datemode) if c.ctype == xlrd.XL_CELL_DATE
                else cell_value(c.value, wb.format_map[wb.xf_list[c.xf_index].format_key].format_str)
                for c in ws.row(i)
            ]
            for i in range(ws.nrows)
        ]
        wb.release_resources()
    result = empty()
    for i, row in enumerate(rows[:15]):
        cols = [header(v) for v in row]
        if "invoice_no" in cols and ("amount" in cols or ("quantity" in cols and "unit_price" in cols)):
            break
    else:
        fail("未找到“出口合同号”和“金额”表头，请按下载模板填写。")
    keys = [k for k in cols if k]
    if len(set(keys)) != len(keys):
        fail("同一字段出现了两列表头，请核对模板。")
    for title in rows[i]:
        if OTHER_CURRENCY.search(clean(title)) and header(OTHER_CURRENCY.sub("", clean(title))) in ("amount", "unit_price", "freight"):
            fail("原件的货值、单价或运费含其他币种，请按原币核对后登记。")
    etd_values = set()
    rates = set()
    bank_headers = [(j, compact(v)) for j, v in enumerate(rows[i]) if BANK_FIELD.fullmatch(compact(v))]
    for lineno, row in enumerate(rows[i + 1 :], i + 2):
        values = {k: v for k, v in zip(cols, row) if k and clean(v)}
        for col, title in bank_headers:
            if col < len(row) and clean(row[col]):
                if BANK_NOTICE not in result["warnings"]:
                    result["warnings"].append(BANK_NOTICE)
                implied_rate = re.match(r"([\d.]+%)预付款?金额", title)
                if implied_rate and amount(row[col]) is not None:
                    rates.add(rate(implied_rate.group(1)))
        if not values:
            continue
        if "etd" in values:
            etd_values.add(date(values["etd"]))
        if "deposit_rate" in values:
            rates.add(rate(values["deposit_rate"]))
        if "currency" in values and clean(values["currency"]).upper() not in ("USD", "US$", "美元"):
            fail(f"第 {lineno} 行币种与美元模板不符。请核对币种，在发票登记页面按原件填写。")
        for key in ("invoice_no", "invoice_date", "customer_name", "remark"):
            if key not in values:
                continue
            raw = values[key]
            v = date(raw) if key == "invoice_date" else clean(raw)
            if key == "invoice_no" and isinstance(raw, (float, int)):
                if abs(raw) >= 10**15 or raw != int(raw):
                    fail("数字格式的长编号可能丢失精度，请将出口合同号设为文本，按原票重新填写。")
                v = str(int(raw))
                result["warnings"].append("出口合同号为数字单元格，请核对前导零。")
            if not v:
                result["warnings"].append(f"第 {lineno} 行日期待核对。")
            if result[key] and v and result[key] != v:
                fail(f"第 {lineno} 行票头与前文不一致，请每次仅导入一张发票。")
            result[key] = v or result[key]
        if any(k in values for k in LINE_FIELDS):
            result["items"].append(invoice_line(values, f"第 {lineno} 行", result["warnings"]))
    if not result["items"]:
        fail("模板中尚无款项行。")
    set_etd(result, etd_values)
    set_deposit_rate(result, rates)
    return result


# A token is (left, top, right, bottom, text). Coordinates are local to one page.
def group(tokens):
    lines = []
    for token in sorted(tokens, key=lambda t: ((t[1] + t[3]) / 2, t[0])):
        mid = (token[1] + token[3]) / 2
        if not lines or abs(mid - lines[-1][0]) > max(2, (token[3] - token[1]) * 0.6):
            lines.append((mid, []))
        lines[-1][1].append(token)
    return [sorted(line, key=lambda t: t[0]) for _, line in lines]


def pdf_tokens(page):
    tp = page.get_textpage()
    words, word = [], None
    if tp.count_chars() > 50000:
        tp.close()
        fail("单页文字过多，请按票面拆分后上传。")
    for i in range(tp.count_chars()):
        char = tp.get_text_range(i, 1)
        if not char or not char.strip():
            if word:
                words.append(word)
            word = None
            continue
        x, y, x2, y2 = tp.get_charbox(i, loose=True)
        if x2 <= x or y2 <= y:
            continue
        box = (x, -y2, x2, -y, char)
        if word and (
            x - word[2] > max(2, (y2 - y) * 0.35) or abs(box[1] - word[1]) > (y2 - y) * 0.5 or x < word[0] - 1
        ):
            words.append(word)
            word = None
        word = (
            (word[0], min(word[1], box[1]), max(word[2], x2), max(word[3], box[3]), word[4] + char)
            if word
            else box
        )
    if word:
        words.append(word)
    tp.close()
    return words


def document(path):
    from PIL import Image, ImageOps

    engine = None

    def ocr(img):
        nonlocal engine
        import cv2, numpy as np
        from rapidocr_onnxruntime import RapidOCR

        engine = engine or RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1)
        img.thumbnail((2000, 2200))
        lines, _ = engine(cv2.cvtColor(np.asarray(img.convert("RGB")), cv2.COLOR_RGB2BGR))
        tokens = []
        for corners, text, confidence in lines or []:
            if confidence < 0.70:
                continue
            xs, ys = zip(*corners)
            tokens.append((min(xs), min(ys), max(xs), max(ys), clean(text)))
        return tokens

    if path.suffix.lower() == ".pdf":
        import pypdfium2 as pdfium

        with closing(pdfium.PdfDocument(str(path))) as doc:
            if len(doc) > 12:
                fail("单次可识别 12 页，请拆分后上传。")
            pages = []
            for page in doc:
                tokens = pdf_tokens(page)
                if len(tokens) < 5:
                    scale = min(2.5, 2200 / max(page.get_size()))
                    bitmap = page.render(scale=scale)
                    tokens = ocr(bitmap.to_pil())
                    bitmap.close()
                pages.append(group(tokens))
                page.close()
    else:
        with Image.open(path) as image:
            if image.width * image.height > 32000000:
                fail("图片过大，请裁切票面后重试。")
            pages = [group(ocr(ImageOps.exif_transpose(image)))]
    result = empty()
    seen = {k: set() for k in ("invoice_no", "invoice_date", "customer_name")}
    etd_values = set()
    totals = set()
    single_style = set()
    single_order = set()
    single_po = set()
    single_bds = set()
    rates = set()
    for page in pages:
        anchors = {}
        for line in page:
            text = " ".join(clean(t[4]) for t in line)
            headings = {}
            next_token = 0
            for j, t in enumerate(line):
                if j < next_token:
                    continue
                for width in range(min(3, len(line) - j), 0, -1):
                    cells = line[j : j + width]
                    title = " ".join(x[4] for x in cells)
                    key = header(title)
                    if compact(title) == "p0号":  # OCR can confuse O with zero in this heading.
                        key = "po_no"
                    if BANK_FIELD.fullmatch(compact(title)):
                        key = "bank_" + str(j)
                    if key:
                        headings.setdefault(key, (t[0], cells[-1][2]))
                        if key == "bds_order_no":
                            next_token = j + width  # “BDS Order No” spans one column, including its “Order No” suffix.
                        break
            if "amount" in headings and any(k in headings for k in ("order_no", "po_no", "style_no", "bds_order_no")):
                anchors = headings
                continue
            if BANK_ENTRY.search(text) and BANK_NOTICE not in result["warnings"]:
                result["warnings"].append(BANK_NOTICE)
            for pattern in (r"(?:预付款?比例|deposit\s+rate)\s*[:：]?\s*([\d.]+\s*%)",
                            r"([\d.]+\s*%)\s*(?:预付款?(?:金额\s*[:：]?\s*(?=\d)|\b)|deposit\b)"):
                for value in re.findall(pattern, text, re.I):
                    rates.add(rate(value))
            for key, value in dates_on_line(text):
                if key == "etd":
                    etd_values.add(value)
                elif value:
                    seen[key].add(value)
            for pattern, values in (
                (r"(?:款号|style\s*(?:no\.?|number|code))\s*[:：#]\s*([\w./-]+)", single_style),
                (r"(?:客户PO号?|PO号|p\.?o\.?\s*no\.?)\s*[:：#]\s*([\w./-]+)", single_po),
            ):
                for value in re.findall(pattern, text, re.I):
                    if ID.fullmatch(value):
                        values.add(value)
            for match in re.finditer(r"(?:(BDS)\s*)?(?:订单(?:号|编号)|order\s*(?:no\.?|number))\s*[:：#]\s*([\w./-]+)", text, re.I):
                if ID.fullmatch(match[2]):
                    (single_bds if match[1] else single_order).add(match[2])
            for key, regex in (
                (
                    "invoice_no",
                    r"(?:出口合同号|export\s+contract\s*(?:number|no\.?|#)|发票号码?|invoice\s*(?:number|no\.?|#))\s*[:：#]?\s*([A-Z0-9][A-Z0-9_./-]{0,49})",
                ),
                (
                    "customer_name",
                    r"(?:抬头客户|客户名称|购方名称|\bbuyer\b|bill\s+to|sold\s+to|consignee)(?:\s*[:：]\s*|\s+)(.{2,100})$",
                ),
            ):
                match = re.search(regex, text, re.I)
                if match:
                    v = clean(match.group(1)).strip(" :#")
                    if key == "invoice_no" and not any(c.isdigit() for c in v):
                        v = ""
                    if v:
                        seen[key].add(v)
            if re.search(r"\b(?:sub)?total\b|合计|总计", text, re.I):
                a = amount(line[-1][4])
                if a is not None and not re.search(r"subtotal|小计", text, re.I):
                    totals.add(a)
                anchors = {}
                continue
            if not anchors:
                continue
            fields = {}
            for k, (left, right) in anchors.items():
                # Text columns are usually left aligned; amounts are often right aligned.
                height = max(3, line[0][3] - line[0][1])
                def distance(t, span):
                    l, r = span
                    return min(abs(t[0] - l), abs(t[2] - r), abs((t[0] + t[2] - l - r) / 2))
                compare = lambda t: distance(t, (left, right))
                matches = [t for t in line if compare(t) < max(height * 2.5, (right - left) * 0.75)
                           and k == min(anchors, key=lambda field: distance(t, anchors[field]))]
                if matches:
                    fields[k] = min(matches, key=compare)[4]
            if not any(ID.fullmatch(fields[k]) and any(c.isdigit() for c in fields[k])
                       for k in ("order_no", "po_no", "style_no", "bds_order_no") if k in fields):
                continue
            if fields.get("invoice_no") and ID.fullmatch(fields["invoice_no"]):
                seen["invoice_no"].add(fields["invoice_no"])
            if "invoice_date" in fields and date(fields["invoice_date"]):
                seen["invoice_date"].add(date(fields["invoice_date"]))
            if "etd" in fields:
                etd_values.add(date(fields["etd"]))
            if "deposit_rate" in fields:
                rates.add(rate(fields["deposit_rate"]))
            if any(k.startswith("bank_") for k in fields) and BANK_NOTICE not in result["warnings"]:
                result["warnings"].append(BANK_NOTICE)
            result["items"].append(invoice_line(fields, "票面款项", result["warnings"]))
    if len(seen["invoice_no"]) > 1:
        fail("原件含多个出口合同号，请每次上传一张发票。")
    set_etd(result, etd_values)
    set_deposit_rate(result, rates)
    for k, vs in seen.items():
        if len(vs) == 1:
            result[k] = vs.pop()
        if len(vs) > 1:
            result["warnings"].append("票头识别到多个值，请按原件核对。")
    whole = " ".join(" ".join(t[4] for t in line) for page in pages for line in page)
    if engine and result["items"] and re.search(r"[0O1Il]", (result["invoice_no"] or "") + "".join(
        v for row in result["items"] for k, v in row.items() if k in ("po_no", "order_no", "style_no", "bds_order_no")), re.I):
        result["warnings"].append("请按原件核对各编号中的数字与字母，特别是 0 与 O、1 与 I。")
    # The bank's RMB balance column does not specify the currency of the goods.
    currency_text = re.sub(r"(?:折算\s*)?人民币\s*可\s*用\s*金额", "", whole)
    if OTHER_CURRENCY.search(currency_text):
        for item in result["items"]:
            item["amount"] = None
            item["unit_price"] = item["freight"] = None
        result["warnings"].append("原件含其他币种，美元款项待核对。")
    elif (
        not result["items"]
        and len(totals) == 1
        and any((single_style, single_order, single_po, single_bds))
        and len(single_style) <= 1
        and len(single_order) <= 1
        and len(single_po) <= 1
        and len(single_bds) <= 1
    ):
        result["items"].append(
            {
                "style_no": next(iter(single_style), ""),
                "order_no": next(iter(single_order), ""),
                "po_no": next(iter(single_po), ""),
                "bds_order_no": next(iter(single_bds), ""),
                "amount": next(iter(totals)),
            }
        )
        result["warnings"].append("按票面单一款号或订单号带入发票合计，请核对金额。")
    elif totals and (
        len(totals) != 1 or abs(sum(it["amount"] or 0 for it in result["items"]) - next(iter(totals))) > 0.009
    ):
        result["warnings"].append("识别的款项合计与票面合计未核平，请逐行核对。")
    if not result["items"]:
        result["warnings"].append("款项行未识别，请按原件补录各款金额。")
    if not result["invoice_no"]:
        result["warnings"].append("出口合同号待核对。")
    return result


if __name__ == "__main__":
    try:
        path = Path(sys.argv[1])
        result = spreadsheet(path) if path.suffix.lower() in (".xlsx", ".xls") else document(path)
        result["warnings"] = list(dict.fromkeys(result["warnings"]))
    except ValueError as exc:
        result = {
            "error": (
                str(exc)
                if isinstance(exc.args[0] if exc.args else None, str)
                and re.search(r"[\u4e00-\u9fff]", str(exc))
                else "附件未能识别，请核对文件或手工填写。"
            )
        }
    except Exception:
        result = {"error": "附件未能识别，请核对文件或手工填写。"}
    print(json.dumps(result, ensure_ascii=False))
