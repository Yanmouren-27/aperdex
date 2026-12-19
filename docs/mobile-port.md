# Aperdex Mobile 架构与开发进度

> 当前版本：**`v1.6.0-beta.8`**（`versionCode: 1006008`，`main` 提交 `efa36d0`）  
> 适用平台：Android 10–16（API 29+，ARM64 已集成高通 QNN HTP NPU 运行时；iOS 核心库已可交叉编译，PhotoKit 壳待接入）

## 1. 产品目标与边界

手机直接离线搜索本机相册。照片原件、SQLite 索引、缩略图、人脸特征和 QNN 编译缓存全部留在设备应用沙盒内，不做账号、云端照片同步或桌面配对。仅“检查更新”和用户主动点击下载“离线能力包”时访问网络，且在设置页明确告知。

```text
mobile/ui/（浅色 / 暗房 6 屏 Figma 交互，纯原生 HTML/CSS/JS）
  └─ Tauri 2 IPC（全异步 commands + scan/model events + aperdex:// 私有协议）
       ├─ mobile/src-tauri/android/GalleryPlugin.kt   （MediaStore 分页、Bitmap 安全解码、ORT/QNN 环境初始化、安全区适配）
       ├─ mobile/src-tauri/src/{lib.rs, android_gallery.rs}（PhotoSource 适配器 + async spawn_blocking 命令桥）
       └─ mobile/aperdex-core/                        （纯 Rust 离线引擎）
            ├─ inference.rs（ONNX Runtime 1.31.1 动态加载、高通 QNN HTP 插件 EP + .ctx.onnx 缓存、XNNPACK、CPU 回退）
            ├─ face.rs     （YuNet 640 检测 + Umeyama 对齐 + MobileFaceNet 112 识别 + 防串链聚类）
            ├─ engine.rs   （MobileLibrary 建库、自适应中英语义检索、相似连拍、一键清除人脸数据）
            ├─ packs.rs    （dl.yanmouren.cc / HF / GitHub 多源下载、纯 Rust SHA-256 流式校验、取消与原子提交）
            └─ db.rs       （SQLite WAL + SAVEPOINT 事务 + 版本迁移）
```

**关键目录约束**：
- `mobile/src-tauri/gen/android/` 为 Tauri 生成目录，**禁止手改**；所有 Gradle 依赖、权限、ProGuard 与原生插件变更统一落在 `mobile/src-tauri/android/GalleryPlugin.kt`、`mobile/src-tauri/permissions/` 与 `scripts/patch_android_project.py`。
- `PhotoSource` 是平台相册抽象边界，Rust 核心只处理稳定 `asset_key` 和图像字节，不把 Android content URI 或 iOS `PHAsset` 伪装成本机文件路径。

---

## 2. 当前已完成进度（截至 `v1.6.0-beta.8`）

### A. 端侧语义搜图与人脸聚类正式上线
- **模型包按需下载与安全校验（`packs.rs`）**：
  - `移动语义搜图引擎`（`mobile_core`，~201 MB）：Chinese-CLIP ViT-B-16 动态 INT8（`vision_mobile_int8.onnx` `[1,3,224,224]` + `text_mobile_int8.onnx` `[1,52]` + `tokenizer.json`）。
  - `轻量化人物相册`（`mobile_face`，~14 MB）：`face_det_mobile.onnx`（YuNet `[1,3,640,640]`）+ `face_rec_mobile.onnx`（MobileFaceNet `w600k_mbf`，静态 batch 覆盖 `("None", 1)` -> `[1,3,112,112]`）。
  - 全部模型文件（含可选离线抠图 `cutout_mobile_fp16.onnx`）均已锁定 **FIPS 180-4 SHA-256** 摘要，下载采用单次独立 `.part.<id>` 暂存 + 多文件原子提交，支持中途**取消**与随时**移除**释放空间（同步清理对应 QNN 缓存）。
- **自适应语义阈值与多人物检索（`engine.rs`, `db.rs`）**：
  - 基于真实 Chinese-CLIP INT8 余弦分布校准了分布感知阈值（中英文查询 `"可爱的小狗"` / `"pet"` 精准命中狗图，无关词 `"火箭宇宙飞船"` / `"spaceship"` 稳定归零），语义引擎启用时限制色卡提示仅对纯颜色词生效。
  - 支持多人物交集检索（`person_ids`）、未命名人物顺序编号（`人物 1`、`人物 2`）、删除/撤权同步清理磁盘 `face_*.jpg` 头像，并提供一键**清除本机人脸数据**（`clear_face_data`，撤回相册权限后仍可执行，带扫描互斥与 `face_data_epoch` 并发保护）。

