<div align="center">

# Aperdex

**搜画面、搜文字、搜人物，不上云，只在你的电脑上。**

[English](README.md) · **简体中文** · [官方网站](https://aperdex.yanmouren.cc)

[![Release](https://img.shields.io/github/v/release/Yanmouren-27/aperdex?style=flat-square&color=111111)](https://github.com/Yanmouren-27/aperdex/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Yanmouren-27/aperdex/ci.yml?branch=main&style=flat-square)](https://github.com/Yanmouren-27/aperdex/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-111111.svg?style=flat-square)](LICENSE)

<br />

![Aperdex](site/assets/og.jpg)

</div>

Aperdex 是运行在 Windows 和 macOS 上的本地离线相册检索工具。直接读取你电脑里现有的文件夹，在本机建一次索引，几万张照片、截图和视频都能在毫秒内搜到——不上传云端、不需要账号，也不复制或改动原文件。

---

## 主要功能

- **搜画面、人物与视频**：用大白话中英文搜画面，也可以在搜索框里直接点一位人物头像再叠关键词；搜视频能直接跳到对应那一秒播放。
- **截图与文字独立归类**：屏幕截图、票据和聊天记录自动与实拍照片分开，搜图内任意关键词直达，点开大图即可一键复制文字。
- **色卡找图、收藏集与离线抠图**：点一个色点找出同色系照片；搜索结果或选中照片可随手存进跨文件夹收藏集（不复制原文件）；可选装离线抠图能力包，本地一键导出透明图。
- **人物归类与关系图谱**：本机自动识别人物、按相似度推荐「疑似同一人」批量合并，并根据合照生成可缩放拖动的人物关系图谱。
- **连拍整理与选片**：支持相似照片成组与搜图折叠、最多 4 张 100% 并排细节对比、快捷键打星/标废（`1–5`、`X`），以及虚焦/过暗/过曝/闭眼筛查。清理时只移入系统回收站，不永久删除。
- **顶栏自定义与深浅主题**：顶栏入口可自由勾选增减（图库、人物、截图与文字、收藏集、整理、视频、相似分组、瑕疵筛查），按自己的习惯组合。
- **多格式与相机信息**：支持 JPG、PNG、WEBP、BMP、iPhone HEIC/HEIF、常见视频格式，以及索尼、佳能、尼康、富士等 10 种主流相机 RAW 原片（与同名 JPG 自动叠放）；大图展示相机机身、镜头、曝光参数、画面色卡和离线地点。
- **按需能力包与软件内更新**：核心搜图装完即可断网运行；人脸、图内文字、离线抠图、二次元识别均可在「设置 → 能力包」随时安装或卸载。兼容小版本可在软件内直接更新。

---

## 下载与安装

前往 [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases/latest) 下载对应安装包：

- **Windows（64 位）**：`Aperdex.Setup.<版本>.exe`（安装版）或 `Aperdex.<版本>.exe`（免安装便携版）。
- **macOS（Apple 芯片）**：`Aperdex-<版本>-arm64.dmg`。

首次打开后，在「设置 → 能力包」下载核心搜图模型（约 720 MB），随后点击 **`+ 添加文件夹`**（或直接勾选自动发现的照片文件夹）即可开始离线使用。

### 从源码运行

需要 **Python 3.12**（Windows 10/11 64 位或 macOS）：

```bash
git clone https://github.com/Yanmouren-27/aperdex.git
cd aperdex
python -m venv .venv
# Windows: .venv\Scripts\activate   |   macOS/Linux: source .venv/bin/activate
pip install -e ".[dev]"
uvicorn app.server:app --host 127.0.0.1 --port 8765
```

启动后浏览器访问 `http://127.0.0.1:8765`。

---

## 本地数据与硬件

- **只读不碰原片**：绝不移动、改名或复制硬盘里的原始文件；移除文件夹时仅清理本地索引。
- **数据透明可控**：索引数据库、缩略图和人脸缓存全部保存在本地 `data/` 目录，可随时点击顶栏 **`离线`** 查看占用或一键清除本地人脸数据。
- **自动硬件加速**：按本机硬件自动选择 Windows 显卡、Apple 芯片、可选锐龙 AI NPU 或处理器，可在 **设置 → 后台与性能** 中随时切换。
- **可选局域网访问**：如需在家中局域网查看，可在启动前设置 `APERDEX_ALLOW_LAN=1`（建议同时设置 `APERDEX_ACCESS_TOKEN`）。

---

## 升级与开发

- 桌面版兼容更新可在 **设置 → 软件更新** 直接完成，不影响已有模型和图库索引（维护者部署镜像见 [packaging/cloudflare/README.md](packaging/cloudflare/README.md)）。
- 本地检查命令：

```bash
ruff check app scripts tests desktop/scripts
pytest -q
```

---

## 开源协议

[MIT](LICENSE)
