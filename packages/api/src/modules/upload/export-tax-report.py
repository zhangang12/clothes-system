"""Export the 6-sheet Tax Bureau financial report workbook (.xlsx)
for 一般企业_已执行 (New Financial/Revenue/Lease Standards).

Preserves exact sheet order, hidden identifier sheet '一般企业_已执行',
ROUND formulas, header cross-sheet links, C30 continuous profit, and notes K3 marker.

CLI: python3 export-tax-report.py <output_xlsx_path>
Reads FinFinancialReportResult JSON from stdin.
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
SUM_FILL = PatternFill("solid", fgColor="F5F8FC")
FMT_AMT = "#,##0.00"


def style_cell(cell, bold=False, fill=None, align="left", fmt=None, border=True, size=10, color="1F2937"):
    cell.font = Font(name="Microsoft YaHei", size=size, bold=bold, color=color)
    if fill is not None:
        cell.fill = fill
    cell.alignment = Alignment(horizontal=align, vertical="center", wrap_text=True)
    if fmt:
        cell.number_format = fmt
    if border:
        cell.border = BOX


def build_tax_report(data, out_path):
    wb = Workbook()
    wb.remove(wb.active)

    tax_no = str(data.get("taxNo") or "")
    company = str(data.get("companyName") or "")
    from_date = str(data.get("fromDate") or "")
    to_date = str(data.get("toDate") or "")
    bs = data["bs"]
    pl = data["pl"]
    cf = data["cf"]

    # 1. 资产负债表 (B1:I46)
    s1 = wb.create_sheet("资产负债表")
    s1.merge_cells("B1:I1")
    s1["B1"] = "资产负债表（适用已执行新金融准则、新收入准则和新租赁准则的一般企业）"
    style_cell(s1["B1"], bold=True, align="center", size=12, color="1E3A5F", border=False)
    s1["I2"] = "会企01表   单位：元"
    style_cell(s1["I2"], align="right", size=9, border=False)

    for rng in ("B3:C3", "D3:E3", "F3:G3", "H3:I3", "B4:C4", "D4:E4", "F4:G4", "H4:I4"):
        s1.merge_cells(rng)
    s1["B3"], s1["D3"], s1["F3"], s1["H3"] = "纳税人识别号", tax_no, "纳税人名称", company
    s1["B4"], s1["D4"], s1["F4"], s1["H4"] = "所属期起", from_date, "所属期止", to_date
    for ref in ("B3", "F3", "B4", "F4"):
        style_cell(s1[ref], bold=True, fill=HEAD_FILL, align="center")
    for ref in ("D3", "H3", "D4", "H4"):
        style_cell(s1[ref], align="left", fmt="@")

    for ci, lbl in ((2, "资产"), (3, "行次"), (4, "期末余额"), (5, "上年年末余额"),
                    (6, "负债和所有者权益（或股东权益）"), (7, "行次"), (8, "期末余额"), (9, "上年年末余额")):
        c = s1.cell(row=5, column=ci, value=lbl)
        style_cell(c, bold=True, fill=HEAD_FILL, align="center", color="1E3A5F")
    s1.cell(row=6, column=2, value="流动资产：")
    s1.cell(row=6, column=6, value="流动负债：")
    style_cell(s1["B6"], bold=True)
    style_cell(s1["F6"], bold=True)

    left_cur = [
        (7, "货币资金", 1, bs["cash"]), (8, "交易性金融资产", 2, [0, 0]), (9, "衍生金融资产", 3, [0, 0]),
        (10, "应收票据", 4, [0, 0]), (11, "应收账款", 5, bs["ar"]), (12, "应收款项融资", 6, [0, 0]),
        (13, "预付款项", 7, bs["prepay"]), (14, "其他应收款", 8, bs["otherAr"]), (15, "存货", 9, bs["inv"]),
        (16, "合同资产", 10, [0, 0]), (17, "持有待售资产", 11, [0, 0]), (18, "一年内到期的非流动资产", 12, [0, 0]),
        (19, "其他流动资产", 13, [0, 0]),
    ]
    right_cur = [
        (7, "短期借款", 35, bs["shortLoan"]), (8, "交易性金融负债", 36, [0, 0]), (9, "衍生金融负债", 37, [0, 0]),
        (10, "应付票据", 38, [0, 0]), (11, "应付账款", 39, bs["ap"]), (12, "预收款项", 40, [0, 0]),
        (13, "合同负债", 41, [0, 0]), (14, "应付职工薪酬", 42, bs["payroll"]), (15, "应交税费", 43, bs["taxPay"]),
        (16, "其他应付款", 44, bs["otherAp"]), (17, "持有待售负债", 45, [0, 0]),
        (18, "一年内到期的非流动负债", 46, [0, 0]), (19, "其他流动负债", 47, [0, 0]),
    ]
    for r, lbl, no, vals in left_cur:
        style_cell(s1.cell(r, 2, lbl))
        style_cell(s1.cell(r, 3, str(no)), align="center")
        style_cell(s1.cell(r, 4, float(vals[0])), align="right", fmt=FMT_AMT)
        style_cell(s1.cell(r, 5, float(vals[1])), align="right", fmt=FMT_AMT)
    for r, lbl, no, vals in right_cur:
        style_cell(s1.cell(r, 6, lbl))
        style_cell(s1.cell(r, 7, str(no)), align="center")
        style_cell(s1.cell(r, 8, float(vals[0])), align="right", fmt=FMT_AMT)
        style_cell(s1.cell(r, 9, float(vals[1])), align="right", fmt=FMT_AMT)

    s1.cell(20, 2, "流动资产合计")
    s1.cell(20, 3, "14")
    s1.cell(20, 4, "=ROUND(SUM(D7:D19),2)")
    s1.cell(20, 5, "=ROUND(SUM(E7:E19),2)")
    s1.cell(20, 6, "流动负债合计")
    s1.cell(20, 7, "48")
    s1.cell(20, 8, "=ROUND(SUM(H7:H19),2)")
    s1.cell(20, 9, "=ROUND(SUM(I7:I19),2)")
    for ci in range(2, 10):
        style_cell(s1.cell(20, ci), bold=True, fill=SUM_FILL, align="center" if ci in (3, 7) else ("right" if ci in (4, 5, 8, 9) else "left"), fmt=FMT_AMT if ci in (4, 5, 8, 9) else None)

    style_cell(s1.cell(21, 2, "非流动资产："), bold=True)
    style_cell(s1.cell(21, 6, "非流动负债："), bold=True)
    left_non = [(22, "债权投资", 15), (23, "其他债权投资", 16), (24, "长期应收款", 17), (25, "长期股权投资", 18), (26, "其他权益工具投资", 19), (27, "其他非流动金融资产", 20), (28, "投资性房地产", 21), (29, "固定资产", 22), (30, "在建工程", 23), (31, "生产性生物资产", 24), (32, "油气资产", 25), (33, "使用权资产", 26), (34, "无形资产", 27), (35, "开发支出", 28), (36, "商誉", 29), (37, "长期待摊费用", 30), (38, "递延所得税资产", 31), (39, "其他非流动资产", 32)]
    for r, lbl, no in left_non:
        style_cell(s1.cell(r, 2, lbl))
        style_cell(s1.cell(r, 3, str(no)), align="center")
        style_cell(s1.cell(r, 4, 0.0), align="right", fmt=FMT_AMT)
        style_cell(s1.cell(r, 5, 0.0), align="right", fmt=FMT_AMT)

    right_non = [(22, "长期借款", 49), (23, "应付债券", 50), (24, "  其中：优先股", 51), (25, "        永续债", 52), (26, "租赁负债", 53), (27, "长期应付款", 54), (28, "预计负债", 55), (29, "递延收益", 56), (30, "递延所得税负债", 57), (31, "其他非流动负债", 58)]
    for r, lbl, no in right_non:
        style_cell(s1.cell(r, 6, lbl))
        style_cell(s1.cell(r, 7, str(no)), align="center")
        style_cell(s1.cell(r, 8, 0.0), align="right", fmt=FMT_AMT)
        style_cell(s1.cell(r, 9, 0.0), align="right", fmt=FMT_AMT)

    style_cell(s1.cell(32, 6, "非流动负债合计"), bold=True, fill=SUM_FILL)
    style_cell(s1.cell(32, 7, "59"), bold=True, fill=SUM_FILL, align="center")
    style_cell(s1.cell(32, 8, "=ROUND(H22+H23+H26+H27+H28+H29+H30+H31,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s1.cell(32, 9, "=ROUND(I22+I23+I26+I27+I28+I29+I30+I31,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)

    style_cell(s1.cell(33, 6, "负债合计"), bold=True, fill=SUM_FILL)
    style_cell(s1.cell(33, 7, "60"), bold=True, fill=SUM_FILL, align="center")
    style_cell(s1.cell(33, 8, "=ROUND(H20+H32,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s1.cell(33, 9, "=ROUND(I20+I32,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)

    style_cell(s1.cell(34, 6, "所有者权益（或股东权益）："), bold=True)
    eq_rows = [(35, "实收资本（或股本）", 61, bs["capital"]), (36, "其他权益工具", 62, [0, 0]), (37, "  其中：优先股", 63, [0, 0]), (38, "        永续债", 64, [0, 0]), (39, "资本公积", 65, [0, 0]), (40, "减：库存股", 66, [0, 0]), (41, "其他综合收益", 67, [0, 0]), (42, "专项储备", 68, [0, 0]), (43, "盈余公积", 69, [0, 0]), (44, "未分配利润", 70, bs["retained"])]
    for r, lbl, no, vals in eq_rows:
        style_cell(s1.cell(r, 6, lbl))
        style_cell(s1.cell(r, 7, str(no)), align="center")
        style_cell(s1.cell(r, 8, float(vals[0])), align="right", fmt=FMT_AMT)
        style_cell(s1.cell(r, 9, float(vals[1])), align="right", fmt=FMT_AMT)

    style_cell(s1.cell(40, 2, "非流动资产合计"), bold=True, fill=SUM_FILL)
    style_cell(s1.cell(40, 3, "33"), bold=True, fill=SUM_FILL, align="center")
    style_cell(s1.cell(40, 4, "=ROUND(SUM(D22:D39),2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s1.cell(40, 5, "=ROUND(SUM(E22:E39),2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)

    style_cell(s1.cell(45, 6, "所有者权益（或股东权益）合计"), bold=True, fill=SUM_FILL)
    style_cell(s1.cell(45, 7, "71"), bold=True, fill=SUM_FILL, align="center")
    style_cell(s1.cell(45, 8, "=ROUND(H35+H36+H39-H40+H41+H42+H43+H44,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s1.cell(45, 9, "=ROUND(I35+I36+I39-I40+I41+I42+I43+I44,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)

    style_cell(s1.cell(46, 2, "资产总计"), bold=True, fill=HEAD_FILL, color="1E3A5F")
    style_cell(s1.cell(46, 3, "34"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s1.cell(46, 4, "=ROUND(D20+D40,2)"), bold=True, fill=HEAD_FILL, align="right", fmt=FMT_AMT)
    style_cell(s1.cell(46, 5, "=ROUND(E20+E40,2)"), bold=True, fill=HEAD_FILL, align="right", fmt=FMT_AMT)
    style_cell(s1.cell(46, 6, "负债和所有者权益（或股东权益）总计"), bold=True, fill=HEAD_FILL, color="1E3A5F")
    style_cell(s1.cell(46, 7, "72"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s1.cell(46, 8, "=ROUND(H33+H45,2)"), bold=True, fill=HEAD_FILL, align="right", fmt=FMT_AMT)
    style_cell(s1.cell(46, 9, "=ROUND(I33+I45,2)"), bold=True, fill=HEAD_FILL, align="right", fmt=FMT_AMT)

    for ci, w in ((1, 3), (2, 26), (3, 7), (4, 15), (5, 15), (6, 28), (7, 7), (8, 15), (9, 15)):
        s1.column_dimensions[get_column_letter(ci)].width = w

    # 2. 利润表 (B1:E48)
    s2 = wb.create_sheet("利润表")
    s2.merge_cells("B1:E1")
    style_cell(s2.cell(1, 2, "利润表（适用已执行新金融准则、新收入准则和新租赁准则的一般企业）"), bold=True, align="center", size=12, color="1E3A5F", border=False)
    style_cell(s2.cell(2, 5, "会企02表   单位：元"), align="right", size=9, border=False)
    style_cell(s2.cell(3, 2, "纳税人识别号"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s2.cell(3, 3, '=IF(资产负债表!D3="","",资产负债表!D3)'), fmt="@")
    style_cell(s2.cell(3, 4, "纳税人名称"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s2.cell(3, 5, '=IF(资产负债表!H3="","",资产负债表!H3)'), fmt="@")
    style_cell(s2.cell(4, 2, "所属期起"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s2.cell(4, 3, '=IF(资产负债表!D4="","",资产负债表!D4)'), fmt="@")
    style_cell(s2.cell(4, 4, "所属期止"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s2.cell(4, 5, '=IF(资产负债表!H4="","",资产负债表!H4)'), fmt="@")
    s2.merge_cells("D5:E5")
    style_cell(s2.cell(5, 2, "项目"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s2.cell(5, 3, "本期金额"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s2.cell(5, 4, "上期金额"), bold=True, fill=HEAD_FILL, align="center")

    pl_rows = [
        (6, "一、营业收入", pl["rev"]), (7, "减：营业成本", pl["cost"]), (8, "税金及附加", 0),
        (9, "销售费用", pl["saleExp"]), (10, "管理费用", pl["admExp"]), (11, "研发费用", 0),
        (12, "财务费用", pl["finExp"]), (13, "  其中：利息费用", pl["intExp"]), (14, "        利息收入", pl["intInc"]),
        (15, "加：其他收益", 0), (16, "投资收益（损失以“-”号填列）", 0), (17, "  其中：对联营企业和合营企业的投资收益", 0),
        (18, "  以摊余成本计量的金融资产终止确认收益", 0), (19, "净敞口套期收益", 0), (20, "公允价值变动收益", 0),
        (21, "信用减值损失", 0), (22, "资产减值损失", 0), (23, "资产处置收益", 0),
    ]
    for r, lbl, val in pl_rows:
        s2.merge_cells(f"D{r}:E{r}")
        style_cell(s2.cell(r, 2, lbl))
        style_cell(s2.cell(r, 3, float(val)), align="right", fmt=FMT_AMT)
        style_cell(s2.cell(r, 4, 0.0), align="right", fmt=FMT_AMT)
    for r, lbl, c_val, d_val, is_bold in [
        (24, "二、营业利润（亏损以“-”号填列）", "=ROUND(C6-C7-C8-C9-C10-C11-C12+C15+C16+C19+C20+C21+C22+C23,2)", "=ROUND(D6-D7-D8-D9-D10-D11-D12+D15+D16+D19+D20+D21+D22+D23,2)", True),
        (25, "加：营业外收入", 0.0, 0.0, False),
        (26, "减：营业外支出", 0.0, 0.0, False),
        (27, "三、利润总额（亏损总额以“-”号填列）", "=ROUND(C24+C25-C26,2)", "=ROUND(D24+D25-D26,2)", True),
        (28, "减：所得税费用", 0.0, 0.0, False),
        (29, "四、净利润（净亏损以“-”号填列）", "=ROUND(C27-C28,2)", "=ROUND(D27-D28,2)", True),
        (30, "（一）持续经营净利润（净亏损以“-”号填列）", float(pl["contProfit"]), 0.0, False),
        (31, "（二）终止经营净利润（净亏损以“-”号填列）", 0.0, 0.0, False),
        (32, "五、其他综合收益的税后净额", "=ROUND(C33+C38,2)", "=ROUND(D33+D38,2)", True),
        (33, "（一）不能重分类进损益的其他综合收益", "=ROUND(SUM(C34:C37),2)", "=ROUND(SUM(D34:D37),2)", True),
        (34, "1.重新计量设定受益计划变动额", 0.0, 0.0, False), (35, "2.权益法下不能转损益的其他综合收益", 0.0, 0.0, False),
        (36, "3.其他权益工具投资公允价值变动", 0.0, 0.0, False), (37, "4.企业自身信用风险公允价值变动", 0.0, 0.0, False),
        (38, "（二）将重分类进损益的其他综合收益", "=ROUND(SUM(C39:C44),2)", "=ROUND(SUM(D39:D44),2)", True),
        (39, "1.权益法下可转损益的其他综合收益", 0.0, 0.0, False), (40, "2.其他债权投资公允价值变动", 0.0, 0.0, False),
        (41, "3.金融资产重分类计入其他综合收益的金额", 0.0, 0.0, False), (42, "4.其他债权投资信用减值准备", 0.0, 0.0, False),
        (43, "5.现金流量套期储备", 0.0, 0.0, False), (44, "6.外币财务报表折算差额", 0.0, 0.0, False),
        (45, "六、综合收益总额", "=ROUND(C29+C32,2)", "=ROUND(D29+D32,2)", True),
    ]:
        s2.merge_cells(f"D{r}:E{r}")
        style_cell(s2.cell(r, 2, lbl), bold=is_bold, fill=SUM_FILL if is_bold else None)
        style_cell(s2.cell(r, 3, c_val), bold=is_bold, fill=SUM_FILL if is_bold else None, align="right", fmt=FMT_AMT)
        style_cell(s2.cell(r, 4, d_val), bold=is_bold, fill=SUM_FILL if is_bold else None, align="right", fmt=FMT_AMT)
    for ci, w in ((1, 3), (2, 42), (3, 16), (4, 16), (5, 16)):
        s2.column_dimensions[get_column_letter(ci)].width = w

    # 3. 现金流量表 (B1:E43)
    s3 = wb.create_sheet("现金流量表")
    s3.merge_cells("B1:E1")
    style_cell(s3.cell(1, 2, "现金流量表（适用执行企业会计准则的一般企业）"), bold=True, align="center", size=12, color="1E3A5F", border=False)
    style_cell(s3.cell(2, 5, "会企03表   单位：元"), align="right", size=9, border=False)
    style_cell(s3.cell(3, 2, "纳税人识别号"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s3.cell(3, 3, '=IF(资产负债表!D3="","",资产负债表!D3)'), fmt="@")
    style_cell(s3.cell(3, 4, "纳税人名称"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s3.cell(3, 5, '=IF(资产负债表!H3="","",资产负债表!H3)'), fmt="@")
    style_cell(s3.cell(4, 2, "所属期起"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s3.cell(4, 3, '=IF(资产负债表!D4="","",资产负债表!D4)'), fmt="@")
    style_cell(s3.cell(4, 4, "所属期止"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s3.cell(4, 5, '=IF(资产负债表!H4="","",资产负债表!H4)'), fmt="@")
    s3.merge_cells("D5:E5")
    style_cell(s3.cell(5, 2, "项目"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s3.cell(5, 3, "本期金额"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s3.cell(5, 4, "上期金额"), bold=True, fill=HEAD_FILL, align="center")

    cf_rows = [
        (6, "一、经营活动产生的现金流量：", None, None, True),
        (7, "销售商品、提供劳务收到的现金", float(cf["sales"]), 0.0, False),
        (8, "收到的税费返还", float(cf["refund"]), 0.0, False),
        (9, "收到其他与经营活动有关的现金", float(cf["otherIn"]), 0.0, False),
        (10, "经营活动现金流入小计", "=ROUND(SUM(C7:C9),2)", "=ROUND(SUM(D7:D9),2)", True),
        (11, "购买商品、接受劳务支付的现金", float(cf["buy"]), 0.0, False),
        (12, "支付给职工以及为职工支付的现金", float(cf["payroll"]), 0.0, False),
        (13, "支付的各项税费", float(cf["taxPaid"]), 0.0, False),
        (14, "支付其他与经营活动有关的现金", float(cf["otherOut"]), 0.0, False),
        (15, "经营活动现金流出小计", "=ROUND(SUM(C11:C14),2)", "=ROUND(SUM(D11:D14),2)", True),
        (16, "经营活动产生的现金流量净额", "=ROUND(C10-C15,2)", "=ROUND(D10-D15,2)", True),
        (17, "二、投资活动产生的现金流量：", None, None, True),
        (18, "收回投资收到的现金", 0.0, 0.0, False), (19, "取得投资收益收到的现金", 0.0, 0.0, False),
        (20, "处置固定资产等收回的现金净额", 0.0, 0.0, False), (21, "处置子公司收到的现金净额", 0.0, 0.0, False),
        (22, "收到其他与投资活动有关的现金", 0.0, 0.0, False),
        (23, "投资活动现金流入小计", "=ROUND(SUM(C18:C22),2)", "=ROUND(SUM(D18:D22),2)", True),
        (24, "购建固定资产等支付的现金", 0.0, 0.0, False), (25, "投资支付的现金", 0.0, 0.0, False),
        (26, "取得子公司支付的现金净额", 0.0, 0.0, False), (27, "支付其他与投资活动有关的现金", 0.0, 0.0, False),
        (28, "投资活动现金流出小计", "=ROUND(SUM(C24:C27),2)", "=ROUND(SUM(D24:D27),2)", True),
        (29, "投资活动产生的现金流量净额", "=ROUND(C23-C28,2)", "=ROUND(D23-D28,2)", True),
        (30, "三、筹资活动产生的现金流量：", None, None, True),
        (31, "吸收投资收到的现金", 0.0, 0.0, False), (32, "取得借款收到的现金", 0.0, 0.0, False),
        (33, "收到其他与筹资活动有关的现金", 0.0, 0.0, False),
        (34, "筹资活动现金流入小计", "=ROUND(SUM(C31:C33),2)", "=ROUND(SUM(D31:D33),2)", True),
        (35, "偿还债务支付的现金", 0.0, 0.0, False), (36, "分配股利、利润或偿付利息支付的现金", 0.0, 0.0, False),
        (37, "支付其他与筹资活动有关的现金", 0.0, 0.0, False),
        (38, "筹资活动现金流出小计", "=ROUND(SUM(C35:C37),2)", "=ROUND(SUM(D35:D37),2)", True),
        (39, "筹资活动产生的现金流量净额", "=ROUND(C34-C38,2)", "=ROUND(D34-D38,2)", True),
        (40, "四、汇率变动对现金及现金等价物的影响", float(cf["fx"]), 0.0, False),
        (41, "五、现金及现金等价物净增加额", "=ROUND(C16+C29+C39+C40,2)", "=ROUND(D16+D29+D39+D40,2)", True),
        (42, "加：期初现金及现金等价物余额", float(cf["open"]), 0.0, False),
        (43, "六、期末现金及现金等价物余额", "=ROUND(SUM(C41:C42),2)", "=ROUND(SUM(D41:D42),2)", True),
    ]
    for r, lbl, cv, dv, is_bold in cf_rows:
        s3.merge_cells(f"D{r}:E{r}")
        style_cell(s3.cell(r, 2, lbl), bold=is_bold, fill=SUM_FILL if is_bold and cv is not None else None)
        style_cell(s3.cell(r, 3, cv), bold=is_bold, fill=SUM_FILL if is_bold and cv is not None else None, align="right", fmt=FMT_AMT if cv is not None else None)
        style_cell(s3.cell(r, 4, dv), bold=is_bold, fill=SUM_FILL if is_bold and dv is not None else None, align="right", fmt=FMT_AMT if dv is not None else None)
    for ci, w in ((1, 3), (2, 44), (3, 16), (4, 16), (5, 16)):
        s3.column_dimensions[get_column_letter(ci)].width = w

    # 4. 所有者权益变动表 (B1:X30)
    s4 = wb.create_sheet("所有者权益变动表")
    s4.merge_cells("B1:X1")
    style_cell(s4.cell(1, 2, "所有者权益变动表（适用执行企业会计准则的一般企业）"), bold=True, align="center", size=12, color="1E3A5F", border=False)
    style_cell(s4.cell(2, 24, "会企04表   单位：元"), align="right", size=9, border=False)
    s4.cell(3, 2, "纳税人识别号")
    s4.cell(3, 3, '=IF(资产负债表!D3="","",资产负债表!D3)')
    s4.cell(3, 4, "纳税人名称")
    s4.cell(3, 5, '=IF(资产负债表!H3="","",资产负债表!H3)')
    s4.merge_cells("E3:F3")
    s4.cell(3, 7, "所属期起")
    s4.cell(3, 8, '=IF(资产负债表!D4="","",资产负债表!D4)')
    s4.cell(3, 9, "所属期止")
    s4.cell(3, 10, '=IF(资产负债表!H4="","",资产负债表!H4)')
    s4.merge_cells("B4:B6")
    s4.merge_cells("C4:M4")
    s4.merge_cells("N4:X4")
    style_cell(s4.cell(4, 2, "项目"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s4.cell(4, 3, "本年金额"), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s4.cell(4, 14, "上年金额"), bold=True, fill=HEAD_FILL, align="center")
    eq_headers = [(3, "实收资本"), (7, "资本公积"), (8, "减：库存股"), (9, "其他综合收益"), (10, "专项储备"), (11, "盈余公积"), (12, "未分配利润"), (13, "所有者权益合计")]
    for ci, lbl in eq_headers:
        style_cell(s4.cell(5, ci, lbl), bold=True, fill=HEAD_FILL, align="center")
        style_cell(s4.cell(5, ci + 11, lbl), bold=True, fill=HEAD_FILL, align="center")
    style_cell(s4.cell(7, 2, "一、上年年末余额"))
    style_cell(s4.cell(7, 3, float(bs["capital"][1])), align="right", fmt=FMT_AMT)
    style_cell(s4.cell(7, 12, float(bs["retained"][1])), align="right", fmt=FMT_AMT)
    style_cell(s4.cell(7, 13, "=ROUND(C7+D7+E7+F7+G7-H7+I7+J7+K7+L7,2)"), align="right", fmt=FMT_AMT)
    style_cell(s4.cell(11, 2, "二、本年年初余额"), bold=True, fill=SUM_FILL)
    style_cell(s4.cell(11, 3, "=ROUND(C7+C8+C9+C10,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s4.cell(11, 12, "=ROUND(L7+L8+L9+L10,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s4.cell(11, 13, "=ROUND(C11+D11+E11+F11+G11-H11+I11+J11+K11+L11,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s4.cell(12, 2, "三、本年增减变动金额"), bold=True, fill=SUM_FILL)
    style_cell(s4.cell(12, 3, "=ROUND(C13+C14+C19+C23,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s4.cell(12, 12, "=ROUND(L13+L14+L19+L23,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s4.cell(12, 13, "=ROUND(C12+D12+E12+F12+G12-H12+I12+J12+K12+L12,2)"), bold=True, fill=SUM_FILL, align="right", fmt=FMT_AMT)
    style_cell(s4.cell(13, 2, "（一）综合收益总额"))
    style_cell(s4.cell(13, 12, float(pl["netProfit"])), align="right", fmt=FMT_AMT)
    style_cell(s4.cell(13, 13, "=ROUND(C13+D13+E13+F13+G13-H13+I13+J13+K13+L13,2)"), align="right", fmt=FMT_AMT)
    style_cell(s4.cell(30, 2, "四、本年年末余额"), bold=True, fill=HEAD_FILL)
    style_cell(s4.cell(30, 3, "=ROUND(C11+C12,2)"), bold=True, fill=HEAD_FILL, align="right", fmt=FMT_AMT)
    style_cell(s4.cell(30, 12, "=ROUND(L11+L12,2)"), bold=True, fill=HEAD_FILL, align="right", fmt=FMT_AMT)
    style_cell(s4.cell(30, 13, "=ROUND(C30+D30+E30+F30+G30-H30+I30+J30+K30+L30,2)"), bold=True, fill=HEAD_FILL, align="right", fmt=FMT_AMT)
    s4.column_dimensions["B"].width = 30

    # 5. 企业会计准则附注
    s5 = wb.create_sheet("企业会计准则附注")
    s5.merge_cells("B1:G1")
    style_cell(s5.cell(1, 2, "企业会计准则附注"), bold=True, align="center", size=12, color="1E3A5F", border=False)
    style_cell(s5.cell(3, 2, "（一）企业的基本情况"), bold=True)
    style_cell(s5.cell(3, 11, "校验本表单元格是否填写"), border=False)
    style_cell(s5.cell(4, 2, f"{company}（所属期 {from_date} 至 {to_date}）"), border=False)
    style_cell(s5.cell(8, 2, "（二）财务报表的编制基础"), bold=True, border=False)
    style_cell(s5.cell(9, 2, "本财务报表按照财政部颁布的《企业会计准则》编制（已执行新金融准则、新收入准则和新租赁准则）。"), border=False)
    style_cell(s5.cell(13, 2, "（三）遵循企业会计准则的声明"), bold=True, border=False)
    style_cell(s5.cell(14, 2, "本公司所编制的财务报表符合企业会计准则的要求，真实、完整地反映了报告期财务状况、经营成果和现金流量。"), border=False)
    s5.column_dimensions["B"].width = 48
    s5.column_dimensions["K"].width = 24

    # 6. 隐藏识别页 一般企业_已执行
    s6 = wb.create_sheet("一般企业_已执行")
    s6.sheet_state = "hidden"

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    wb.save(out_path)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "缺少导出文件路径参数。"}, ensure_ascii=False))
        sys.exit(1)
    try:
        payload = json.loads(sys.stdin.read())
        build_tax_report(payload, sys.argv[1])
        print(json.dumps({"ok": True, "path": sys.argv[1]}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": f"导出税务财务报表失败：{exc}"}, ensure_ascii=False))
        sys.exit(1)
