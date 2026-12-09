"""Read the bank serial no / transaction date / amount on a payment bank slip.

Reuses the local RapidOCR stack through document_pages (images and PDFs, first two
pages only). Parsing is deliberately rule based and conservative: anything that
cannot be identified with confidence is returned as null -- never guessed.
"""
import datetime
import json
import re
import sys
import unicodedata
from decimal import Decimal, InvalidOperation
from pathlib import Path

from document_pages import document_pages

# --- bank serial no ---------------------------------------------------------
# Labels seen on 工/农/中/建/招/南京银行 electronic receipts. Order = confidence:
# "流水号" family first (that is what the payment page wants), then 回单号/凭证号.
SERIAL_LABELS = [
    "银行流水号", "交易流水号", "核心流水号", "业务流水号", "流水号",
    "回单编号", "回单号", "交易编号", "凭证编号", "凭证号", "业务编号", "参考号",
]
SERIAL_TAIL = re.compile(r"\s*[:：]?\s*[（(]?[A-Za-z0-9][A-Za-z0-9\-]{7,39}")
SERIAL_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9\-]{7,39}")
DATE_SHAPED = re.compile(r"^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$")
UNSAFE = re.compile(r"已冲正|已撤销|已作废|交易失败|交易未成功")

# --- transaction date -------------------------------------------------------
DATE_LABELS = ["交易日期", "记账日期", "付款日期", "入账日期", "转账日期", "回单日期", "受理日期", "交易时间", "日期"]
DATE_PATTERNS = [
    re.compile(r"(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?"),
    re.compile(r"(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)"),
]

# --- amount -----------------------------------------------------------------
# Same spirit as payment-receipt.py: labelled amount, optional currency symbol,
# thousands separators; 手续费/账户余额/大写 labels are skipped (not the payment).
AMOUNT_LABELS = [
    "实付金额", "金额(小写)", "人民币(小写)", "小写金额", "交易金额",
    "付款金额", "转账金额", "汇款金额", "支付金额", "发生额", "回单金额", "金额", "小写",
]
AMOUNT_TAIL = re.compile(
    r"\s*[:：]?\s*(?:[（(](?:小写|人民币|元)[)）]\s*)?"
    r"(?:(?:人民币|RMB|CNY|[¥￥])\s*){0,2}[:：]?\s*"
    r"([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?(?![\d,./%-])",
    re.I,
)
EXCLUDE_PREFIX = re.compile(r"(手续费|服务费|账户余额|余额|大写|税额|汇率|折扣)\s*$")


def lines_of(text):
    """Split raw OCR text into NFKC-normalized non-empty lines."""
    if isinstance(text, (list, tuple)):
        raw = list(text)
    else:
        raw = str(text or "").splitlines()
    return [unicodedata.normalize("NFKC", str(line)).strip() for line in raw if str(line).strip()]


def _collect(lines, labels, extract):
    """Scan every occurrence of every label; return {label: [unique values]}."""
    found = {}
    for label in labels:
        for idx, line in enumerate(lines):
            start = 0
            while True:
                at = line.find(label, start)
                if at < 0:
                    break
                start = at + len(label)
                if EXCLUDE_PREFIX.search(line[:at]):
                    continue
                tail = line[at + len(label):]
                # 形如「金额（大写）：…」的标签不是小写金额；同行的其他数字（含小写金额）不能从这里误捞。
                if re.match(r"^\s*[（(]\s*大写", tail):
                    continue
                value = extract(tail)
                if value is None and idx + 1 < len(lines):
                    value = extract(lines[idx + 1])
                if value is not None:
                    found.setdefault(label, [])
                    if value not in found[label]:
                        found[label].append(value)
    return found


def _by_priority(found, labels):
    """First label (in priority order) with exactly one distinct value wins."""
    for label in labels:
        values = found.get(label)
        if values:
            return values[0] if len(values) == 1 else None
    return None


def _extract_serial(tail):
    if "�" in tail:
        return None
    # 从标签紧后方锚定；不要在整段尾串里 search 出另一个数字（可能属于别的字段）
    match = SERIAL_TAIL.match(tail)
    if not match:
        return None
    token = match.group(0).lstrip(":： ").strip()
    token = re.sub(r"^[（(]", "", token).rstrip(")）")
    if not SERIAL_TOKEN.fullmatch(token) or not re.search(r"\d", token):
        return None
    if DATE_SHAPED.match(token):  # 标签后面只跟了日期时不要把日期当流水号
        return None
    return token


def _extract_date(tail):
    if "�" in tail:
        return None
    for pattern in DATE_PATTERNS:
        match = pattern.search(tail)
        if not match:
            continue
        try:
            year, month, day = (int(part) for part in match.groups())
            return datetime.date(year, month, day).isoformat()
        except ValueError:
            return None
    return None


def _extract_amount(tail):
    if "�" in tail:
        return None
    # OCR sometimes renders every thousands comma as a dot (10.000.00).
    tail = re.sub(
        r"(?<![\d.,])(\d{1,3}(?:\.\d{3})+)\.(\d{2})(?![\d.,])",
        lambda m: m.group(1).replace(".", ",") + "." + m.group(2),
        tail,
    )
    # 从标签紧后方锚定；大写金额/余额/手续费等在同一行时不能误取后面的数字
    match = AMOUNT_TAIL.match(tail)
    if not match:
        return None
    raw = match.group(1).replace(",", "") + ("." + match.group(2) if match.group(2) else "")
    try:
        value = Decimal(raw)
    except InvalidOperation:
        return None
    if not 0 < value < Decimal("100000000000"):
        return None
    if len(match.group(1).split(",")[-1]) > 1 and match.group(1).startswith("0"):
        return None
    return str(value.quantize(Decimal("0.01")))


def parse_text(text):
    """Extract bankSerialNo / txDate / amount from receipt OCR text.

    Pure function (no OCR/IO) so the rules can be unit tested with anonymized
    receipt text. Unknown fields come back as None.
    """
    lines = lines_of(text)
    result = {"bankSerialNo": None, "txDate": None, "amount": None}
    if not lines:
        return result
    page = "\n".join(lines)
    if UNSAFE.search(page):
        return result
    serials = _collect(lines, SERIAL_LABELS, _extract_serial)
    result["bankSerialNo"] = _by_priority(serials, SERIAL_LABELS)
    dates = _collect(lines, DATE_LABELS, _extract_date)
    result["txDate"] = _by_priority(dates, DATE_LABELS)
    # 金额不做优先级：不同标签（交易金额/发生额/实付金额）给出不同数字时视为不可信，返回 null
    amounts = {value for values in _collect(lines, AMOUNT_LABELS, _extract_amount).values() for value in values}
    result["amount"] = amounts.pop() if len(amounts) == 1 else None
    return result


def read(path):
    pages = document_pages(path, max_pages=2)
    lines = []
    for page in pages:
        lines.extend(" ".join(token[4] for token in line) for line in page)
    return parse_text(lines)


if __name__ == "__main__":
    try:
        result = read(Path(sys.argv[1]))
    except Exception:
        result = {"bankSerialNo": None, "txDate": None, "amount": None}
    print(json.dumps(result, ensure_ascii=False))