### B. 高通 QNN HTP 专有 NPU 驱动适配与真机实测
- **官方运行时与 16 KB / FastRPC 打包（`patch_android_project.py`, `GalleryPlugin.kt`）**：
  - 集成 Maven Central 官方 `onnxruntime-android:1.31.1`、`com.qualcomm.qti:onnxruntime-android-qnn:2.9.0` 与 `com.qualcomm.qti:qnn-runtime:2.53.0`（覆盖 Hexagon HTP `V68/V69/V73/V75/V79/V81/V85` Stub & Skel，剔除 32 位 ABI、`libQnnDsp*`、`libQnnGpu.so`）。
  - 启用 `useLegacyPackaging = true`（满足 FastRPC 通过 `ADSP_LIBRARY_PATH` 读取解压后的 `*Skel.so`，同时将 ARM64 安装包压缩至 **95.70 MB**），全部 AArch64 CPU `.so` 通过 16 KB ELF 对齐（`PT_LOAD p_align = 0x4000`）及 `zipalign -c -P 16 4` 校验。
  - 清单声明可选 `<uses-native-library android:name="libcdsprpc.so" android:required="false" />` 与 `libadsprpc.so`，补全 R8 `proguard-rules.pro` 保护规则。
- **上下文缓存、内存优化与安全回退（`inference.rs`, `face.rs`, `engine.rs`）**：
  - 严格区分 `QNNExecutionProvider.backend_path` 与 `backend_type` 互斥参数；非 QNN 会话显式设置 `AutoDevicePolicy::PreferCPU` 防止回退误选 NPU；候选引擎先探活再发布（45 s 编译超时取消器），失败自动降级 `QnnHtp → XnnpackCpu → Cpu` 并记录指纹黑名单。
  - 编译落盘 `.ctx.onnx` 后立即释放编译器会话再以 `htp_context_init_acceleration=1` 热加载，并自动清理旧系统指纹遗留的 `.ctx.onnx`（由 `QNN_CACHE_LOCK` 串行保护）。
- **骁龙 8 Elite（荣耀 `PPG-AN00` / `QTI SM8750` / Android 15）实机基准结果**：
  - 4 个模型 **100% 单子图全量卸载到 Hexagon HTP V79（零回退）**：
    - 视觉 64×64 自检：**8.0–9.1 ms** vs XNNPACK **82.4–92.3 ms**（**10.3×**）
    - 完整 JPEG 图像编码：**19.55 ms/张** vs **100.78 ms/张**（**5.15×**）
    - 文本语义编码：**2.74 ms/次** vs **25.64 ms/次**（**9.36×**），端到端搜图 **2.7–3.2 ms**
    - 人脸检测+识别：**21.61 ms/张** vs **88.58 ms/张**（**4.10×**）
    - 10 张测试图全流程建库（解码 + 缩略图 + CLIP + 人脸 + SQLite + 聚类）：**269.1 ms**
  - 内存与加载实测：编译后释放编译器 IR 使常驻 `VmRSS` 从 **1,625 MB 降至 563 MB（-1,062 MB / -65.3%）**，峰值 `VmHWM` 降至 **1,485 MB**；二次带缓存启动仅 **2.09 s**（`VmRSS 445 MB`）。
  - 精度一致性：中英文搜图 Top-1 与 XNNPACK **10/10 完全一致**，人脸特征余弦 **0.9798–0.99996**，精确聚出 2 位人物。

### C. Android 15 兼容与 6 屏前端打磨
- 修复 `ContentResolver.loadThumbnail()` 返回 `Bitmap.Config.HARDWARE` 导致 `compress()` 抛 `IllegalStateException` 的崩溃（拷贝为 `ARGB_8888` 并加 `ImageDecoder` 兜底）；守护空 `VOLUME_NAME`；Tauri 数据库命令全部改为 `async fn + spawn_blocking` 杜绝 ANR。
- 修复搜索框重开残留、纯人物名搜图返空、中文输入法 `isComposing` 误触、筛选双点跳图、色卡筛选无法退出（新增 `#activeFilterChip`）、归档集丢失 `cover_face_id`、Tauri 报错显示 `undefined`、Android 隐藏引擎切换器等问题，补齐 55 项中英双语与 `prefers-reduced-motion`。
- 已通过 Android 15 模拟器（`AperdexTest35`）全流程实测（冷启动 1.7 s、实网下载 215 MB 模型包 SHA-256 校验、搜图/人物/详情/整理/暗房/英文/清除人脸/返回键 0 崩溃）、Playwright 18 项端到端测试、以及多轮独立 `codex-review`。

