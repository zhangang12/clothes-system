import datetime
import runpy
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook


parser = runpy.run_path(str(Path(__file__).parents[1] / "src/modules/upload/export-invoice.py"))


class ExportInvoiceEtdTest(unittest.TestCase):
    def parse_excel(self, heading, values):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "invoice.xlsx"
            book = Workbook()
            sheet = book.active
            sheet.title = "发票登记"
            sheet.append(["发票号", "开票日期", "款号", "金额（USD）"] + ([heading] if heading else []))
            for i, value in enumerate(values):
                sheet.append(["INV-0123" if i == 0 else None, "2026-12-01", f"STYLE-{i}", 100, value])
            book.save(path)
            return parser["spreadsheet"](path)

    def test_excel_old_template_and_eta(self):
        for heading in (None, "ETA"):
            result = self.parse_excel(heading, ["2026-12-23"])
            self.assertEqual(result["invoice_date"], "2026-12-01")
            self.assertEqual(result["etd"], "")
            self.assertEqual(result["warnings"], [])

    def test_excel_same_date_for_multiple_items(self):
        for heading in ("船期（ETD）", "预计开船日期", "ETD"):
            result = self.parse_excel(heading, [datetime.date(2026, 12, 5), None, "2026/12/5"])
            self.assertEqual(result["etd"], "2026-12-05")
            self.assertEqual(len(result["items"]), 3)
            self.assertEqual(result["warnings"], [])

    def test_excel_checks_all_nonempty_dates(self):
        for other in ("2026-12-06", "12/05/2026", "2026-02-30"):
            result = self.parse_excel("ETD", ["2026-12-05", other])
            self.assertEqual(result["etd"], "")
            self.assertIn("船期", " ".join(result["warnings"]))
            self.assertEqual(len(result["items"]), 2)

    def test_separate_labels_in_text(self):
        values = list(parser["dates_on_line"]("Invoice Date: 2026-12-01  ETD: 2026/12/5 / ETA: 2026-12-23"))
        self.assertEqual(values, [("invoice_date", "2026-12-01"), ("etd", "2026-12-05")])
        self.assertEqual(list(parser["dates_on_line"]("预计开船日期: 2026年12月5日")), [("etd", "2026-12-05")])
        self.assertEqual(list(parser["dates_on_line"]("ETD / ETA: 2026-12-05 / 2026-12-23")), [("etd", "")])
        self.assertEqual(list(parser["dates_on_line"]("ETD: 2026-12-05, 2026-12-10")), [("etd", "")])
        self.assertEqual(list(parser["dates_on_line"]("Estimated date of departure: 05-Dec-2026")), [("etd", "2026-12-05")])
        self.assertEqual(list(parser["dates_on_line"]("ETA Date: 2026-12-23")), [])


if __name__ == "__main__":
    unittest.main()
