"""Export payroll 3 legal output sheets into one Excel workbook (.xlsx):
  1. 应付工资条
  2. 员工成本表
  3. 正常工资薪金所得表

CLI: python3 export-payroll-outputs.py <output_xlsx_path>
Reads FinPayrollOutputsResult JSON from stdin.
"""
import json
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

THIN = Side(border_style="thin", color="BFCDDC")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
HEAD_FILL = PatternFill("solid", fgColor="F1F5FA")
SUM_FILL = PatternFill("solid", fgColor="F3F6FA")
FMT_AMT = "#,##0.00"


def build_sheet(wb, title, subtitle, headers, rows, amt_cols):
    ws = wb.create_sheet(title=title)
    ncols = len(headers)
    font_title = Font(name="Microsoft YaHei", size=13, bold=True, color="1E3A5F")
    font_sub = Font(name="Microsoft YaHei", size=10, color="475569")
    font_head = Font(name="Microsoft YaHei", size=10, bold=True, color="1E3A5F")
    font_body = Font(name="Microsoft YaHei", size=10, color="1F2937")
    font_bold = Font(name="Microsoft YaHei", size=10, bold=True, color="1E3A5F")

    align_c = Alignment(horizontal="center", vertical="center")
    align_l = Alignment(horizontal="left", vertical="center")
    align_r = Alignment(horizontal="right", vertical="center")

    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=ncols)
    c1 = ws.cell(row=1, column=1, value=title)
    c1.font = font_title
    c1.alignment = align_c
    ws.row_dimensions[1].height = 26

    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=ncols)
    c2 = ws.cell(row=2, column=1, value=subtitle)
    c2.font = font_sub
    c2.alignment = align_l
    ws.row_dimensions[2].height = 20

    ws.row_dimensions[3].height = 23
    for ci, h in enumerate(headers, start=1):
        cell = ws.cell(row=3, column=ci, value=h)
        cell.font = font_head
        cell.fill = HEAD_FILL
        cell.alignment = align_c
        cell.border = BOX

    totals = {ci: 0.0 for ci in amt_cols}
    r_idx = 3
    for row in rows:
        r_idx += 1
        ws.row_dimensions[r_idx].height = 20
        for ci, val in enumerate(row, start=1):
            cell = ws.cell(row=r_idx, column=ci, value=val)
            cell.font = font_body
            cell.border = BOX
            if ci in amt_cols:
                fv = round(float(val or 0), 2)
                cell.value = fv
                cell.number_format = FMT_AMT
                cell.alignment = align_r
                totals[ci] += fv
            else:
                cell.alignment = align_c

    r_idx += 1
    ws.row_dimensions[r_idx].height = 21
    for ci in range(1, ncols + 1):
        cell = ws.cell(row=r_idx, column=ci)
        cell.font = font_bold
        cell.fill = SUM_FILL
        cell.border = BOX
        if ci == 1:
            cell.value = "合计"
            cell.alignment = align_c
        elif ci in amt_cols:
            cell.value = round(totals[ci], 2)
            cell.number_format = FMT_AMT
            cell.alignment = align_r
        else:
            cell.value = ""
            cell.alignment = align_c

    for ci in range(1, ncols + 1):
        ws.column_dimensions[get_column_letter(ci)].width = 14 if ci in amt_cols else 13
    ws.freeze_panes = "A4"


def export_payroll(data, out_path):
    wb = Workbook()
    wb.remove(wb.active)
    period = data.get("period", "")
    company = data.get("companyName", "")
    sub = f"核算主体：{company}    所属期间：{period}"

    build_sheet(
        wb,
        "应付工资条",
        sub,
        ["工号", "姓名", "应发工资", "养老个人", "医疗个人", "失业个人", "公积金个人", "代扣个税", "实发工资"],
        [
            [
                r.get("empNo", ""), r.get("empName", ""), r.get("grossAmount", 0),
                r.get("pensionPersonal", 0), r.get("medicalPersonal", 0), r.get("unemployPersonal", 0),
                r.get("fundPersonal", 0), r.get("iitAmount", 0), r.get("netPaidAmount", 0),
            ]
            for r in (data.get("payslips") or [])
        ],
        {3, 4, 5, 6, 7, 8, 9},
    )

    build_sheet(
        wb,
        "员工成本表",
        sub,
        ["工号", "姓名", "应发工资", "单位社保", "单位公积金", "公司人工总成本"],
        [
            [
                r.get("empNo", ""), r.get("empName", ""), r.get("grossAmount", 0),
                r.get("socialUnitAmount", 0), r.get("fundUnitAmount", 0), r.get("empTotalCost", 0),
            ]
            for r in (data.get("costSheet") or [])
        ],
        {3, 4, 5, 6},
    )

    build_sheet(
        wb,
        "正常工资薪金所得表",
        sub,
        ["工号", "姓名", "税款所属期", "本期收入", "基本养老保险费", "基本医疗保险费", "失业保险费", "住房公积金", "本期应扣缴税额"],
        [
            [
                r.get("empNo", ""), r.get("empName", ""), r.get("taxPeriod", period),
                r.get("incomeAmount", 0), r.get("pensionPersonal", 0), r.get("medicalPersonal", 0),
                r.get("unemployPersonal", 0), r.get("fundPersonal", 0), r.get("iitAmount", 0),
            ]
            for r in (data.get("iitSheet") or [])
        ],
        {4, 5, 6, 7, 8, 9},
    )

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    wb.save(out_path)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "缺少导出文件路径参数。"}, ensure_ascii=False))
        sys.exit(1)
    try:
        payload = json.loads(sys.stdin.read())
        export_payroll(payload, sys.argv[1])
        print(json.dumps({"ok": True, "path": sys.argv[1]}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": f"导出薪酬成果工作簿失败：{exc}"}, ensure_ascii=False))
        sys.exit(1)