---

## 3. 数据与隐私约束

- 照片字节、缩略图、向量、人脸头像和 QNN 缓存仅存应用私有目录，`allowBackup="false"` 禁止云备份，移除 ONNX Runtime 可选遥测组件（`ai.onnxruntime.TelemetryInitializer`）。
- 撤回相册权限时隐藏图库统计与扫描文件名，但仍允许进入设置页执行**清除本机人脸数据**或管理能力包。
- 清理页仅移除 Aperdex 本地索引和缩略图，不删除系统相册原件。

---

## 4. 本地与 CI 测试 / 构建命令

在仓库根目录使用 PowerShell 7 运行（需 Python 3.11+、Node 22、Rust、JDK 21、Android SDK & NDK r28+）：

```powershell
# Rust 核心测试（默认 + 真模型 ort-runtime）& Clippy
cargo test --manifest-path mobile/Cargo.toml
cargo test --manifest-path mobile/Cargo.toml --features ort-runtime
cargo clippy --manifest-path mobile/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path mobile/Cargo.toml --features ort-runtime --all-targets -- -D warnings
cargo check --manifest-path mobile/src-tauri/Cargo.toml

# Python / UI / Cloudflare Worker 检查
ruff check app scripts tests
pytest -q
node --check mobile/ui/mobile.js
node --test packaging/cloudflare/worker.test.mjs

# 本地构建签名预览 APK（自动执行 patch_android_project.py、zipalign -P 16 4 与 apksigner verify）
pwsh -File scripts/build_mobile_apk.ps1 -ToolsRoot D:\tools\aperdex-android
# 真机快速单架构构建：
pwsh -File scripts/build_mobile_apk.ps1 -ToolsRoot D:\tools\aperdex-android -Targets aarch64
```

- 默认本地预览产物：`dist/android/Aperdex-<版本>-android-preview.apk` 与 `.sha256`（含 `arm64-v8a` + `x86_64`，由本机 DPAPI 预览密钥签名）。
- CI 正式构建发布：`.github/workflows/build-mobile.yml`（通过 `workflow_dispatch` 触发 `version=mobile-v<版本>` 与 `publish_release=true`，自动产出 ARM64 签名 APK、Native 压缩包与 `SHA256SUMS.txt`）。

---

## 5. 下一步待办 TODO

1. **修复未装语义包时切换 NPU 的提示与单人物包 NPU 联动（P1）**：
   - 未下载 `mobile_core`（201 MB）前点击「高通 NPU」，前端不再误弹“已切换引擎：处理器兼容模式”，改为清晰提示偏好已保存、下载模型包后即启用 NPU；
   - `engine.rs::publish_verified_engines` 加载人脸模型时传入用户请求的 `requested_backend` 而非轻量视觉引擎的 `Cpu`，让仅安装 14 MB 人物包也能直接跑高通 NPU。
2. **真机 App `untrusted_app` 沙箱全链路复核（P1）**：在连线真机上安装 CI 正式包，实测下载 `mobile_core` + `mobile_face` 并抓取应用沙箱内 `AperdexNPU` / `aperdex-qnn` 日志，验证完整端到端 QNN HTP 启动与缓存命中。
3. **CI Gradle 依赖缓存（P2）**：在 `.github/workflows/build-mobile.yml` 增加 Gradle 缓存，避免每次拉取 248 MB `qnn-runtime` AAR 触发 Maven Central HTTP 429 临时失败。
4. **Android EXIF 补齐与前端细节收口（P2）**：
   - 在 `GalleryPlugin.kt` 通过 `ExifInterface` 读取相机/镜头/曝光元数据随 `PhotoAsset` 传给 Rust（解决 `edge=1024` 重编码丢失 EXIF 的问题）；
   - 修复空收藏/跨页归档在 `resolveArchivePhotos()` 回退展示 24 张无关近照的问题；持久化 `theme`/`lang` 到 `localStorage`；将 `#cleanupDrawer` 纳入 Android 返回键栈。
5. **商店上架合规、后台任务与 iOS 闭环（P2–P3）**：
   - 锁定稳定 `compileSdk`/`targetSdk`（35/36 而非预览版 37）、移除未适配 TV 的 `LEANBACK_LAUNCHER`、显式加 `-Wl,-z,max-page-size=16384` 链接参数并补齐 Play Store AAB 签名配置；
   - 接入 Android WorkManager + 真实电量/温度广播，随后推进 iOS PhotoKit + CoreML 适配。
