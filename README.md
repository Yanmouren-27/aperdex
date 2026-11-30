# Aperdex — 本地照片智能检索

完全离线运行在个人电脑上的本地照片、人物与视频智能检索工具——支持以文搜图、以图找相似、人脸自动聚类、视频按画面跳秒定位、模糊/过暗/过曝/闭眼废片筛查，以及相机原片（如 `.ARW`、`.CR2`、`.NEF`、`.DNG` 等）与 JPEG 同名自动折叠。所有计算与数据完全留在本地，不上传任何照片或隐私信息。

## 主要功能

- **以文搜图 / 以图搜图（含时间与人物混合检索）**：支持中英文自然语言描述搜图、以图找相似，并可按拍摄年月/季节（如 `2025年7月`、`去年夏天`）、已命名人物及相机编号/文件名组合精确筛选，自动过滤低相关结果。
- **离线画面文字识别（OCR）**：自动识别并索引照片、聊天截图、PPT、门票、发票与路牌里的中英文文字，可直接按图中文字精确搜图。
- **人物归类**：自动检测照片中的人脸并聚类分组，支持按人物浏览、手动命名与搜索联动。
- **本地视频画面搜索**：自动抽帧建立视频画面索引，直接按内容搜索本地视频并跳转到对应秒数播放。
- **瑕疵照片筛选**：自动识别模糊虚焦、曝光不足、高光过曝及疑似闭眼照片，支持一键移出清单，绝不删除本地原片。
- **同片折叠**：自动识别同一组拍摄的 RAW 原片与 JPEG 副本以及重复文件，浏览时默认只展示最清晰的一张。
- **多硬件兼容与一键切换**：自动识别本地 **AMD 锐龙 NPU**、**Windows DirectML 显卡（NVIDIA / Intel / AMD 独显与核显）** 及 **处理器模式**，无需安装 CUDA，网页左上角菜单可随时热切换设备并自动保存。

## 开箱即用（Windows Release 版，推荐普通用户）

1. 前往 [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases) 下载最新绿色免安装压缩包：
   - **完整离线包（`aperdex-*-win64-full.zip`，推荐）**：已内置全部本地运行环境与基础视觉/人脸模型，解压即可使用，无需联网或配置 Python；
   - **轻量运行包（`aperdex-*-win64-lite.zip`）**：已内置绿色 Python 与硬件加速环境，体积更小，解压后运行 `runtime\python.exe scripts\export_model.py` 与 `runtime\python.exe scripts\download_aux_models.py` 即可补齐模型。
2. 解压后直接双击根目录下的 `启动照片搜索.bat`，会自动在默认浏览器打开 `http://127.0.0.1:8765`。
3. 首次打开点击「选择照片文件夹」或右上角「+ 添加文件夹」，等待后台整理完毕即可开始检索。

## 硬件加速说明

程序启动时自动按 **AMD NPU → Windows DirectML 显卡 → 处理器** 的顺序选择最优硬件：

- **通用 Windows 电脑（Intel / AMD 处理器，NVIDIA / Intel / AMD 独显与核显）**：开箱默认启用 DirectML 显卡加速（免装 CUDA），无独显时自动使用集成核显，无独立 GPU 也可平稳退回处理器模式。
- **网页端一键切换设备**：点击页面顶部左上角硬件状态胶囊，即可在下拉菜单中直接切换「自动选择（推荐）」、NPU、具体独立显卡 / 集成核显或处理器模式。
- **环境变量偏好（可选）**：启动前也可通过 `PHOTO_GPU_PREF` 指定默认偏好（如 `auto`、`nvidia`、`iris`、`amd`、`integrated`、`discrete`、`cpu`）。
- **AMD 锐龙 7840 / 8845 NPU 机型（进阶可选）**：如需开启 12 核 NPU + 核显低功耗协同加速，可在源码环境下依次运行下方 NPU 工具链脚本完成本地编译。

## 从源码运行与二次开发

1. 创建并激活 Python 3.12 虚拟环境，安装项目依赖（Windows 默认自动安装 DirectML 加速包）：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
```

2. 导出主图像与文本检索模型并下载人脸/辅助模型（模型保存在本地 `models/` 目录，不会提交到仓库）：

```powershell
.\.venv\Scripts\python.exe scripts\export_model.py
.\.venv\Scripts\python.exe scripts\download_aux_models.py
```

3. （可选）仅 AMD 锐龙 Phoenix NPU 机型如需启用 NPU 协同加速：

```powershell
.\.venv\Scripts\python.exe scripts\setup_iron_npu.py
.\.venv\Scripts\python.exe scripts\compile_npu_kernels.py
.\.venv\Scripts\python.exe scripts\verify_npu.py
```

4. 命令行批量建立索引或直接启动服务：

```powershell
# 命令行扫描任意指定照片文件夹
.\.venv\Scripts\python.exe scripts\index_folder.py "D:\Photos" "E:\Travel"

# 或双击 启动照片搜索.bat 启动网页服务后在界面中添加文件夹
.\.venv\Scripts\python.exe -m uvicorn app.server:app --host 127.0.0.1 --port 8765
```

5. 构建绿色免安装 Release 压缩包与运行本地检查：

```powershell
.\.venv\Scripts\python.exe scripts\build_release.py --version v1.1.1
.\.venv\Scripts\ruff.exe check app scripts tests
.\.venv\Scripts\pytest.exe -q
```

## 隐私与开源许可

- 本项目采用 [MIT License](LICENSE) 开源许可。
- `.gitignore` 已排除 `.venv/`、`data/`、`models/`、`dist/` 及本地数据库文件，所有个人照片、人脸头像、索引库和模型权重均只保留在用户本机。
