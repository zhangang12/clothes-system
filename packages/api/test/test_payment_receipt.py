import runpy
import sys
import unittest
from pathlib import Path

scripts = Path(__file__).parents[1] / "src/modules/upload"
sys.path.insert(0, str(scripts))
read_lines = runpy.run_path(str(scripts / "payment-receipt.py"))["read_lines"]


class PaymentReceiptTest(unittest.TestCase):
    def test_payment_excludes_balance_and_fees(self):
        rows = ["银行流水号 202612080001", "付款金额: 人民币 10,000.00", "手续费金额 5.00", "账户余额 89,000.00"]
        self.assertEqual(read_lines(rows), {"amount": 10000})

    def test_common_ocr_thousands_separator(self):
        self.assertEqual(read_lines(["转账金额: ￥10.000.00"]), {"amount": 10000})
        self.assertNotIn("amount", read_lines(["转账金额: 10.000"]))

    def test_conflicting_amounts_remain_manual(self):
        for rows in [
            ["付款金额 1,000.00", "交易金额 100.00"],
            ["付款金额 1,000.00", "交易金额 1..00"],
            ["付款金额 1,000.00", "�交易金额 600.00�"],
            ["交易金额 USD 100.00"], ["账户余额 10,000.00", "手续费金额 10.00"],
            ["交易状态：已冲正", "转账金额 100.00"],
        ]:
            with self.subTest(rows=rows):
                self.assertNotIn("amount", read_lines(rows))

    def test_two_line_label_and_english_slip(self):
        self.assertEqual(read_lines(["交易金额", "人民币 2,600.00 元"]), {"amount": 2600})
        self.assertEqual(read_lines(["Transfer amount: CNY 387.50"]), {"amount": 387.5})
