#!/usr/bin/env bash
# 为内网发票识别准备 CPU 模型。生产服务可用 INVOICE_OCR_PYTHON 指定已安装的解释器。
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
venv_dir=${1:-"$root/.venv-invoice-ocr"}
requirements="$root/infra/invoice-ocr-requirements.txt"
if [[ -n "${INVOICE_OCR_PYTHON:-}" ]]; then
  "$INVOICE_OCR_PYTHON" -c 'import openpyxl, xlrd, pypdfium2; from PIL import Image; from rapidocr_onnxruntime import RapidOCR; RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1)'
  exit 0
fi
if [[ ! -x "$venv_dir/bin/python" ]]; then
  # NumPy 1.x 的预编译包支持 Python 3.9–3.12。生产机保留系统 Python 单独使用。
  base_python=""
  for candidate in python3 python3.11 python3.12 python3.10 python3.9; do
    if command -v "$candidate" >/dev/null && "$candidate" -c 'import sys; sys.exit(not ((3, 9) <= sys.version_info[:2] <= (3, 12)))'; then
      base_python=$candidate
      break
    fi
  done
  if [[ -z "$base_python" ]]; then
    echo '请安装 Python 3.9–3.12，或设置 INVOICE_OCR_PYTHON 使用已有的识别环境。' >&2
    exit 1
  fi
  "$base_python" -m venv "$venv_dir"
fi
if ! cmp -s "$requirements" "$venv_dir/.installed-requirements"; then
  "$venv_dir/bin/python" -m pip install --disable-pip-version-check --only-binary=:all: -r "$requirements"
fi
"$venv_dir/bin/python" -c 'import openpyxl, xlrd, pypdfium2; from PIL import Image; from rapidocr_onnxruntime import RapidOCR; RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1)'
cp "$requirements" "$venv_dir/.installed-requirements"
