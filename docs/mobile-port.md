# Aperdex Mobile Port (Rust Core + Tauri 2)

Aperdex 移动端采用 **Rust 零 Python 原生核心 (`mobile/aperdex-core`) + Tauri 2 移动端外壳 (`mobile/src-tauri`) + 触控暗房界面 (`mobile/ui`)** 架构，全离线运行在 iOS 和 Android 设备上。

## 架构概览

- **`mobile/aperdex-core/`**：独立 Rust 核心库（同时输出 `rlib` / `cdylib` / `staticlib`），包含：
  - 内置 SQLite WAL 本地照片数据库（零系统依赖）
  - EXIF 自动旋转、相机/镜头/曝光参数与 GPS 提取、清晰度评估与缩略图缓存
  - CIE Lab 5 色卡提取与感知色差按色找图
  - 纯 Rust WordPiece 分词器（直接兼容 `models/tokenizer.json`）
  - 硬件加速抽象与开机 1 秒自检自动回退（iOS CoreML / Android 端侧加速 / 移动图形加速 / 多核低功耗）
  - 机身温控与充电状态感知调度（微热降速、过热暂停、仅充电后台补全）
  - C-ABI (`include/aperdex_core.h`) 与 Android JNI 桥接
- **`scripts/export_mobile_models.py`**：桌面模型转移动端静态形状（`[1,3,224,224]` / `[1,52]`）与 INT8/FP16 量化导出流水线，输出带 SHA-256 校验的 `mobile-model-manifest.json`。
- **`mobile/ui/`**：专为手机单手操作重构的暗房界面（底部 4 Tab：照片 / 人物 / 清理 / 设置；筛选底部抽屉 + 无文字干扰色卡圆点；全屏滑动看图与连拍清理）。
- **`mobile/src-tauri/`**：Tauri 2 Android / iOS 应用壳配置与相册权限声明。

## 本地快速验证

```powershell
# 1. 运行 Rust 核心单元测试与代码检查
cargo test --manifest-path mobile/Cargo.toml
cargo clippy --manifest-path mobile/Cargo.toml --all-targets -- -D warnings

# 2. 启动 Rust 编译的移动端实时预览服务（http://127.0.0.1:8766）
cargo run --manifest-path mobile/Cargo.toml --bin aperdex_mobile_preview -- --photos <照片目录> --seed-people

# 3. 导出移动端量化模型清单
python scripts/export_mobile_models.py --models-dir models --out-dir mobile/models --target all --quantize int8
```

## Android / iOS 打包发布

GitHub Actions 工作流 `.github/workflows/build-mobile.yml` 已配置自动构建：
- `aperdex-core-android-arm64`：`aarch64-linux-android` 的 `libaperdex_core.so` 与 `aperdex_core.h`
- `aperdex-core-ios`：`aarch64-apple-ios` / `aarch64-apple-ios-sim` 的 `libaperdex_core.a` 与 `aperdex_core.h`

本地打包完整 APK / IPA 时，安装 Android SDK / NDK（或 macOS Xcode）与 Tauri CLI 后执行：

```bash
cd mobile
cargo tauri android init   # 合并 src-tauri/permissions/AndroidManifest.permissions.xml
cargo tauri android build --apk

cargo tauri ios init       # 合并 src-tauri/permissions/Info.plist.permissions.xml
cargo tauri ios build
```
