@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not defined APERDEX_PORT set "APERDEX_PORT=8765"
echo 正在检查 Aperdex 本地照片检索服务...
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:%APERDEX_PORT%/api/status' -TimeoutSec 2; exit 0 } catch { exit 1 }"
if %errorlevel% equ 0 (
    start "" "http://127.0.0.1:%APERDEX_PORT%"
    exit /b 0
)

set "PY_EXE="
if exist "runtime\python.exe" set "PY_EXE=runtime\python.exe"
if not defined PY_EXE if exist ".venv\Scripts\python.exe" set "PY_EXE=.venv\Scripts\python.exe"
if not defined PY_EXE set "PY_EXE=python"

if not exist "models\vision_encoder.onnx" goto :missing_models
if not exist "models\text_encoder.onnx" goto :missing_models
if not exist "models\tokenizer.json" goto :missing_models
goto :launch

:missing_models
echo.
echo [提示] 未检测到本地视觉模型文件（models\ 目录缺失）。
echo - 若你是从 GitHub Releases 下载，请下载完整离线包（aperdex-*-win64-full.zip）；
echo - 若你是轻量包或源码用户，请依次运行以下两步准备模型：
echo     "%PY_EXE%" scripts\export_model.py
echo     "%PY_EXE%" scripts\download_aux_models.py
echo.
pause
exit /b 1

:launch
set "PYTHONNOUSERSITE=1"
echo 正在启动 Aperdex 本地照片检索服务（使用 %PY_EXE%），请稍候...
start "Aperdex" /min "%PY_EXE%" -m uvicorn app.server:app --host 127.0.0.1 --port 8765
powershell -NoProfile -Command "for ($i = 0; $i -lt 30; $i++) { try { $null = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8765/api/status' -TimeoutSec 1; exit 0 } catch { Start-Sleep -Milliseconds 500 } }"
start "" "http://127.0.0.1:8765"
