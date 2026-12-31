# 第二十五轮 · WSL 发行版列表解析加固

分支 `parallel/wsl-parse-hardening`，基线 `783fde6`。本路只改 [WSL 解析器](../../crates/ops-core/src/wsl.rs)，新增[假输出集成测试](../../crates/ops-core/tests/wsl_hardening.rs)和本文。无新依赖、进程调用、提权或写操作。Docker 列表、容器 ID 和发行版参数白名单保持原样。

## 调用边界

[Windows 桌面端](../../src-tauri/src/main.rs)仍负责执行 `wsl.exe --list --verbose`、解码和处理英中「未安装发行版」提示。桌面端继续把已解码的文本交给 `parse_distros(&str)`，因此会使用本次的分列与校验逻辑。核心库新增的 `parse_distros_bytes(&[u8])` 可直接解析原始列表字节，桌面端尚未调用这个入口。

两个入口均按列举顺序返回名称、原始状态、WSL 版本和默认标记。状态保留大小写及本地化原文。[前端](../../src/wslDocker.ts)按完整字段识别运行和停止状态，只有识别为运行中的发行版才自动查询 Docker。解析器不替用户选择默认项。

## 边界处理

| 输入 | 行为 |
| --- | --- |
| 原始字节 | 严格解码 UTF-8 或 UTF-16LE。优先按 BOM 选择编码，无 BOM 时若出现 NUL 则按 UTF-16LE 解码，仍需整表通过校验。只去掉 UTF-16LE 末尾的 NUL 终止符。拒绝 UTF-16BE BOM、奇数长度的 UTF-16LE、孤立代理项、坏 UTF-8 和解码后夹在字段中的 NUL |
| 文本与表头 | 只允许开头一个 BOM，支持 LF、CRLF，跳过空行。首个非空行可为英文大写、简体或繁体中文表头。空输出和只有表头返回空列表 |
| 名称与状态 | 名称仍限 128 个字符，首字符为 ASCII 字母、数字或原有范围的汉字，后续还允许点、连字符、下划线和单个内部空格。状态最多 128 个 UTF-8 字节，保留 `rUnNiNg`、`Not Running` 等原文 |
| 列边界 | 名称与状态用制表符或至少两个空格隔开时，两列内部可含单空格。无填充时仅接受单词名称、单词状态与版本各用一个分隔符连接。若只有版本前有多格填充，也按歧义拒绝 |
| 默认项与重复项 | 支持行首星号紧贴名称或留空格，全表至多一个。名称按 ASCII 忽略大小写查重，最多 256 行发行版，版本只收 `1` 或 `2` |
| 长度与控制字符 | 原始输入和解码后送入文本解析器的内容各限 512 KiB。单行按 UTF-8 计最多 1,024 字节，含填充，不含行尾 LF 或 CRLF。清理空白前先检查空行、表头和数据行。仅空格和制表符可作横向空白，拒绝内嵌 BOM、控制符、双向控制符及零宽空格等不可见字符 |

任意一行非法，整批返回固定错误，不回显原始行。旧实现会把 `Beta Not Running 2` 解释为名称 `Beta Not`、状态 `Running`，可能触发错误的自动查询。现在该行报错，`Beta  Not Running  2` 仍保留完整状态。缺少状态的 `Dev Box\t\t2` 也会报错，避免把目标截成 `Dev`。

## 本工作树验证

2026-12-30，Linux x86_64，Rust 和 Cargo 1.101.0。只用内存假数据。按顺序执行以下命令。

```bash
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1
export RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
cargo test -p ops-core --offline --locked --test wsl_hardening
cargo test -p ops-core --offline --locked
cargo build -p ops-core --offline --locked
cargo build -p ops-core --offline --locked --release
```

| 检查 | 实际结果 |
| --- | --- |
| 改动前 | 原有 WSL 单测 10/10 通过。首批 9 项文本集成测试 6 通过、3 失败，复现超长空白行、垂直制表符和多词状态误分列。后续单独复现缺失状态截短目标 |
| 最终专项 | 新增 15/15 通过，涵盖上述边界，含 1,024/1,025 字节、128/129 个名称字符、128/129 个状态字节、256/257 行和 512 KiB 上限 |
| 最终 `ops-core` 测试 | 单测 43 通过、1 忽略，集成 15 通过，文档测试 0 项。合计 **58 通过、0 失败、1 忽略**。专项已计入，忽略项为原有本机 Linux 采样 |
| 开发与发布构建 | `dev`、`release` 均退出 0，产物在本工作树 `target/` |

当前工具链未装 `rustfmt`，未执行自动格式检查。未跑浏览器回归。Windows 目标编译、Windows 真机、本地化实机输出、原生桌面、实际 WSL 与 Docker、真实主机和真实数据库均未验收。

**提交状态**　仅对本路三个文件尝试一次暂存并本地提交。Git 元数据只读，`git add` 无法创建 `index.lock`，退出 128，后续 `git commit` 未执行。未重试、未推送，三个文件保留在工作区，未收取 `node_modules` 软链。
