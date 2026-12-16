"""Read only customer-provided data. Never calculate a missing order from the file name."""
import datetime as dt
import json
import re
import sys
from contextlib import closing
from decimal import Decimal
from zipfile import ZipFile


def text(v):
    return '' if v is None else str(v).strip()


def date(v):
    if isinstance(v, dt.datetime):
        return v.date().isoformat()
    for fmt in ('%Y-%m-%d', '%d/%m/%Y', '%Y/%m/%d'):
        try:
            return dt.datetime.strptime(text(v), fmt).date().isoformat()
        except ValueError:
            pass
    return ''


def line(po, style, qty, price, due, color='', size='', name='', article=''):
    q, p = Decimal(text(qty)), Decimal(text(price))
    if not text(po) or not text(style) or q != int(q) or not 0 < q <= 10000000 or not 0 < p < 10000000:
        raise ValueError('incomplete detail')
    return dict(poNo=text(po), style=text(style), qty=int(q), price=float(p), date=date(due),
                color=text(color), size=text(size), styleName=text(name), article=text(article))


def validate(lines, qty, amount):
    if not lines or sum(r['qty'] for r in lines) != Decimal(str(qty)):
        raise ValueError('quantity mismatch')
    total = sum(r['qty'] * Decimal(str(r['price'])) for r in lines)
    if abs(total - Decimal(str(amount))) > Decimal('0.01'):
        raise ValueError('amount mismatch')


def excel(path):
    import openpyxl
    with ZipFile(path) as z:
        if len(z.infolist()) > 3000 or sum(f.file_size for f in z.infolist()) > 80*1024*1024:
            raise ValueError('size')
    with closing(openpyxl.load_workbook(path, read_only=True, data_only=True, keep_links=False)) as wb:
        hits = []
        for sheet in wb.worksheets[:15]:
            if sheet.sheet_state != 'visible':
                continue
            rows = list(sheet.iter_rows(max_col=32, max_row=5001, values_only=True))
            for i, row in enumerate(rows[:45]):
                h = [re.sub(r'\s+', ' ', text(v).upper()) for v in row]
                hdr = ' '.join(text(v).upper() for r in rows[:i] for v in r if v)
                if 'STYLE #' in h and 'PO' in h and 'QUANTITY' in h and 'RIACHUELO' in hdr:
                    cols = ['PO', 'STYLE #', 'QUANTITY', 'UNIT PRICE', 'DATE', '', '', 'DESCRIPTION OF THE GOODS', '']
                    sub = [text(v).upper() for v in rows[i+1]]
                    indexes = [sub.index(k) if k == 'DATE' else h.index(k) if k else None for k in cols]
                    start, amt, tag = i+2, h.index('TTL AMOUNT'), 'TOTALS'
                    customer = 'RIACHUELO'
                    route = 'DIRECT' if 'EXPORTER: NANJING DATEX' in hdr else ''
                    currency = 'USD' if 'USD' in sub[h.index('UNIT PRICE')] else ''
                elif 'STYLE CODE' in h and 'PO NAME' in h and 'BDS TRADE' in hdr:
                    indexes = [h.index('PO NAME'), h.index('STYLE CODE'), next(j for j,k in enumerate(h) if k.startswith('QTY')),
                               h.index('PRICE'), h.index('DELIVERY DATE'), h.index('COLOR CODE'), h.index('SIZE'),
                               h.index('DESCRIPTION') if 'DESCRIPTION' in h else h.index('STYLE NAME'),
                               h.index('ARTICLE CODE') if 'ARTICLE CODE' in h else None]
                    start, amt, tag = i+1, next(j for j,k in enumerate(h) if k.startswith('AMOUNT')), 'TOTAL ORDER'
                    customer = 'BDS'
                    party = ' '.join(' '.join(text(v).upper() for v in r if v) for r in rows[:i]
                                     if re.search(r'ISSUED TO|NAME OF BENEFICIARY',text(r[0]),re.I))
                    fw, dx = 'FEIWU' in party, 'DATEX' in party
                    route = 'FEIWU' if fw and not dx else 'DIRECT' if dx and not fw else ''
                    currency = 'USD' if 'USD' in h[amt] or (route == 'FEIWU' and 'EUR' not in h[amt]) else ''
                elif '晋江必迪斯' in hdr and '款号' in h and '尺码' in h:
                    indexes = [next(j for j,k in enumerate(h) if k in ('定单号','订单号')),h.index('款号'),h.index('数量'),
                               next(j for j,k in enumerate(h) if '含税单价' in k),next(j for j,k in enumerate(h) if '交货期' in k),
                               h.index('颜色'), h.index('尺码'), h.index('款名'), None]
                    start, amt, tag = i+1, next(j for j,k in enumerate(h) if '总金额' in k), '总计'
                    customer,route,currency = 'BDS','JINJIANG','CNY' if '人民币' in h[amt] else ''
                else:
                    continue
                lines = []
                for r in rows[start:]:
                    if any(text(v).upper()==tag for v in r):
                        validate(lines,r[indexes[2]],r[amt])
                        break
                    if not any(text(v) for v in r):
                        continue
                    args = [r[j] if j is not None else '' for j in indexes]
                    # REPLAY 的款号由款式和不含色号的货号组成，保留前导零。
                    suffix = text(args[8] or (args[7] if route=='JINJIANG' else '')).split('.')[0]
                    if re.fullmatch(r'[A-Z]\w+\.\d{3}',text(args[1])) and re.fullmatch(r'[A-Z0-9]{5}',suffix):
                        args[1] = text(args[1])+suffix
                    lines.append(line(*args))
                else:
                    raise ValueError('no confirmed totals')
                hits.append(dict(customer=customer,route=route,currency=currency,lines=lines))
                break
        if len(hits)!=1:
            raise ValueError('format')
        return hits[0]


