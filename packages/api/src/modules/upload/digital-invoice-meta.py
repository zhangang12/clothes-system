"""Extract digital invoice metadata (20-digit e-invoice number, issue date, total amount)
from OFD / XML / PDF / image original files.

CLI: python3 digital-invoice-meta.py <file_path> [original_name]
"""
import json
import re
import sys
import zipfile
from pathlib import Path

_DIGIT20_RE = re.compile(r"(?<!\d)(\d{20})(?!\d)")
_LABEL_NO_RE = re.compile(r"(?:InvoiceNumber|EInvoiceNo|InvoiceNo|数电发票号码|发票号码)[\"'>:\s=]*([0-9]{20})", re.I)
_DATE_RE = re.compile(r"(20\d{2})[-年/.](\d{1,2})[-月/.](\d{1,2})")
_TOT_RE = re.compile(r"(?:TotalTaxIncludedAmount|TaxInclusiveTotalAmount|价税合计|小写)[^0-9]{0,20}([0-9,]+(?:\.\d{2})?)", re.I)


def extract_from_text(text):
    no_m = _LABEL_NO_RE.search(text)
    inv_no = no_m.group(1) if no_m else None
    if not inv_no:
        cands = _DIGIT20_RE.findall(text)
        # 优先取以 2 开头的 20 位数电发票号码（2020 年代起）
        for c in cands:
            if c.startswith(("24", "25", "26", "27", "28", "29", "23", "22")):
                inv_no = c
                break
        if not inv_no and cands:
            inv_no = cands[0]

    date_val = None
    dm = _DATE_RE.search(text)
    if dm:
        y, mo, d = int(dm.group(1)), int(dm.group(2)), int(dm.group(3))
        if 2015 <= y <= 2035 and 1 <= mo <= 12 and 1 <= d <= 31:
            date_val = f"{y:04d}-{mo:02d}-{d:02d}"

    tot_val = None
    tm = _TOT_RE.search(text)
    if tm:
        try:
            tot_val = round(float(tm.group(1).replace(",", "")), 2)
        except ValueError:
            tot_val = None

    return inv_no, date_val, tot_val


def read_ofd_text(path):
    chunks = []
    with zipfile.ZipFile(path) as zf:
        for info in zf.infolist():
            if info.filename.lower().endswith(".xml") and info.file_size < 5 * 1024 * 1024:
                raw = zf.read(info.filename)
                chunks.append(raw.decode("utf-8", errors="ignore"))
    return "\n".join(chunks)


def read_pdf_text(path):
    try:
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument(str(path))
        parts = []
        for i in range(min(2, len(doc))):
            page = doc[i]
            tp = page.get_textpage()
            parts.append(tp.get_text_range())
        return "\n".join(parts)
    except Exception:
        return ""


def read_image_ocr(path):
    try:
        import cv2
        import numpy as np
        from PIL import Image, ImageOps
        from rapidocr_onnxruntime import RapidOCR

        with Image.open(path) as orig:
            img = ImageOps.exif_transpose(orig).convert("RGB")
            img.thumbnail((2000, 2000))
        arr = cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2BGR)
        engine = RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1)
        lines, _ = engine(arr)
        return "\n".join(raw for _, raw, _ in (lines or []))
    except Exception:
        return ""


def inspect_file(path_str, orig_name=""):
    path = Path(path_str)
    ext = path.suffix.lower()
    text = ""
    method = "NONE"

    if ext == ".ofd":
        try:
            text = read_ofd_text(path)
            method = "OFD_XML"
        except Exception:
            text = ""
    elif ext == ".xml":
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
            method = "XML_TEXT"
        except Exception:
            text = ""
    elif ext == ".pdf":
        text = read_pdf_text(path)
        if text.strip():
            method = "PDF_TEXT"
    elif ext in (".png", ".jpg", ".jpeg", ".webp"):
        text = read_image_ocr(path)
        if text.strip():
            method = "IMAGE_OCR"

    inv_no, issue_date, total_amount = extract_from_text(text)

    if not inv_no and orig_name:
        m = _DIGIT20_RE.search(orig_name)
        if m:
            inv_no = m.group(1)
            method = "FILENAME"

    return {
        "invoiceNo": inv_no,
        "isDigital": bool(inv_no and len(inv_no) == 20 and inv_no.isdigit()),
        "issueDate": issue_date,
        "totalAmount": total_amount,
        "method": method,
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "缺少文件路径参数。"}, ensure_ascii=False))
        sys.exit(1)
    orig = sys.argv[2] if len(sys.argv) >= 3 else Path(sys.argv[1]).name
    try:
        print(json.dumps(inspect_file(sys.argv[1], orig), ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": f"读取原件信息失败：{exc}"}, ensure_ascii=False))
        sys.exit(1)
