<div align="center">

# Aperdex

**完全离线的本地照片、截图、人物与视频智能检索工具——支持显卡与锐龙 NPU 加速，零云端上传。**

[English](README.md) · **简体中文** · [官方网站](https://aperdex.yanmouren.cc)

[![Release](https://img.shields.io/github/v/release/Yanmouren-27/aperdex?style=flat-square&color=111827)](https://github.com/Yanmouren-27/aperdex/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Yanmouren-27/aperdex/ci.yml?branch=main&style=flat-square)](https://github.com/Yanmouren-27/aperdex/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
![Platform: Windows x64 | macOS](https://img.shields.io/badge/Platform-Windows%20x64%20%7C%20macOS-0078D6?style=flat-square)

<br />

![Aperdex 演示](docs/assets/demo.gif)

</div>

Aperdex 让你的 Windows 电脑或 Mac 秒变高速、完全离线的本地图片与视频搜索引擎。无需配置 Docker、不用租服务器，也不上传任何原图——支持用大白话搜照片、按截图或发票里的文字精确找图、搜视频画面直接跳到对应秒数、人脸自动归类、筛选模糊/过暗/过曝/闭眼废片，以及直接解码 iPhone/Mac 的 HEIC 照片与自动折叠 RAW+JPEG 同组拍摄文件。

---

## 为什么选择 Aperdex？

| 对比维度 | **Aperdex** | **自建相册套件** *(Immich / PhotoPrism)* | **系统自带检索** *(资源管理器 / Everything)* |
| :--- | :--- | :--- | :--- |
| **上手难度** | 绿色包解压后双击即用 | 需要服务器、Docker 与数据库部署 | 系统自带 / 按文件名秒搜 |
| **纯本地隐私** | 仅在 `127.0.0.1` 运行，零外网请求 | 部署在自有服务器 | 仅限本地磁盘 |
| **以文搜图** | 支持中英文自然语言 + 时间/人物/编号组合 | 内置智能搜图 | 仅支持文件名与基础属性 |
| **截图与发票 OCR** | 内置离线中英文识别，支持搜截图/课件/票据文字 | 支持有限或需额外组件 | 仅依赖系统有限索引 |
| **视频按内容跳秒** | 自动抽帧检索，点击直达对应秒数播放 | 需转码或仅文件浏览 | 仅支持按文件名查找 |
| **硬件加速** | 自动识别 AMD 锐龙 NPU、DirectML 显卡、Apple CoreML 与 CPU | 依赖服务器显卡或 CPU | 仅 CPU |
| **原片安全性** | 绝对只读——绝不移动、改名或删除本地原文件 | 会接管或整理图库目录 | 需人工操作 |

---

## 主要功能

- **可选二次元图像识别**：从「能力包」安装约 379 MB 的 WD ViT Tagger v3；后台离线分析已有和新增图片，用「蓝发」「校服」「猫耳」等常用关键词或部分角色名补强排序。该能力包使用 CPU，不改变原有搜图模型。
- **以文搜图 / 以图找相似（支持时间与人物混合检索）**：用大白话中英文描述想找的画面（如 `小狗`、`夜晚灯光`、`去年夏天海边`），支持搭配拍摄年月/季节、已命名人物或相机编号与文件名精准过滤，并自动过滤低相关噪点。
- **离线画面文字识别（OCR）**：自动识别并索引照片、聊天截图、PPT、登机牌、发票与路牌中的中英文文字，输入图中关键词即可精确置顶命中。
- **人物面孔归类、合并与关系图谱**：本地自动检测并聚类人脸，支持自定义备注名、主动推荐「疑似同一人」并支持手动合并（重聚时记忆保留），还可基于合照生成交互式人物关系图谱、点击连线直达共同合照。
- **本地视频画面搜索与跳秒**：自动抽取视频关键帧建库，输入描述直接定位到视频里的对应秒数播放。
- **无损瑕疵筛查与相似照片分组**：自动标记模糊虚焦、画面过暗、高光过曝（自动过滤白底文档与截图）及疑似闭眼照片，支持一键「忽略」；同时自动归组连拍/高相似照片并标出推荐保留的最清晰版本，**绝不删除硬盘原片**。
- **文件夹增删与无限滚动浏览**：支持随时添加或完整移除索引文件夹并自动清理关联数据，全站支持顺滑无限滚动加载。
- **HEIC 与 RAW + JPEG 同片折叠**：原生支持苹果 `.HEIC` / `.HEIF` 照片解码与预览，自动识别同一次拍摄生成的 RAW 原片（`.ARW`、`.CR2`、`.NEF`、`.DNG` 等）与 JPEG 副本及重复文件，浏览时默认只展示最清晰的一张。
- **多硬件兼容与热切换**：自动按 **AMD 锐龙 AI NPU → Windows DirectML 显卡（NVIDIA / Intel / AMD 独显与核显，免装 CUDA）→ Apple CoreML（神经引擎与 GPU）→ 处理器模式** 择优加速，网页左上角可随时一键切换并记忆。

---

## 实机界面一览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshot-light.png" alt="Aperdex 浅色主题图库" />
      <br /><sub><b>浅色模式图库</b> — 清爽瀑布流，顶部实时显示硬件加速状态与文件夹分组</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshot-dark.png" alt="Aperdex 深色主题图库" />
      <br /><sub><b>深色模式图库</b> — 右上角一键切换深浅主题，自动记忆偏好</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshot-search.png" alt="以文搜图结果" />
      <br /><sub><b>以文搜图实测</b> — 输入「小狗」在 0.8 毫秒内精确返回匹配度与画面</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshot-ocr.png" alt="离线 OCR 文字搜图结果" />
      <br /><sub><b>离线文字搜图（OCR）</b> — 直接按会议纪要、发票抬头等图内文字精准召回</sub>
    </td>
  </tr>
</table>

---

## 开箱即用（Windows 绿色免安装版）

普通用户无需配置 Python 或 CUDA：

1. 前往 [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases) 下载最新压缩包：
   - **`aperdex-*-win64-full.zip`** *（推荐，约 973 MB）*：完整离线包，内置绿色 Python 环境、DirectML 显卡加速库及全部视觉/人脸/OCR 模型，解压后断网也能直接用。
   - **`aperdex-*-win64-lite.zip`** *（约 142 MB）*：轻量运行包，体积更小；解压后运行以下两条命令即可补齐本地模型：
     ```powershell
     .\runtime\python.exe scripts\export_model.py
     .\runtime\python.exe scripts\download_aux_models.py
     ```
2. 解压到电脑任意非系统保护目录（建议不要放在 `C:\Program Files` 下）。
3. 双击根目录下的 **`启动照片搜索.bat`**，程序会自动在浏览器打开 `http://127.0.0.1:8765`。
4. 点击右上角 **`+ 添加文件夹`**，在弹出的系统资源管理器窗口里选中你的照片/视频目录，等待后台索引完成即可搜索。

---

## macOS 快速上手（Apple Silicon & Intel）

原生支持 **Apple Silicon（M1–M4 芯片 CoreML 神经引擎 + GPU 加速）** 与 **Intel Mac（处理器模式）**，内置访达（Finder）选目录/定位原片以及 iPhone `.HEIC`/`.HEIF` 照片直接识别：

1. 前往 [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases) 下载 **`aperdex-*-macos-arm64-full.tar.gz`** 离线包（或按下方「从源码运行」用 Python 3.12 启动）。
2. 解压后双击根目录下的 **`启动照片搜索.command`**（首次打开如遇 macOS 未签名安全拦截，可右键该文件选择「打开」，或在解压目录终端执行一次 `xattr -dr com.apple.quarantine .` 放行）。
3. 浏览器会自动打开 `http://127.0.0.1:8765`，点击右上角 **`+ 添加文件夹`** 即可直接调用访达选择相册目录。

> 提示：在 Mac 上也可运行 `python3 scripts/build_macos_release.py` 本地打出自包含的 `.tar.gz` 便携包。

---

## 软件内更新

首次换到支持更新的桌面版后，可在 **能力包 → 软件更新** 查看当前版本、检查更新、关闭自动检查。发现兼容的小版本，点击「立即更新」下载程序代码包，再点击「重启并更新」；不会重新下载模型或重建图库索引。需要换运行环境或桌面壳时，Windows 安装版可在软件内更新安装程序，Windows 便携版和 macOS 则打开发布页。源码或独立脚本运行方式可以检查更新，但需要手动安装。

维护者可参见 [发布与下载镜像配置](packaging/cloudflare/README.md)。

## 升级版本时如何保留已有索引？

所有已建立的图片向量、缩略图、人物聚类和命名备注、OCR 文字均保存在程序根目录的 **`data/`** 文件夹中（包含 `photos.db`、`thumbs/`、`faces/`、`video_thumbs/`）。

升级到新版本时只需三步，不必重新扫图：
1. 关掉正在运行的旧版 Aperdex 终端窗口。
2. 将新版压缩包解压到一个新文件夹。
3. 把旧目录里的整个 **`data/`** 文件夹复制到新目录中，再双击 `启动照片搜索.bat`（Windows）或 `启动照片搜索.command`（macOS）即可无缝续用。

---

## 硬件加速说明

启动时程序会自动按以下顺序选择本地最快的计算设备：

**AMD 锐龙 AI NPU → Windows DirectML 显卡（NVIDIA / Intel / AMD 独显与核显）→ Apple Silicon CoreML（神经引擎与 GPU）→ 处理器（CPU）**

- **网页一键切换**：点击左上角硬件状态胶囊，即可随时在自动选择、NPU、具体独显/核显或处理器之间热切换并自动保存。
- **环境变量指定（可选）**：启动前可设置 `PHOTO_GPU_PREF`（支持 `auto`、`nvidia`、`iris`、`amd`、`integrated`、`discrete`、`cpu`）。
- **AMD 锐龙 7840 / 8845 Phoenix NPU（进阶可选）**：如需开启 12 核 NPU + 核显低功耗协同加速，可在源码环境下运行 NPU 工具链脚本完成本地编译。

---

## 常见问题（FAQ）

<details>
<summary><b>第一次双击启动脚本时，Windows 弹出安全警告怎么办？</b></summary>

由于个人开源项目暂未购买商业代码签名证书，Windows Defender SmartScreen 在首次运行压缩包里的 `.bat` 脚本时可能会提示「Windows 已保护你的电脑」。确认文件来自官方 [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases) 后，点击 **更多信息 → 仍要运行** 即可；所有启动脚本与源码都在本仓库完全公开可审计。
</details>

<details>
<summary><b>真的是 100% 纯离线运行吗？会不会上传我的照片？</b></summary>

完全不会。下载完整离线包后，主检索模型（`Chinese-CLIP`）、人脸检测与识别模型（`YuNet` + `ArcFace`）和文字识别模型（`PP-OCRv4`）全部在本地 `127.0.0.1:8765` 推理。建库与搜索过程中没有任何账号体系、没有任何统计上报，拔掉网线也能完整使用。
</details>

<details>
<summary><b>会修改、重命名或删除我的原始照片吗？</b></summary>

绝对不会。程序对用户添加的照片和视频文件夹全程保持只读，缩略图和检索数据库全部独立存放在 `data/` 下。就算在「瑕疵筛查」或「相似分组」里点击「忽略」或移除文件夹，也只会清理本地索引清单，绝不会动硬盘里的原片。
</details>

<details>
<summary><b>目前支持 macOS（Apple Silicon）或 Linux 吗？</b></summary>

已经支持！**macOS（M1–M4 芯片）** 会自动启用 Apple CoreML 神经引擎与 GPU 加速，Intel Mac 会平稳使用处理器模式，同时支持访达选目录/在访达中显示原文件、`.HEIC`/`.HEIF` 照片解码以及双击 `启动照片搜索.command` 一键启动；Linux 可通过源码在 Python 3.12 环境下运行并纳入日常自动化测试。
</details>

---

## 后续路线图（Roadmap）

- [x] 适配 **macOS（Apple Silicon）** CoreML 硬件加速、访达集成、HEIC 支持与便携打包
- [x] 网页端一键切换 **中 / 英文界面**
- [x] **后台自动监听目录变动**、**能力包按需下载**，以及 **收藏 / 自定义标签 / 批量导出 / 安全移入系统回收站** 整理闭环
- [ ] 提供标准 Windows 安装包与 Winget 安装源，进一步减少首次安全提示
- [ ] 提供更高精度的可选检索模型预设（如 `SigLIP 2`）

遇到问题或有好点子，欢迎通过 [`.github/ISSUE_TEMPLATE`](.github/ISSUE_TEMPLATE) 提交反馈或直接参与贡献！

---

## 从源码运行与二次开发

需在 Windows、macOS 或 Linux 环境下安装 **Python 3.12**：

```powershell
# 1. 创建并激活虚拟环境（Windows 默认安装 DirectML 加速包）
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"

# 2. 导出主视觉/文本模型并下载人脸与 OCR 辅助模型到 models/
.\.venv\Scripts\python.exe scripts\export_model.py
.\.venv\Scripts\python.exe scripts\download_aux_models.py

# 3. （可选）AMD 锐龙 7840/8845 NPU 机型编译 NPU 内核
.\.venv\Scripts\python.exe scripts\setup_iron_npu.py
.\.venv\Scripts\python.exe scripts\compile_npu_kernels.py
.\.venv\Scripts\python.exe scripts\verify_npu.py

# 4. 启动本地网页服务或命令行扫描建库
.\.venv\Scripts\python.exe -m uvicorn app.server:app --host 127.0.0.1 --port 8765
.\.venv\Scripts\python.exe scripts\index_folder.py "D:\Photos" "E:\Travel"

# 5. 构建绿色 Release 压缩包、桌面安装版（Electron）并运行代码检查与测试
.\.venv\Scripts\python.exe scripts\build_release.py --version v1.2.0
cd desktop && npm install && npm start
.\.venv\Scripts\ruff.exe check app scripts tests
.\.venv\Scripts\pytest.exe -q
```

---

## 更新日志与开源许可

- 详细版本变更记录请见 [CHANGELOG.md](CHANGELOG.md)。
- 本项目采用 [MIT License](LICENSE) 开源许可；`.gitignore` 已排除所有个人索引库、缩略图与模型权重文件。
