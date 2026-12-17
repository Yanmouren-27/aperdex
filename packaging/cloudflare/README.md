# Aperdex 下载镜像

Worker 只转发 `Yanmouren-27/aperdex` 的公开 GitHub Release 资源（桌面安装包、更新清单及移动端公开离线模型 `/mobile-models/v1/*`），不接收用户图库、登录信息或任意上游 URL。发布时只需上传 GitHub，不需要再向镜像手工同步一份。客户端先访问镜像，失败再访问 GitHub。Cloudflare 的线路不等于中国大陆 CDN，实际速度需测量，不保证比 GitHub 快。

## 首次上线

在仓库根目录执行（PowerShell）：

```powershell
npx.cmd --yes --package wrangler@4.171.0 wrangler login
npx.cmd --yes --package wrangler@4.171.0 wrangler whoami
npx.cmd --yes --package wrangler@4.171.0 wrangler deploy --dry-run --config packaging/cloudflare/wrangler.jsonc
npx.cmd --yes --package wrangler@4.171.0 wrangler deploy --config packaging/cloudflare/wrangler.jsonc
```

登录的 Cloudflare 账户必须管理 `yanmouren.cc`。部署前在控制台确认 `dl.yanmouren.cc` 没有承载其他服务，不要删除或覆盖已有 DNS 记录来强制部署。`wrangler.jsonc` 使用 Worker Custom Domain；不需要把 Cloudflare 凭据写在仓库里。

## 发布与验收

- **第一次迁移**：没有更新器的旧构建，需手工安装一次支持更新的桌面版（`1.5.0`）。macOS 要使用 Electron 桌面构建；用 `.command` 打开的旧独立包不会因此获得自动重启能力。
- **日常更新**：同步 `app/version.py` 和 `pyproject.toml` 的程序版本。仅当旧桌面壳仍能运行这版代码时，才保留 `MIN_SHELL_VERSION`；涉及 Python 运行时、依赖、Electron、preload 或原生能力变更时，提高最低壳版本。对旧壳可用的小包只包含 `app/`，不包含模型和用户数据。数据库变更还需保持回退兼容；代码回退不恢复数据库。
- **GitHub 发布**：从目标提交运行 Build Desktop Installers。工作流验证三平台测试和发布资产，组装完整的 GitHub 草稿；只有勾选 `publish_release` 才会在上传成功后发布。不要用相同版本号替换已经公开的资产。Windows 安装版尝试差分下载，旧安装包、块映射或 Range 请求无法使用时允许整包下载。Windows 便携版和未签名 macOS 构建的外壳升级仍走下载页。
- **线上验收**：从上一版桌面应用确认检测、说明、下载进度、重启及索引保留。再从 Windows 安装版验收一个要求升级壳的版本；故意让测试镜像不可用，确认客户端能回退到 GitHub。

使用已发布的实际版本检查镜像：

```powershell
$version = '1.5.0'
curl.exe --fail --silent --show-error https://dl.yanmouren.cc/latest.json
curl.exe --fail --silent --show-error "https://dl.yanmouren.cc/shell/v$version/latest.yml"
curl.exe --fail --silent --show-error -D - -o NUL -H 'Range: bytes=0-127' "https://dl.yanmouren.cc/shell/v$version/Aperdex.Setup.$version.exe"
```

预期前两条返回清单；最后一条返回 `206` 和 `Content-Range`。如果 GitHub 还未发布对应资源，镜像返回 `404` 是正常的，不能算作端到端验收。
