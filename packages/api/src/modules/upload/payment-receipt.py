"""Read the labelled CNY transfer principal on one bank receipt."""
import json
import re
import sys
import unicodedata
from decimal import Decimal
from pathlib import Path

from document_pages import document_pages

LABEL = re.compile(r"交易金额|转[账帐]金额|汇款金额|付款金额|支付金额|实付金额|回单总额|借方发生额|借方金额|转出金额|交易总额|人民币\s*\(小写\)|小写金额|(?<![\u4e00-\u9fff])小写(?=\s*[:¥])|金额\s*\(小写\)|(?<![\u4e00-\u9fff])金额|(?<![a-z])(?:payment|transfer|transaction)\s+amount", re.I)
VALUE = re.compile(r"\s*[:：]?\s*(?:\((?:小写|人民币|元)\)\s*)?(?:(?:人民币|RMB|CNY|[¥￥])\s*){0,2}[:：]?\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(\.[0-9]{1,4})?(?![\d,./%-])\s*(?:元|圆)?", re.I)
FOREIGN = re.compile(r"美元|美金|欧元|日元|港[币元]|英镑|外币|(?<![A-Z])(?:USD|EUR|JPY|HKD|GBP|AUD|CAD)(?![A-Z])|[$€£]", re.I)
UNSAFE = re.compile(r"已冲正|已撤销|交易失败|交易未成功|已作废")
MANUAL = "未能确定唯一的人民币付款金额，请按原件填写。"

def read_lines(lines):
    lines = [unicodedata.normalize("NFKC", line).strip() for line in lines]
    page = "\n".join(lines)
    if FOREIGN.search(page) or UNSAFE.search(page):
        return {"message": MANUAL}
    values = []
    seen_labels = set()
    for idx, line in enumerate(lines):
        for label in LABEL.finditer(line):
            if re.search(r"(?:手续费|服务费|账户余额|余额|大写)\s*$", line[:label.start()]):
                continue
            tail = line[label.end():]
            if re.fullmatch(r"\s*[:：]?\s*(?:人民币|[¥￥]|小写)?\s*", tail) and idx+1 < len(lines):
                tail += " " + lines[idx+1]
            # OCR can render every thousands comma as a dot. Recover only a complete
            # grouped amount with exactly two trailing decimal digits (10.000.00).
            tail = re.sub(r"(?<![\d.,])(\d{1,3}(?:\.\d{3})+)\.(\d{2})(?![\d.,])",
                          lambda m: m[1].replace(".", ",") + "." + m[2], tail)
            if "�" in tail or "�" in line[:label.end()]:
                return {"message": MANUAL}
            value = VALUE.match(tail)
            if not value:
                if "大写" not in tail:
                    return {"message": MANUAL}
                continue
            rest = tail[value.end():].lstrip()
            if rest and re.match(r"[\d.,/%\-]|万|亿", rest):
                return {"message": MANUAL}
            raw = value[1].replace(",", "") + (value[2] or "")
            n = Decimal(raw)
            if value[2] and len(value[2]) == 4 and "," not in value[1]:
                return {"message": MANUAL}
            if not 0 < n < 10**11 or (len(value[1]) > 1 and value[1][0] == "0"):
                return {"message": MANUAL}
            if label.group() in seen_labels:
                return {"message": MANUAL}
            seen_labels.add(label.group())
            values.append(n)
    if len(set(values)) == 1:
        return {"amount": float(values[0])}
    return {"message": MANUAL}

def read(path):
    if path.stat().st_size > 25*1024*1024:
        return {"message": "回单原件已上传，文件较大，请按原件填写金额。"}
    pages = document_pages(path, max_pages=1, confidence_threshold=0.88, mark_uncertain=True)
    return read_lines([" ".join(token[4] for token in line) for line in pages[0]])

if __name__ == "__main__":
    try:
        result = read(Path(sys.argv[1]))
    except Exception:
        result = {"message": MANUAL}
    print(json.dumps(result, ensure_ascii=False))
