import unicodedata
from contextlib import closing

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
        raise ValueError("单页文字过多，请按票面拆分后上传。")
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


def document_pages(path, max_pages=12, confidence_threshold=0.70, mark_uncertain=False):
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
            if confidence < confidence_threshold:
                if not mark_uncertain:
                    continue
                text = "�" + text + "�"
            xs, ys = zip(*corners)
            tokens.append((min(xs), min(ys), max(xs), max(ys), unicodedata.normalize("NFKC", text).strip()))
        return tokens

    if path.suffix.lower() == ".pdf":
        import pypdfium2 as pdfium

        with closing(pdfium.PdfDocument(str(path))) as doc:
            if len(doc) > max_pages:
                raise ValueError("请按单张票面拆分后上传。")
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
                raise ValueError("图片过大，请裁切票面后重试。")
            pages = [group(ocr(ImageOps.exif_transpose(image)))]
    return pages
