# 第十二轮 · Windows 本机 WSL 与 Docker

分支 `parallel/wsl-docker`，基线 `c25eef1`。从底部状态栏的 **WSL** 打开「本机 WSL 与 Docker」，小窗显示方盒图标。无需 SSH 会话。原有远端「容器」面板、终端和 MCP 权限保持原样。

## 改动清单

| 文件 | 内容 |
| --- | --- |
| `crates/ops-core/src/lib.rs`、`crates/ops-core/src/wsl.rs` | 一行模块声明、纯文本解析、参数白名单及 10 项单元测试，无新依赖 |
| `src-tauri/src/main.rs` | 4 个命令与注册、平台分支、解码、进程读取及限额 |
| `src/api.ts`、`src/preview.ts` | 本机发行版、容器、日志类型、调用签名和内存演示 |
| `src/App.tsx`、`src/WslDocker.tsx` | 状态栏入口、独立对话框、分栏滚动、筛选、刷新、日志与终端入口 |
| `src/wslDocker.ts`、`scripts/test-wsl-docker.mjs` | 发行版选择与状态、容器分类与排序、文本筛选、日志显示及 11 项 Node 测试 |
| `docs/parallel/wsl-docker.md` | 本路验收与整合记录 |

## 使用与边界

- 默认选择带星号的发行版，无默认项则选首项。刷新发行版会重新列举，优先保留仍存在的选择。已识别为运行中的发行版自动查询 Docker。已停止或状态未知时，点击「读取容器」或「进入终端」可能启动发行版。状态取自上次列举，启动后可手动刷新。
- 按名称、镜像、完整 ID 的片段、端口、状态或说明搜索，运行中优先，再按名称自然顺序和 ID 排列。切换发行版时清空旧内容并忽略迟到回复。返回容器列表保留当前筛选。
- 浏览器演示中，Ubuntu-24.04 有 3 个假容器。搜索 `8080` 可定位 local-api。local-cache 演示空日志，local-build 演示两路输出。「开发环境」无容器。选 Debian 或 Legacy 后点击「读取容器」，分别演示守护进程未启动和缺少 CLI。「进入终端」只显示模拟回执。
- 桌面端仅 Windows 启用。其他系统的 4 个命令均返回「当前平台不支持 WSL」提示。Windows 从系统目录调用 `wsl.exe`，使用独立参数，未接受自由命令、附加选项、任意日志行数或自定义主机。

| Tauri 命令 | Windows 行为 |
| --- | --- |
| `list_wsl_distros` | `wsl.exe --list --verbose`。调用层处理 UTF-16LE、末尾 NUL 和 UTF-8，解析层识别 BOM、英中表头、空行、星号、状态、WSL 1 / 2 |
| `list_wsl_containers` | `wsl.exe -d <发行版> --exec docker --host=unix:///var/run/docker.sock ps --all --no-trunc --format <固定模板>`。直接执行 Docker，跳过发行版 shell。依次输出 ID、Names、Image、State、Status、Ports，用制表符分隔，保留空端口 |
| `read_wsl_logs` | 使用相同的发行版、Docker CLI 和套接字，固定 `logs --tail 100 <完整 ID>`。成功时分别展示 stdout 和 stderr，不推断两路事件的合并时序。日志按纯文本显示，保留换行与制表符，处理 ANSI 颜色和控制字符 |
| `open_wsl_terminal` | 使用 `CREATE_NEW_CONSOLE` 启动 `wsl.exe -d <发行版>`，不附加命令。回执只代表已请求创建独立控制台，无法确认交互 shell 已就绪 |

发行版名最长 128 个字符，首字符限 ASCII 字母、数字或支持的汉字，后续还允许点、连字符、下划线和单个内部空格。容器 ID 必须为 64 位小写十六进制。重复项、重复默认标记、歧义分列、超限或不支持的行使整批读取失败。最多 256 个发行版、2,048 个容器。固定本地套接字，未覆盖 rootless 或自定义套接字。

列表和日志读取使用阻塞工作线程，最长等待约 15 秒，并发读取两路输出，合计超过 512 KiB 则拒绝结果。非零退出不回显进程诊断。日志可能含敏感业务文本，本面板不持久化、不转发、不写入 SSH 终端或审计。任意用户手动在独立终端输入的操作受其本机账户权限约束。

## 验证记录

2026-12-30，在本工作树套用根目录 HANDOFF 复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，`CARGO_BUILD_JOBS=2`。Node.js 22.14.0，npm 10.9.2，Rust 1.101.0 stable，Linux x86_64。只使用假数据和回环预览，未连接运维主机。

