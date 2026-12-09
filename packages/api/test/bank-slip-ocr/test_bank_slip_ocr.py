import runpy
import sys
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).parents[2] / "src/modules/upload"
sys.path.insert(0, str(SCRIPTS))
parse_text = runpy.run_path(str(SCRIPTS / "bank-slip-ocr.py"))["parse_text"]


def slip(*lines):
    return parse_text("\n".join(lines))


class BankSlipOcrTest(unittest.TestCase):
    """#214 付款水单 OCR：工/农/中/建/招/南京银行常见电子回单文本（脱敏构造）。"""

    def test_icbc_serial_date_amount(self):
        result = slip(
            "中国工商银行 电子回单",
            "回单编号：00202112080012345678",
            "交易日期：2026-12-08",
            "付款方：江苏滔远服饰有限公司",
            "收款方：南京达泰服装有限公司",
            "币种：人民币",
            "金额（小写）：¥12,580.00",
            "交易流水号：1029384756102938",
        )
        # 流水号优先级高于回单号：用户要的「银行流水号」
        self.assertEqual(result, {"bankSerialNo": "1029384756102938", "txDate": "2026-12-08", "amount": "12580.00"})

    def test_abc_business_serial_and_transaction_time(self):
        result = slip(
            "中国农业银行电子回单",
            "交易时间：2026/12/08 14:35:22",
            "业务流水号：ABC2026120812345678",
            "付款金额：￥8,000.00",
        )
        self.assertEqual(result, {"bankSerialNo": "ABC2026120812345678", "txDate": "2026-12-08", "amount": "8000.00"})

    def test_boc_receipt_no_and_dotted_date(self):
        result = slip(
            "中国银行 国内汇款回单",
            "回单号 BOC202612080001",
            "记账日期 2026.12.08",
            "汇款金额 CNY 26,000.00",
        )
        self.assertEqual(result, {"bankSerialNo": "BOC202612080001", "txDate": "2026-12-08", "amount": "26000.00"})

    def test_ccb_voucher_no_and_chinese_date(self):
        result = slip(
            "中国建设银行 电子回单",
            "凭证号：105000000123456789",
            "交易日期：2026年12月08日",
            "实付金额：人民币 35,600.50",
        )
        self.assertEqual(result, {"bankSerialNo": "105000000123456789", "txDate": "2026-12-08", "amount": "35600.50"})

    def test_cmb_plain_serial_and_lowercase_label(self):
        result = slip(
            "招商银行 付款回单",
            "业务编号 CMB20261208ABC001",
            "交易时间 2026-12-08 09:01",
            "金额(小写) ¥12,345.67",
        )
        self.assertEqual(result, {"bankSerialNo": "CMB20261208ABC001", "txDate": "2026-12-08", "amount": "12345.67"})

    def test_nanjing_bank_core_serial_and_compact_date(self):
        result = slip(
            "南京银行 电子回单",
            "核心流水号 NJ2026120800123",
            "入账日期 20261208",
            "人民币(小写) ￥5,000.00",
        )
        self.assertEqual(result, {"bankSerialNo": "NJ2026120800123", "txDate": "2026-12-08", "amount": "5000.00"})

    def test_two_line_layout(self):
        result = slip("交易流水号", "NJ2026120800999", "交易日期", "2026-12-08", "金额", "人民币 600.00 元")
        self.assertEqual(result, {"bankSerialNo": "NJ2026120800999", "txDate": "2026-12-08", "amount": "600.00"})

    def test_ocr_thousand_dots_recovered(self):
        self.assertEqual(slip("交易金额: ￥10.000.00")["amount"], "10000.00")

    def test_unknown_fields_stay_null(self):
        self.assertEqual(slip("中国银行 电子回单", "付款方 某公司")["bankSerialNo"], None)
        self.assertEqual(slip("中国银行 电子回单", "付款方 某公司")["txDate"], None)
        self.assertEqual(slip("中国银行 电子回单", "付款方 某公司")["amount"], None)
        self.assertEqual(parse_text(""), {"bankSerialNo": None, "txDate": None, "amount": None})

    def test_uppercase_amount_on_same_line_is_not_used(self):
        # 有些银行把「金额（大写）」和「金额（小写）」印在同一行；大写行的数字不能被当成付款金额
        result = slip(
            "中国建设银行 电子回单",
            "凭证号：105000000123456789",
            "交易日期：2026-12-08",
            "金额（大写）：玖仟陆佰元整 金额（小写）：¥9,600.00",
            "账户余额 88,000.00",
        )
        self.assertEqual(result, {"bankSerialNo": "105000000123456789", "txDate": "2026-12-08", "amount": "9600.00"})

    def test_conflicting_amounts_stay_null(self):
        result = slip("付款金额 1,000.00", "交易金额 100.00")
        self.assertIsNone(result["amount"])

    def test_balance_and_fee_are_not_payment_amount(self):
        result = slip("交易流水号 202612080001", "账户余额 89,000.00", "手续费金额 5.00", "付款金额 1,000.00")
        self.assertEqual(result["amount"], "1000.00")

    def test_unsafe_receipt_is_ignored(self):
        result = slip("交易状态：已冲正", "交易流水号 202612080001", "交易日期 2026-12-08", "金额 100.00")
        self.assertEqual(result, {"bankSerialNo": None, "txDate": None, "amount": None})

    def test_date_is_not_taken_as_serial(self):
        result = slip("回单号 2026-12-08", "交易日期 2026-12-08")
        self.assertIsNone(result["bankSerialNo"])
        self.assertEqual(result["txDate"], "2026-12-08")

    def test_impossible_calendar_date_stays_null(self):
        self.assertIsNone(slip("交易日期 2026-02-30")["txDate"])

    def test_ocr_garbled_text_is_not_guessed(self):
        self.assertIsNone(slip("交易流水号 �X202612080001")["bankSerialNo"])
        self.assertIsNone(slip("金额 �1,000.00")["amount"])


if __name__ == "__main__":
    unittest.main()
