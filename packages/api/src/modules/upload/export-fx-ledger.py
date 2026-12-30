"""Export a 14-column (A-N) multi-currency foreign-exchange sub-ledger workbook (.xlsx).

CLI: python3 export-fx-ledger.py <output_xlsx_path>
Reads FxLedgerData JSON from stdin.
"""
import json
import re
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter


THIN = Side(border_style="thin", color="BFCDDC")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
HEAD_FILL = PatternFill("solid", fgColor="F1F5FA")
OPEN_FILL = PatternFill("solid", fgColor="FCFBF7")
SUM_FILL = PatternFill("solid", fgColor="F3F6FA")

FMT_AMT = "#,##0.00"
FMT_RATE = "0.0000"


def num_or_none(val, allow_zero=False):
    if val is None:
        return None
    v = float(val)
    if v == 0 and not allow_zero:
        return None
    return v


def sanitize_sheet_name(name):
    cleaned = re.sub(r"[\[\]:*?/\\]", " ", str(name or "")).strip()
    return (cleaned or "外币明细账")[:31]


def write_fx_ledger(data, out_path):
    wb = Workbook()
    ws = wb.active
    top_title = data.get("topTitle") or "外币明细分类账"
    ws.title = sanitize_sheet_name(top_title)

    font_title = Font(name="Microsoft YaHei", size=14, bold=True, color="1E3A5F")
    font_sub = Font(name="Microsoft YaHei", size=10, color="334155")
    font_head = Font(name="Microsoft YaHei", size=10, bold=True, color="1E3A5F")
    font_body = Font(name="Microsoft YaHei", size=10, color="1F2937")
    font_bold = Font(name="Microsoft YaHei", size=10, bold=True, color="1E3A5F")

    align_c = Alignment(horizontal="center", vertical="center", wrap_text=True)
    align_l = Alignment(horizontal="left", vertical="center", wrap_text=True)
    align_r = Alignment(horizontal="right", vertical="center")

    # Row 1: Top title (A1:N1)
    ws.merge_cells("A1:N1")
    c1 = ws["A1"]
    c1.value = top_title
    c1.font = font_title
    c1.alignment = align_c
    ws.row_dimensions[1].height = 28

    # Row 2: Subtitle (A2:N2)
    ws.merge_cells("A2:N2")
    c2 = ws["A2"]
    c2.value = (
        f"外币单位： {data.get('currencyUnit', '外币')},"
        f"({data.get('subCode', '')}){data.get('subName', '')}_明细分类账"
    )
    c2.font = font_sub
    c2.alignment = align_l
    ws.row_dimensions[2].height = 20

    # Rows 3-4: 14-column A-N merged headers
    merges = [
        "A3:B3", "C3:C4", "D3:D4",
        "E3:G3", "H3:J3", "K3:N3",
    ]
    for rng in merges:
        ws.merge_cells(rng)

    ws["A3"] = data.get("yearLabel", "")
    ws["A4"] = "月"
    ws["B4"] = "日"
    ws["C3"] = "凭证号"
    ws["D3"] = "摘　要"
    ws["E3"] = "借　方"
    ws["E4"] = "外币金额"
    ws["F4"] = "汇　率"
    ws["G4"] = "金　额"
    ws["H3"] = "贷　方"
    ws["H4"] = "外币金额"
    ws["I4"] = "汇　率"
    ws["J4"] = "金　额"
    ws["K3"] = "结　余"
    ws["K4"] = "外币金额"
    ws["L4"] = "汇　率"
    ws["M4"] = ""
    ws["N4"] = "金　额"

    for r in (3, 4):
        ws.row_dimensions[r].height = 22
        for col in range(1, 15):
            cell = ws.cell(row=r, column=col)
            cell.font = font_head
            cell.fill = HEAD_FILL
            cell.alignment = align_c
            cell.border = BOX

    def apply_row_style(row_idx, fill=None, bold=False, text_abc=False):
        ws.row_dimensions[row_idx].height = 20
        fnt = font_bold if bold else font_body
        for col in range(1, 15):
            cell = ws.cell(row=row_idx, column=col)
            cell.font = fnt
            cell.border = BOX
            if fill is not None:
                cell.fill = fill
            if col in (1, 2, 3, 13):
                cell.alignment = align_c
            elif col == 4:
                cell.alignment = align_l
            else:
                cell.alignment = align_r
            if text_abc and col in (1, 2, 3):
                cell.number_format = "@"
            elif col in (5, 7, 8, 10, 11, 14):
                cell.number_format = FMT_AMT
            elif col in (6, 9, 12):
                cell.number_format = FMT_RATE

    # Row 5: Opening balance (上年结转 / 期初结转 / 期初余额)
    opening = data.get("opening") or {}
    r_idx = 5
    ws.cell(row=r_idx, column=4, value=data.get("openingLabel") or "上年结转")
    open_dir = opening.get("dir", "平")
    ws.cell(row=r_idx, column=11, value=num_or_none(opening.get("orig")))
    ws.cell(row=r_idx, column=12, value=num_or_none(opening.get("rate")))
    ws.cell(row=r_idx, column=13, value=open_dir)
    ws.cell(row=r_idx, column=14, value=float(opening.get("amount", 0.0)))
    apply_row_style(r_idx, fill=OPEN_FILL, bold=False)

    # Detail rows grouped by month (or fallback single group)
    groups = data.get("monthGroups") or [
        {
            "rows": data.get("rows") or [],
            "periodSummary": data.get("periodSummary") or {},
            "ytdSummary": data.get("ytdSummary") or {},
        }
    ]
    for grp in groups:
        for row in grp.get("rows") or []:
            r_idx += 1
            b_dir = row.get("balanceDir", "平")
            ws.cell(row=r_idx, column=1, value=str(row.get("month", "")))
            ws.cell(row=r_idx, column=2, value=str(row.get("day", "")))
            ws.cell(row=r_idx, column=3, value=str(row.get("voucherNo", "")))
            ws.cell(row=r_idx, column=4, value=row.get("summary", ""))
            ws.cell(row=r_idx, column=5, value=num_or_none(row.get("debitOrig")))
            ws.cell(row=r_idx, column=6, value=num_or_none(row.get("debitRate")))
            ws.cell(row=r_idx, column=7, value=num_or_none(row.get("debitAmount")))
            ws.cell(row=r_idx, column=8, value=num_or_none(row.get("creditOrig")))
            ws.cell(row=r_idx, column=9, value=num_or_none(row.get("creditRate")))
            ws.cell(row=r_idx, column=10, value=num_or_none(row.get("creditAmount")))
            if b_dir != "平":
                ws.cell(row=r_idx, column=11, value=num_or_none(row.get("balanceOrig")))
                ws.cell(row=r_idx, column=12, value=num_or_none(row.get("balanceRate")))
                ws.cell(row=r_idx, column=14, value=num_or_none(row.get("balanceAmount")))
            ws.cell(row=r_idx, column=13, value=b_dir)
            apply_row_style(r_idx, fill=None, bold=False, text_abc=True)

        # Period summary (本期合计) & YTD summary (本年累计)
        for label, key in (("本期合计", "periodSummary"), ("本年累计", "ytdSummary")):
            summary = grp.get(key) or {}
            r_idx += 1
            ws.cell(row=r_idx, column=4, value=label)
            ws.cell(row=r_idx, column=5, value=num_or_none(summary.get("debitOrig")))
            ws.cell(row=r_idx, column=6, value=num_or_none(summary.get("debitRate")))
            ws.cell(row=r_idx, column=7, value=num_or_none(summary.get("debitAmount")))
            ws.cell(row=r_idx, column=8, value=num_or_none(summary.get("creditOrig")))
            ws.cell(row=r_idx, column=9, value=num_or_none(summary.get("creditRate")))
            ws.cell(row=r_idx, column=10, value=num_or_none(summary.get("creditAmount")))
            apply_row_style(r_idx, fill=SUM_FILL, bold=True)

    # Footer row (A{last}:N{last})
    r_idx += 1
    ws.merge_cells(f"A{r_idx}:N{r_idx}")
    foot = ws.cell(row=r_idx, column=1, value=f"核算单位：{data.get('companyName', '')},第 1/1 页")
    foot.font = font_sub
    foot.alignment = align_l
    ws.row_dimensions[r_idx].height = 20

    # Column widths A-N
    widths = [5, 5, 11, 28, 14, 10, 14, 14, 10, 14, 14, 10, 6, 14]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w

    ws.freeze_panes = "A5"
    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    wb.save(out_path)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "缺少导出文件路径参数。"}, ensure_ascii=False))
        sys.exit(1)
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw)
        write_fx_ledger(payload, sys.argv[1])
        print(json.dumps({"ok": True, "path": sys.argv[1]}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": f"导出复币明细账失败：{exc}"}, ensure_ascii=False))
        sys.exit(1)
