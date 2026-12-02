# 部署说明

English version: [View English document](README.md)

CanvasAnvil 以单个 Web 服务部署：一个 Node 进程同时提供静态站点与 `/api/*`。

## 快速开始

| 场景 | 推荐方式 | 命令 |
| --- | --- | --- |
| 直接在主机运行 | Host 部署 | `npm ci && npm run build && npm start` |
| 容器化部署 | Docker Compose（推荐） | `docker compose -f deploy/docker/docker-compose.yml up -d --build` |

默认 Docker 访问地址：

- 主应用：`http://localhost:8001/`

## 目录结构

- `deploy/host/`: 主机/裸机部署脚本和 Nginx 反向代理配置
- `deploy/docker/`: Dockerfile 与 Compose 配置

## Host 部署

1. 构建

Linux/macOS:

```bash
bash deploy/host/build.sh
```

Windows PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File deploy/host/build.ps1
```

或手动执行：

```bash
npm ci
npm run build
```

2. 启动

```bash
npm start
```

生产环境建议使用 `pm2` 或 `systemd` 守护。

主应用监听 `PORT`，默认值是 `8080`。如果主机直接使用 `8001`：

```bash
PORT=8001 npm start
```

3. Nginx（可选）

- 启用 `deploy/host/nginx.conf` 并重载 Nginx
- 已包含 `client_max_body_size 25m`
- 已对 `/api/chat` 配置 `proxy_buffering off`
- 已转发 `/healthz`

## Docker 部署

方式 A：Docker Compose

直接用发布好的镜像（每次打 `v*` 标签由 GitHub Actions 推到 `ghcr.io/codingfeng101/canvasanvil`）：

```bash
docker compose -f deploy/docker/docker-compose.yml pull
docker compose -f deploy/docker/docker-compose.yml up -d
```

或者从当前代码自己构建：

```bash
docker compose -f deploy/docker/docker-compose.yml up -d --build
```

Compose 文件会启动主应用服务：

```yaml
services:
  app:
    ports:
      - "8001:8080"
