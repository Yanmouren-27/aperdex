# Aperdex Mobile 本地图库后端

## 产品目标

手机直接搜索这台设备有权访问的相册。照片原件、索引数据库和缩略图都留在设备本地。当前阶段不做账号、云端照片存储、桌面配对或跨设备同步。应用更新和用户主动下载的模型资源属于独立网络功能，必须在界面上说明。

## 后端边界

```text
移动界面
  └─ Tauri commands / progress events
       └─ MobileLibrary（Rust）
            ├─ PhotoSource（平台相册适配器）
            ├─ 统一图片解码、元数据合并、特征提取
            └─ SQLite + 本地缩略图
```

`PhotoSource` 是平台适配边界。它负责运行时授权、分页列举资源、稳定资源 ID、资源版本、按需读取分析尺寸图像、系统缩略图和用户打开查看时的原图，以及用户明确发起的删除。Rust 核心只接收资源描述和图像字节，不把 Android content URI 或 iOS `PHAsset` 标识伪装成本机路径。

`PhotoAsset` 携带资源 ID、相册、文件名、大小、修改版本、拍摄时间、方向、尺寸和系统可提供的 EXIF 元数据。图像自身的 EXIF 优先，缺失字段由系统图库元数据补齐。位置数据只用于本机索引，权限和展示仍需由产品设置明确控制。

## 当前代码状态

Rust 核心负责本地索引和查询。

- `mobile/aperdex-core/src/types.rs` 定义 `PhotoSource`、权限状态、分页结果和路径无关的 `PhotoAsset`。
- `MobileLibrary::index_asset` 与 `index_source` 可按稳定资源 ID 入库，并按资源版本跳过未变化项目。
- `decode_photo_bytes` 支持从内存图像数据解码，不要求文件路径。
- SQLite 增加来源类型、资源 ID 和内容版本字段，并为旧文件索引补数据迁移。
- 测试使用内存相册 provider 验证资源 ID、图库元数据补齐、索引和重复扫描跳过。

Android 预览版已接入系统相册。安装后可直接搜索本机照片，无需运行电脑端服务。

- `mobile/src-tauri/android/GalleryPlugin.kt` 通过 MediaStore 分页读取图片，以存储卷名和媒体 ID 标识资源。Android 10 至 12 请求读取外部存储，Android 13 起请求图片权限，Android 14 起支持只选择部分照片。只在用户点击选择照片时请求授权。
- `mobile/src-tauri/src/android_gallery.rs` 实现 `PhotoSource`。分析图最长边为 1024 像素，列表优先使用应用内缩略图，缺失时读取系统缩略图。大图按需打开，部分格式或超大文件会降采样预览。图像通过进程内文件描述符传输。
- `mobile/src-tauri/src/lib.rs` 将授权、扫描进度、检索、时间线、收藏、评分和索引移除接到前端。Android 不使用目录遍历。未授权时设置仍可打开，图库统计、相册名和扫描文件名均隐藏。
- `mobile/ui/` 使用浅色双列布局。选择照片后自动建库，每次加载 120 项。可通过设置重新扫描。应用重新进入前台会复核授权范围，部分授权会先核对可见 ID 并移除已不在授权范围内的索引和缩略图。

撤回所有权限时保留应用私有索引并停止读取。变更部分授权时，移出选择范围的照片会失去应用内收藏、评分等索引记录。清理页仅移除索引和缩略图，原件仍保留在系统相册，后续扫描可重新收录。预览版不提供系统原图删除。

还需处理两项基础问题：

1. 搜索特征目前使用 `LightweightVisionTextRunner` 的手工视觉与文本特征。ONNX Runtime runner 是可选 feature，应用启动路径没有加载移动模型。正式宣传语义搜索前，必须接上实际模型并用设备照片建立小型质量集验证。
2. 索引线程目前是应用进程内线程。后台续跑、系统挂起恢复、低电量和热状态读取还没有使用 Android/iOS 的原生任务机制。

## 重构阶段

### A. Android 相册闭环

已在 Android 10 和 Android 15 的 x86_64 模拟器上验证安装与图库读取。测试图库使用人工生成的 JPEG、PNG 和 WebP 样例。后续需在 ARM64 实体机上验证厂商相册、外置存储卷、大图库耗电和真实 HEIF 原片显示。

### B. iOS 相册闭环

接入 PhotoKit 授权状态与受限图库选择。用 `PHAsset.localIdentifier` 作为本机稳定 ID，通过 PhotoKit 读取缩略图与分析图像。处理授权范围变化、原件在 iCloud 的情况、元数据补齐以及资产删除/变更。不要依赖沙盒 `Pictures` 目录。

### C. 真实端侧搜索

确定可分发的图像与文本模型、量化格式和许可。实现真实运行时装载、嵌入维度及模型版本校验、索引版本迁移和低内存降级。以中英文真实场景查询测量 Recall@K、首批索引耗时、增量索引速度、单次查询延迟和电量/温升。

### D. 生命周期与可靠性

前台优先完成首次建库。后台工作按系统允许的时段分批执行，保存分页游标并可恢复。应用回前台时重新检查图库授权和媒体变化。删除照片默认只从 Aperdex 索引移除，系统相册删除必须二次确认并走平台 API。

### E. iOS 接入与双端验收

两端 provider 共用 Rust 核心契约，但授权和系统任务逻辑分别实现。发布门槛包含真实 Android 与 iPhone 设备验证，Windows 预览或 Rust 测试不能替代相册权限、缩略图和后台任务验证。

## 数据与隐私约束

- 照片字节、缩略图、向量和人物/收藏等索引数据默认仅存在应用沙盒。
- 不把照片或 EXIF/GPS 上传到账号或服务端。
- 原图访问失败、权限变更和部分授权都要作为正常状态呈现，不静默扩大扫描范围。
- 用户明确确认后才调用系统相册删除。只移除索引不应删掉原片。
- 索引需要记录来源和模型版本，以便模型更换时可控地重建。

## Windows 本地构建与验证

在仓库根目录用 PowerShell 7 运行。需要 Python 3.9+、Node.js、npm、Rust、Android SDK 和 NDK、JDK 21。工具目录下使用 `jdk/<JDK 文件夹>`、`sdk/build-tools/<版本>` 和 `sdk/ndk/<版本>`。也可以设置 `JAVA_HOME`、`ANDROID_HOME`、`NDK_HOME` 并省略 `-ToolsRoot`。

```powershell
& "$HOME\.cargo\bin\cargo.exe" test --manifest-path mobile/Cargo.toml
python -m pytest tests/test_mobile_port.py -q
node --check mobile/ui/mobile.js
& "$HOME\.cargo\bin\rustup.exe" target add aarch64-linux-android x86_64-linux-android
.\scripts\build_mobile_apk.ps1 -ToolsRoot D:\tools\aperdex-android
```

构建脚本初始化 Tauri Android 工程，并通过 `scripts/patch_android_project.py` 安装相册插件、启动图标与权限。请修改受版本管理的插件源文件，生成目录 `mobile/src-tauri/gen/android/` 会被重新写入。

默认输出为 `dist/android/Aperdex-<版本>-android-preview.apk` 和同名 `.sha256` 文件。单个 APK 含 arm64-v8a 与 x86_64，最低版本 Android 10（API 29）。脚本用本机预览密钥签名，执行签名和 16 KB ZIP 对齐检查。预览密钥位于当前用户的 `.android/aperdex-preview`，密码由 Windows DPAPI 保护。请勿将密钥、密码文件或生成的工程提交到仓库。覆盖安装需要相同包名和签名，其他来源的构建可能使用不同的签名。