def pdf(path):
    import pypdfium2 as pdfium
    with closing(pdfium.PdfDocument(path)) as doc:
        if len(doc)>16:
            raise ValueError('pages')
        pages = []
        for i in range(len(doc)):
            with closing(doc[i]) as page, closing(page.get_textpage()) as tp:
                if tp.count_chars()>50000:
                    raise ValueError('size')
                pages.append(tp.get_text_bounded().replace('\r',''))
    head=pages[0]
    if 'JIANGSU OVERSEAS FAR EAST' not in head or 'PURCHASE ORDER NUMBER' not in head:
        raise ValueError('supplier')
    renner = 'ITEM RENNER' in head or 'Lojas Renner' in head
    if not renner and 'SKU CHILD ITEM REFERENCE' not in head:
        raise ValueError('format')
    po=re.search(r'(?m)^\s*(\d{6,12})\s*$',head)[1]
    lines=[]
    num=lambda s:s.replace('.','').replace(',','.')
    if renner:
        due,amount,qty=re.search(r'(\d\d/\d\d/\d{4})\s+FOB\s+-\s+([\d.,]+)\s+([\d.]+)\s*/',head).groups()
        pattern=r'^\d{7,}\s+(\S+)\s+\S+\s+\S+\s+(.+?)\s+([\d.]+)\s+([\d.,]+)\s+[\d.,]+\s+(\S+)\s+\S+$'
    else:
        dates=re.findall(r'(?m)^(\d\d/\d\d/\d{4})$',head)
        due=dates[1] if len(dates)==2 else ''
        qty=re.search(r'(?m)^(\d{1,3}(?:\.\d{3})+|\d+)$',head[head.index('TOTAL COST'):])[1]
        amount=re.search(r'(?m)^([\d.]+,\d\d)$',head)[1]
        pattern=r'^\d{7,}\s+-\s+(\S+)\s+\S+\s+(.+?)\s+(\S+)\s+([\d.]+)\s+([\d.,]+)\s+[\d.,]+$'
    for page in pages:
        for row in page.splitlines():
            m=re.match(pattern,row.strip())
            if m:
                if renner:
                    size,color,q,p,style=m.groups()
                else:
                    style,color,size,q,p=m.groups()
                lines.append(line(po,style,num(q),num(p),due,color,size))
    validate(lines,num(qty),num(amount))
    return dict(customer='RENNER' if renner else 'FASHION',route='HAIQI',currency='USD',lines=lines)


if __name__=='__main__':
    try:
        path=sys.argv[1]
        result=pdf(path) if path.lower().endswith('.pdf') else excel(path)
    except Exception:
        result={'error':'无法核对原件的格式、件数或金额。请检查原件，Excel 可改用手动选列。'}
    print(json.dumps(result,ensure_ascii=False))
