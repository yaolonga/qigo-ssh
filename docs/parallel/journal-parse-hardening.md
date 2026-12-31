# 第二十六轮 · 服务日志 JSONL 解析加固

分支 `parallel/journal-parse-hardening`。本路只修改 [journal.rs](../../crates/ops-ssh/src/journal.rs)，新增[边界集成测试](../../crates/ops-ssh/tests/journal_hardening.rs)和本文。没有连接真实主机、数据库或 systemd，也没有读取凭据。

## 现有口径

- 远端命令继续请求 `journalctl --output=json --output-fields=MESSAGE`。`JournalEntry` 只投影 `__REALTIME_TIMESTAMP` 和 `MESSAGE`，时间戳按微秒转为 JavaScript 使用的毫秒，消息原文保留首尾空白。
- 前端按消息开头的 `ERROR`、`WARN`、`WARNING`、`INFO` 和 `DEBUG` 标记做五档本地分级。后端不推断级别，也不把远端优先级写入返回值。
- 若 journalctl 额外返回 `PRIORITY`，解析器只接受单字符 `0` 至 `7`，随后丢弃该字段。空值、负数、两位数、文字和非字符串值都会使整批失败。
- 单元名仍须来自同一连接最近一次成功的服务列表，按完整名称精确匹配并使用原有 ASCII 受限字符集。日志解析不会放宽单元名，也不会接受调用者自带的名称。

## 本轮边界行为

| 输入 | 行为 |
| --- | --- |
| 空输入 | 退出码为零时返回空快照。只有空输入可以在成功时没有末尾 LF |
| 非空末行没有 LF | 整批返回固定错误。这样完整 JSON 在读取器截断于对象边界时也不会被误认为完整响应 |
| 缺少时间戳或时间戳越界 | 整批拒绝，不返回前面已经读到的行 |
| 异常 PRIORITY | 整批拒绝。合法优先级只做格式校验，不参与分级或返回值 |
| 普通 Unicode | 中文、表情和组合字符保留在消息中 |
| 控制字符和不可见格式字符 | 原文或 JSON 转义后的控制字符、行分隔符、双向控制符、零宽格式字符和 BOM 都拒绝 |
| 单行长度 | 按 UTF-8 字节计算，最多 16 KiB，不含 LF。刚好到界可以读取，多一字节整批失败 |
| 重复行和空消息 | 保持远端顺序与重复次数。空的 `MESSAGE` 仍是有效消息 |
| 错误消息 | 继续使用固定中文文本，不回显单元名、日志正文、优先级或远端诊断 |

`JournalEntry::parse_output` 是与桌面读取相同的纯内存入口。它只解析调用者已经提供的文本，不执行命令，不建立网络连接，不写审计或文件。桌面仍通过 `Remote::read_journal` 走原有 SSH 通道。

## 集成测试覆盖

新增测试使用虚构 JSONL，逐项覆盖空输入、末行截断、缺时间戳、合法和异常优先级、普通 Unicode、原文及转义控制字符、不可见格式字符、16 KiB 行界、重复行、空消息、请求行数上限和非零退出码。测试同时确认错误文本不含日志正文或诊断信息。

## 本工作树验证

使用 Rust 和 Cargo stable、项目已有离线缓存、单并发构建和单线程测试。命令从 `crates/ops-ssh` 目录执行。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1
export CARGO_NET_OFFLINE=true
export TMPDIR="$PWD/target/tmp" HOME="$PWD/target/home" HARBOR_SSH_DATA="$PWD/target/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cd crates/ops-ssh
cargo test -p ops-ssh --offline --locked
cargo build -p ops-ssh --offline --locked
```

| 检查 | 实际结果 |
| --- | ---: |
| `cargo test -p ops-ssh --offline --locked --test journal_hardening` | 7/7 通过 |
| `cargo test -p ops-ssh --offline --locked` 单元测试 | 133/133 通过 |
| 同一命令的集成测试 | 132/132 通过，含本轮 7 项 |
| 同一命令的文档测试 | 1/1 通过 |
| 同一命令合计 | **266/266 通过，0 失败，0 忽略** |
| `cargo build -p ops-ssh --offline --locked` | 退出码 0 |
| `git diff --check` | 通过 |

当前 stable 工具链没有安装 `cargo-fmt` 组件，因此没有运行自动格式化。未运行浏览器回归或全量桌面构建。原生桌面、Windows 真机、真实主机、实际 `journalctl` 输出和真实数据库仍未验收。