| 命令或专项检查 | 实际结果 |
| --- | --- |
| `cargo test -p ops-core --locked --offline` | 44 项中 43 通过、0 失败，按默认设置忽略 1 项本机 Linux 采样。新增 WSL 测试 10/10 通过，含中文、空表、重复与非法行、注入字符、完整 ID、IPv6、空端口、UTF-8 字节上限和行数上限 |
| `node --experimental-strip-types --test scripts/test-wsl-docker.mjs` | 11/11 通过，失败、取消、跳过和待办均为 0 |
| `PKG_CONFIG_PATH="$PWD/.local/gui/pkgconfig" cargo check --offline --locked --manifest-path src-tauri/Cargo.toml` | Linux 默认配置通过，覆盖非 Windows 分支和 Tauri 命令注册 |
| `npm run build` | 默认运行通过 TypeScript 后，在共享只读 `node_modules/.vite-temp` 遇到 EROFS。仅为这次复验给 Vite 子进程追加 `--configLoader runner` 后，原 npm 脚本退出码 0。Vite 6.4.6 转换 127 个模块，生成 6 个产物 |
| 临时 `rustc --test` 假进程检查 | 9/9 通过。在 Linux 从本次命令源码提取两个平台模块，用替身接收 Windows 创建标志，测试构建目录下的假进程核对参数。覆盖不支持提示、UTF-16LE 和 UTF-8、坏编码、字段映射、参数拒绝、双管道、合计超限、诊断隔离和 15 秒超时。此检查未编译 Windows 目标 |
| Chromium 143.0.7499.0 生产预览专项 | 演示交互与 14 次模拟 IPC 通过，无额外 IPC。覆盖 4 个发行版、筛选、刷新、两路日志、空日志、Esc 关闭、模拟终端、不支持、缺 WSL、无发行版、Docker 故障、失败重试、迟到回复及长文本 |
| 750×520 布局 | dark、light、ink、jade 四套主题的对话框可用区均为 703×436，容器列表为 455×248。页面、顶栏、底栏和对话框宽高均无溢出。长行和日志在各自区域换行、纵向滚动 |

构建复验可直接执行等价的两步。最后一次 `npm run build` 通过仅作用于本次命令的 `NODE_OPTIONS` 导入内存脚本，匹配 Vite 的 build 子命令时追加同一加载器参数。未更改构建脚本、依赖清单、锁文件或共享软链。

```bash
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build --configLoader runner
```

本工作树起初没有交接所述缓存。离线 Cargo 首次缺少 serde_json，常规下载超时，关闭 HTTP 多路复用后按锁文件获取依赖。校验 Ubuntu noble 签名索引与包哈希后只将所需 pkg-config 元数据提取至 `.local/gui/pkgconfig`，未安装系统包。浏览器依赖用 `npm install --offline=false --ignore-scripts --no-audit --no-fund --no-save --package-lock=false --prefix "$PWD/.local/browser" puppeteer-core@24.43.1 @sparticuz/chromium@143.0.4` 放在本工作树。专项脚本通过标准输入运行，复用 `scripts/preview-browser.mjs` 的回环预览并临时使用 runner，未修改共享检查脚本，未跑全量浏览器回归。

## 合并注意事项与未验收项

- 主线整合时保留 App 的导入、对话框类型、底栏按钮和挂载点，合并 API 四个签名、预览分支、Rust 命令与注册表及 `pub mod wsl;`。App 显式使用 `./WslDocker.jsx` 解析到 TSX，以免在大小写不敏感的文件系统优先命中 `wslDocker.ts`。
- 初版顶栏入口会在 1024 等宽度引起换行。移到底栏后在高度 520，宽度 750、940、981、990、1024、1161、1200、1300、1360 复验，9/9 顶栏单行、底栏无溢出且 WSL 按钮中心可点击。样式复用已有类与主题变量。
- 未改 README、HANDOFF、样式表、远端 Docker 或其他并行文件。不要收取 `node_modules` 软链、缓存与构建产物。
- Windows 目标编译、Windows 真机、原生桌面、真实 WSL 及 Docker、实际控制台交互、真实主机和打包均未验收。后续在 Windows 核对系统目录查找、发行版本地化输出、启动已停止发行版、默认套接字权限、日志驱动及独立终端的焦点和输入。

**提交状态**　已按以上 10 个文件显式排除 `node_modules`，执行一次暂存与指定身份提交的组合命令。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，后续 commit 未执行。按要求未重试。HEAD 保持 `c25eef1`，5 项修改和 5 个新文件均在工作区，未暂存。合并时需一并收取新文件。
