import runpy
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook


parser = runpy.run_path(str(Path(__file__).parents[1] / "src/modules/upload/export-invoice.py"))


class ExportInvoiceTradeTest(unittest.TestCase):
    def parse_sheet(self, columns, rows, formats=None):
        with tempfile.TemporaryDirectory() as folder:
            book = Workbook()
            sheet = book.active
            sheet.append(columns)
            for row in rows:
                sheet.append(row)
            for cell, fmt in (formats or {}).items():
                sheet[cell].number_format = fmt
            target = Path(folder) / "invoice.xlsx"
            book.save(target)
            return parser["spreadsheet"](target)

    def test_contract_number_heading_and_legacy_heading(self):
        for heading in ("出口合同号", "发票号"):
            result = self.parse_sheet([heading, "款号", "金额（USD）"], [["0012-A", "TEST-STYLE", 50]])
            self.assertEqual(result["invoice_no"], "0012-A")

    def test_trade_worksheet_preserves_goods_total_and_bank_amounts_are_not_posted(self):
        result = self.parse_sheet(
            ["发票号", "款号", "PO号", "运费", "船期", "客人单价", "件数", "总价", "结汇金额", "汇率", "结汇金额", "结汇时间", "折算人民币可用金额"],
            [["INV-01", "STYLE-01", "0005959280", 150, "2025-12-22", 4.75, 2976, 14136, 14124, 6.8534, 96797.42, "2026-02-25", 96485.07]],
        )
        self.assertEqual(result["items"], [dict(order_no="", style_no="STYLE-01", po_no="0005959280", bds_order_no="",
                                               unit_price=4.75, quantity=2976, amount=14136, freight=150)])
        self.assertEqual(result["warnings"], [parser["BANK_NOTICE"]])
        self.assertEqual(result["etd"], "2025-12-22")
        self.assertIsNone(result["deposit_rate"])
        self.assertNotIn("receipts", result)

    def test_bds_reference_and_conversion_columns(self):
        columns = ["发票号", "款号", "PO号", "BDS订单号", "船期", "运费", "件数", "客人单价", "总价",
                   "预收结汇金额", "汇率", "预收结汇时间", "尾款结汇金额", "汇率", "尾款结汇时间"]
        result = self.parse_sheet(columns, [["A-05", "S-59", "PO-02", "000593", "", 8, 10, 5, 50,
                                             15, 7, "2026-10-12", 35, 7.1, "2026-12-02"]])
        item = result["items"][0]
        self.assertEqual((item["po_no"], item["bds_order_no"], item["order_no"], item["amount"]),
                         ("PO-02", "000593", "", 50))
        self.assertEqual(result["warnings"], [parser["BANK_NOTICE"]])
        self.assertNotIn("receipts", result)

    def test_native_percent_and_staged_cash_columns(self):
        headings = ["发票号", "金额", "预付款比例", "30%预付款金额", "预付收款时间", "尾款金额", "尾款付款时间"]
        cases = [
            ([["A-01", 1000, .3, 300, "2026-11-05", 700, "2026-12-03"]], 30),
            ([["A-01", 1000, None, 300]], 30),
            ([["A-01", 1000]], None),
            ([["A-01", 1000, "40%", 300]], None),
        ]
        for rows, expected in cases:
            result = self.parse_sheet(headings, rows, {"C2": "0.00%"})
            self.assertEqual(result["deposit_rate"], expected)
            self.assertEqual(result["items"][0]["amount"], 1000)
            self.assertNotIn("receipts", result)
        result = self.parse_sheet(headings, [["A-01", 100, None, None], [None, None, None, None, "2026-11-05"]])
        self.assertEqual(len(result["items"]), 1)
        self.assertIn(parser["BANK_NOTICE"], result["warnings"])

    def test_legacy_amount_template_works_and_po_is_distinct_from_order(self):
        result = self.parse_sheet(["发票号", "订单号", "客户PO", "款号", "金额（USD）", "订单数量"],
                                  [["A-01", "O-77", "000998", "D-49", 12.9876, 90]])
        item = result["items"][0]
        self.assertEqual((item["order_no"], item["po_no"], item["amount"]), ("O-77", "000998", 12.9876))
        self.assertIsNone(item["quantity"])
        self.assertEqual(result["warnings"], [])

    def test_partial_shipment_and_explicit_price_disagreement(self):
        result = self.parse_sheet(["发票号", "本票件数", "订单数量", "客人单价", "运费", "总价"],
                                  [["A-01", 8, 100, 4.3333, 0, None], ["", 8, 100, 4, 10, 34]])
        a, b = result["items"]
        self.assertEqual((a["quantity"], a["amount"], a["freight"]), (8, 34.6664, 0))
        self.assertEqual((b["quantity"], b["unit_price"], b["amount"]), (8, None, 34))
        self.assertTrue(any("总价不符" in w for w in result["warnings"]))

    def test_foreign_currency_invalid_numbers_and_cash_only_sheet(self):
        with self.assertRaisesRegex(ValueError, "币种"):
            self.parse_sheet(["发票号", "总价", "币种"], [["A-01", 350, "EUR"]])
        with self.assertRaisesRegex(ValueError, "币种"):
            self.parse_sheet(["发票号", "客人单价（¥）", "总价"], [["A-01", 10, 350]])
        formatted = self.parse_sheet(["发票号", "总价"], [["A-01", 350]], {"B2": '"€"#,##0.00'})
        self.assertIsNone(formatted["items"][0]["amount"])
        with self.assertRaisesRegex(ValueError, "表头"):
            self.parse_sheet(["发票号", "结汇金额"], [["A-01", 350]])
        bad = self.parse_sheet(["发票号", "件数", "客人单价", "总价", "运费", "预付款比例"],
                               [["A-01", 2.5, "€23", -1, -3, "105%"]])
        for k in ("amount", "unit_price", "quantity", "freight"):
            self.assertIsNone(bad["items"][0][k])
        self.assertIsNone(bad["deposit_rate"])
        self.assertGreaterEqual(len(bad["warnings"]), 5)


if __name__ == "__main__":
    unittest.main()
