"""Read a domestic invoice image using local PaddleOCR models shipped by RapidOCR."""
import json
import re
import sys
import unicodedata

import cv2
import numpy as np
from PIL import Image, ImageOps
from rapidocr_onnxruntime import RapidOCR


def candidates(lines, width, height):
    tokens = []
    for corners, raw, confidence in lines:
        xs, ys = zip(*corners)
        text = re.sub(r"\s+", "", unicodedata.normalize("NFKC", raw))
        tokens.append((text, float(confidence), min(xs), min(ys), max(xs), max(ys)))
    found = {}
    for label, score, left, top, right, bottom in tokens:
        match = re.search(r"(?:发票号码|發票號碼|票据号码|发票号)(?:\(No\.\))?[:：]?", label, re.I)
        if not match:
            continue
        h = max(1, bottom - top)
        values = []
        tail = label[match.end():]
        if tail:
            values.append((tail, score, left, top, right, bottom))
        else:
            for t in tokens:
                s, conf, x, y, x2, y2 = t
                same_line = abs((y + y2 - top - bottom) / 2) <= h * 0.65 and right - h <= x <= right + h * 15
                next_line = bottom - h * 0.15 <= y <= bottom + h and left - h <= x <= right
                if same_line or next_line:
                    if not re.fullmatch(r"(?:[0-9]{8}|[0-9]{20})",s):
                        continue
                    # Do not cross a different field label on the same line.
                    if same_line and any(right <= a[2] < x and abs((a[3]+a[5]-top-bottom)/2) < h and re.search(r"[\u4e00-\u9fff]",a[0]) for a in tokens):
                        continue
                    values.append((s, conf, x, y, x2, y2))
        for digits, conf, x, y, x2, y2 in values:
            if not re.fullmatch(r"(?:[0-9]{8}|[0-9]{20})", digits):
                continue
            quality = min(score, conf)
            if digits not in found or quality > found[digits]["score"]:
                found[digits] = {"number": digits, "score": round(quality, 4),
                                 "box": [float(x / width), float(y / height), float((x2-x)/width), float((y2-y)/height)]}
    return list(found.values())


def main(path):
    with Image.open(path) as original:
        if original.width * original.height > 32_000_000:
            return {"candidates": [], "message": "图片过大，请裁切票面后重试或手填号码"}
        img = ImageOps.exif_transpose(original).convert("RGB")
        img.thumbnail((2200, 2200))
    image = cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2BGR)
    engine = RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1)
    lines, _ = engine(image)
    options = candidates(lines or [], img.width, img.height)
    return {"candidates": options, "automatic": len(options) == 1 and options[0]["score"] >= 0.94}


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1]), ensure_ascii=False))
