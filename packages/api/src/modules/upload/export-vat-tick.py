"""Export the 22-column (A-V) VAT deduction tick workbook (.xlsx) named 'sheet1'.

CLI: python3 export-vat-tick.py <output_xlsx_path>
Reads JSON array of invoice row dicts from stdin.
"""
import json
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

HEADERS = [
    "序号", "是否勾选*", "数电发票号码", "发票代码", "发票号码", "开票日期*",
    "金额*", "票面税额*", "有效抵扣税额*", "购买方识别号*", "销售方纳税人名称",
    "销售方纳税人识别号", "发票来源", "票种*", "发票状态", "红字锁定标志",
    "转内销证明编号", "业务类型", "勾选时间", "发票风险等级", "风险状态", "差额扣除标识",
]

THIN = Side(border_style="thin", color="BFCDDC")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
HEAD_FILL = PatternFill("solid", fgColor="F1F5FA")
YES_FILL = PatternFill("solid", fgColor="EFF8F5")

TEXT_COLS = {3, 4, 5, 6, 10, 12}
AMT_COLS = {7, 8, 9}


def write_vat_tick(rows, out_path):
    wb = Workbook()
    ws = wb.active
    ws.title = "sheet1"

    font_head = Font(name="Microsoft YaHei", size=10, bold=True, color="1E3A5F")
    font_body = Font(name="Microsoft YaHei", size=10, color="1F2937")
    align_c = Alignment(horizontal="center", vertical="center")
    align_l = Alignment(horizontal="left", vertical="center")
    align_r = Alignment(horizontal="right", vertical="center")

    ws.row_dimensions[1].height = 24
    for col_idx, name in enumerate(HEADERS, start=1):
        cell = ws.cell(row=1, column=col_idx, value=name)
        cell.font = font_head
        cell.fill = HEAD_FILL
        cell.alignment = align_c
        cell.border = BOX

    for i, r in enumerate(rows, start=1):
        excel_row = i + 1
        ws.row_dimensions[excel_row].height = 20
        tick_str = "是" if r.get("tickFlag") else "否"
        values = [
            i,
            tick_str,
            str(r.get("digitalNo") or ""),
            str(r.get("invoiceCode") or ""),
            str(r.get("paperNo") or ""),
            str(r.get("issueDate") or ""),
            float(r.get("amount") or 0),
            float(r.get("taxAmount") or 0),
            float(r.get("effectiveTaxAmount") or 0),
            str(r.get("buyerTaxNo") or ""),
            str(r.get("sellerName") or ""),
            str(r.get("sellerTaxNo") or ""),
            str(r.get("source") or "电子发票服务平台"),
            str(r.get("invoiceType") or "数电发票（增值税专用发票）"),
            str(r.get("invoiceStatus") or "正常"),
            str(r.get("redLockFlag") or "否"),
            str(r.get("domesticProofNo") or ""),
            str(r.get("bizType") or ""),
            str(r.get("tickTime") or ""),
            str(r.get("riskLevel") or "正常"),
            str(r.get("riskStatus") or "无风险"),
            str(r.get("diffDeductFlag") or "否"),
        ]
        for col_idx, val in enumerate(values, start=1):
            cell = ws.cell(row=excel_row, column=col_idx, value=val)
            cell.font = font_body
            cell.border = BOX
            if tick_str == "是" and col_idx == 2:
                cell.fill = YES_FILL
            if col_idx in TEXT_COLS:
                cell.number_format = "@"
                cell.alignment = align_c
            elif col_idx in AMT_COLS:
                cell.number_format = "#,##0.00"
                cell.alignment = align_r
            elif col_idx in (1, 2, 15, 16, 20, 21, 22):
                cell.alignment = align_c
            else:
                cell.alignment = align_l

    widths = [7, 11, 24, 14, 12, 13, 13, 13, 14, 22, 26, 22, 18, 24, 10, 13, 15, 12, 19, 13, 11, 13]
    for col_idx, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(col_idx)].width = w

    ws.freeze_panes = "A2"
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    wb.save(out_path)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "缺少导出文件路径参数。"}, ensure_ascii=False))
        sys.exit(1)
    try:
        rows = json.loads(sys.stdin.read())
        write_vat_tick(rows, sys.argv[1])
        print(json.dumps({"ok": True, "count": len(rows)}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": f"导出 22 列勾选表失败：{exc}"}, ensure_ascii=False))
        sys.exit(1)