```

除非确实需要修改容器内部监听端口，否则主应用容器内保持 `PORT=8080` 即可。

方式 B：Docker CLI

```bash
docker build -f deploy/docker/Dockerfile -t canvasanvil/app:latest .
docker run --rm -p 8001:8080 canvasanvil/app:latest
```

## Windows 桌面版

把网页端和本地服务打成一个 Windows 安装包，装在每个人自己的电脑上运行，不经过你的服务器：作品、设置和模型密钥都只在这台电脑上。

```bash
npm run desktop:build
```

先构建网页（`dist/`），再由 `desktop/build.mjs` 把 Electron 入口、打成单文件的服务端、`dist/`、`resources/`、`skill/`、可编辑 PPT 流水线和一份自带的 Python 放进 `build/desktop/app`，用 electron-builder 打包。自带的 Python 是 python.org 的嵌入版加上 `server/recognizer` 和 `scripts/slide-agent` 两份 requirements 的 wheel，用本机 Python 的 pip 装（任意 3.x 带 pip 即可，可用 `PYTHON` 指定），缓存在 `build/desktop-cache`，只有第一次打包会下载。安装包在 `build/desktop/out/CanvasAnvil-Setup.exe`（名字里不带版本号，`releases/latest/download/CanvasAnvil-Setup.exe` 永远下到最新版）。国内网络可先设 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 和 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。

- 按用户安装，不需要管理员权限；没有代码签名，SmartScreen 拦截时点“更多信息 → 仍要运行”。
- 本地服务固定监听 `127.0.0.1:38001`（被占用时依次试 38002–38005）。作品存在这个地址的浏览器存储里，和网页端各存各的，可以用设置里的备份导出 / 导入迁移。
- 服务日志：`%APPDATA%\CanvasAnvil\server.log`。
- 自带 Python，和本机装的 Python 互不影响：上传户型图识别、交付检查、导出可编辑 PPT 都能直接用。
- 交付检查用 Windows 自带的 Edge（或已装的 Chrome）。导出可编辑 PPT 的逐页预览依次用 PowerPoint、WPS 演示、LibreOffice，三者都没有时会提示安装其一。
- 打 `v*` 标签时，GitHub Actions（`.github/workflows/release-desktop.yml`）会在 Windows 上打包，并把安装包、`latest.yml` 和 `.blockmap` 挂到该标签的 Release 上。
- 自动更新：装好的桌面版每次启动会去 GitHub Release 查有没有新版本，有就在后台下载，下载完提示重启更新（选“稍后”则下次退出时安装），作品和设置都保留。只推代码不会推送更新：要先把 `package.json` 的 `version` 加一，再打对应的 `v*` 标签。

## 环境变量

可编辑 PPTX 导出和其它功能一样，用的是用户在「设置 → 模型」里填的文本模型和图片模型（密钥、地址、模型名），随每次导出发给服务端，只在内存里使用；服务端不需要、也不会使用环境变量里的模型密钥。

镜像包含重建脚本、Python 依赖、LibreOffice 和字体。Linux 通过 LibreOffice 导出 PDF，再由 PyMuPDF 生成逐页预览供 QA 使用。Windows 主机继续使用 PowerPoint。两种渲染器的字体和排版可能存在差异，部署后需核对实际导出效果。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | 容器内或主机进程的服务监听端口 |
| `API_BODY_LIMIT` | `25mb` | API 请求体大小限制 |
| `WEB_DIST_DIR` | `./dist` | 前端静态资源目录 |
| `PYTHON` | `python3`（Windows 为 `python`） | 户型识别和 CAD 交付检查用的 Python（需装 `server/recognizer/requirements.txt`） |
| `CHROME_PATH` | 自动查找 | CAD 交付检查用的 Chrome / Edge / Chromium |
| `LISTEN_HOST` | 未设置（监听所有地址） | 只监听某个地址，例如 `127.0.0.1` |
| `RUNS_KEEP_DAYS` | `7` | CAD 交付检查和可编辑导出在 `runs/` 下留的任务文件夹保留几天，开始新任务时清理 |
| `ACCESS_CODE_LIST` | 未设置 | 逗号分隔的访问码，只校验图表对话。注意：设置页目前没有填访问码的地方，设了以后图表对话会被拒绝，暂不建议使用 |
| `DAILY_REQUEST_LIMIT` / `DAILY_TOKEN_LIMIT` / `TPM_LIMIT` | `0`（不限） | 图表对话里每个浏览器每天的请求数、token 数和每分钟 token 数上限，由页面计数 |
| `MAX_OUTPUT_TOKENS` | 未设置 | 图表对话单次回复的输出上限；不设就用服务商自己的上限 |
| `TEMPERATURE` | 未设置 | 图表对话的采样温度 |
| `HTTPS_PROXY` / `HTTP_PROXY` | 未设置 | 服务端访问模型服务时走的代理 |
| `PROMPT_LOG_DIR` | 未设置 | 设置后把图表对话发给模型的提示词写进这个目录的 `llm-prompts.log`，排查用 |
| `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` / `LANGFUSE_BASEURL` | 未设置 | 填了就把模型调用记录发到 Langfuse |

安装依赖（`npm install` / `npm ci`）时会下载一份 draw.io 到 `public/drawio/`，构建时随 `dist` 一起发布，图表画布优先用它，不依赖外网。下面两个变量在安装或构建时生效：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DRAWIO_WAR_URL` | GitHub 上 draw.io 的发布包 | 从别的地址下载 `draw.war`（网络慢时换镜像，也可以是 `file://` 本地文件）；Docker 用 `--build-arg DRAWIO_WAR_URL=...` |
| `CANVASANVIL_SKIP_DRAWIO` | 未设置 | 设为任意值则不下载，画布直接用在线的 draw.io |
| `VITE_DRAWIO_BASE_URL` | 未设置 | 构建时指定 draw.io 地址（例如内网自建的），设置后只用它 |
