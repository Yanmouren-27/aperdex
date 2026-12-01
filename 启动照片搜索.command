#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "正在检查 Aperdex 本地照片检索服务..."
if curl -sf --max-time 2 http://127.0.0.1:8765/api/status >/dev/null 2>&1; then
  open "http://127.0.0.1:8765"
  exit 0
fi

PY_EXE=""
if [ -x "./runtime/bin/python3" ]; then
  PY_EXE="./runtime/bin/python3"
elif [ -x "./.venv/bin/python" ]; then
  PY_EXE="./.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PY_EXE="$(command -v python3)"
fi

if [ -z "$PY_EXE" ]; then
  echo ""
  echo "[提示] 未检测到可用的 Python 3.12 运行环境。"
  echo "- 若你是从 GitHub Releases 下载，请下载 macOS 完整离线包（aperdex-*-macos-arm64-full.tar.gz）；"
  echo "- 若你是源码用户，请先创建 .venv 并运行: pip install -e ."
  echo ""
  read -r -p "按回车键退出..."
  exit 1
fi

for model_file in "models/vision_encoder.onnx" "models/text_encoder.onnx" "models/tokenizer.json"; do
  if [ ! -f "$model_file" ]; then
    echo ""
    echo "[提示] 未检测到本地视觉模型文件（models/ 目录缺失）。"
    echo "- 若你是从 GitHub Releases 下载，请下载 macOS 完整离线包（aperdex-*-macos-*-full.tar.gz）；"
    echo "- 若你是轻量包或源码用户，请依次运行以下两步准备模型："
    echo "    \"$PY_EXE\" scripts/export_model.py"
    echo "    \"$PY_EXE\" scripts/download_aux_models.py"
    echo ""
    read -r -p "按回车键退出..."
    exit 1
  fi
done

(
  for _ in $(seq 1 40); do
    if curl -sf --max-time 1 http://127.0.0.1:8765/api/status >/dev/null 2>&1; then
      open "http://127.0.0.1:8765"
      break
    fi
    sleep 0.5
  done
) &

echo "Aperdex 本地服务已启动，浏览器将自动打开 http://127.0.0.1:8765（按 Ctrl+C 或关闭此窗口即可停止服务）"
PYTHONNOUSERSITE=1 exec "$PY_EXE" -m uvicorn app.server:app --host 127.0.0.1 --port 8765
