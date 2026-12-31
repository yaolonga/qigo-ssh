# 第三十八轮 · ops-ssh 审计记录加固（四）

分支 `parallel/audit-hardening4`，基线 `87d41cb`。对照[第一轮](audit-hardening.md)、[第二轮](audit-hardening2.md)和[第三轮](audit-hardening3.md)，本轮只调整[审计文本校验](../../crates/ops-ssh/src/audit.rs)，补充[快照集成测试](../../crates/ops-ssh/tests/audit_hardening4.rs)。沿用 JSONL 字段、文件锁、排序、轮转和两代读取窗口，未新增写操作。

## 复现与修正

改动前新增专项 **6 项通过、4 项失败**。修正后 **10/10 通过**。四处失败对应原文中的格式字符、截断位置之后的转义控制字符、仅含填充符等不可见字符的字段，以及被填充符隔开的显式敏感标记。

- **格式字符**　对齐[服务日志](journal-hardening3.md)，逐个检查高棉文 U+17B4–U+17B5 和埃及象形文字格式控制符 U+13430–U+1343F，共 18 个码点。来源、类别、动作和摘要命中时跳过该行，连接 ID、连接名、片段名和文件名命中时单独省略。整段解码后检查，普通摘要超出显示上限的部分也要检查。相邻码点和字面反斜杠转义文本保留。使用这些码点的合法排版文字也可能被拦截。
- **空白字段**　对齐[进程名](processes-hardening4.md)，韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 不能单独或仅与空白、连接字符、变体选择符一起充当类别、动作、摘要或可选标签。空来源仍兼容。与正文混用时保留原文，按原始 UTF-8 字节计量。
- **敏感标记**　匹配现有显式标记时在副本中忽略这五个字符，覆盖普通摘要截短前的全文及超过 64 KiB 的旧广播名单。被填充符隔开的来源不会取得 MCP 身份。既有写入路径复用同一标签校验。该检查可能误拦普通名称，也不能识别任意秘密。

## 新增边界

专项仅在本工作树的临时目录放置合成 JSONL 字节，通过 `AuditLog::read` 读取。每次读取均核对当前文件路径和实际字节数，并比对两代文件原文。

| 假输出 | 实测快照 |
| --- | --- |
| 同一实例依次读取两代有效、两代零字节、两代损坏和恢复后的记录 | 中间两次均为空。孤立 CR、NEL、行段分隔符不会将同一坏行拆成两条。嵌套值、孤立代理项和截断的代理对仅影响该行，随后两条相同事件均保留 |
| 两代混有非法 UTF-8，一代恰好 5 MiB，另一代仅在末尾 LF 前多一个 CR | 恰好到上限时首尾记录均保留。多一字节时仅丢弃被裁去前导空格的首行。将窗口前一字节换成 LF 后首行可读 |
| 五种填充符分别参与 128 / 129 和 1,024 / 1,025 字节的字段 | 上限处原样保留。超限动作使该行无效，超限标签整项省略，普通摘要保留 1,021 字节再加 `…` |
| 15 个字段逐项追加同值、首字母经 Unicode 转义的重复键 | 重复键所在行均跳过，夹在坏行前后及另一代的三条等值完整事件均保留 |
| 同毫秒取时间上界和进程 ID 上界，大小和耗时分别使用相邻的大整数 | 两代顺序稳定，Rust 快照与 JSON 数字精确保留 2⁵³、2⁵³ + 1、`u64::MAX - 1` 和 `u64::MAX`。未验证前端数值精度 |
| 桌面来源的时间、进程 ID、文件大小和耗时分别注入上限加一、超大负数、正负下溢指数和残缺指数 | 坏行逐条跳过。即使快照最终会省略桌面来源的耗时，也须先通过数值检查。两条取各自上界的有效行均保留 |

## 离线验证

在本工作树根目录借用主线 Cargo 缓存，构建、测试和临时数据均放在本工作树的 `target/`。仅运行 `ops-ssh`。

```sh
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test audit_hardening4
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

修复后专项、开发构建和整包测试退出码均为 0。专项计入整包，未重复累加。

| 检查 | 实测结果 |
| --- | --- |
| 离线开发构建 | `dev` 通过 |
| 单元测试 | 183/183 通过 |
| 审计集成测试 | 原审计 17、第一轮 22、第二轮 7、第三轮 10、本轮 10，共 66/66 通过 |
| 其他集成测试 | 51 组，569/569 通过。含审计共 56 组，635/635 通过 |
| 文档测试 | 1/1 通过 |
| **整包合计** | **819/819 通过，0 失败、0 忽略、0 过滤** |

整包含既有本机回环测试。原生桌面、Windows 真机、真实主机和真实数据库均未验收。未运行浏览器回归或 Tauri 构建。当前 stable 工具链缺少 rustfmt，未安装组件。
