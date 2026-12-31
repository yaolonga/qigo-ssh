# 第四十一轮 · ops-ssh 审计记录加固（五）

分支 `parallel/audit-hardening5`，基线 `f41b429`。对照[第四轮记录](audit-hardening4.md)和前四轮测试后，本轮只改[审计文本校验](../../crates/ops-ssh/src/audit.rs)，新增[快照集成测试](../../crates/ops-ssh/tests/audit_hardening5.rs)。沿用文件格式、两代读取窗口、排序和锁。未新增写操作。

## 复现与修正

改动前第四轮专项 **10/10 通过**，第五轮专项 **5 项通过、5 项失败**。两项失败涉及原文及转义的不可见字符，三项涉及带引号或空白的标记、URI 中的密码和旧批量字段末尾的标记。修正后第五轮 **10/10 通过**。

- 对齐[服务状态](services-hardening5.md)和[监听端口](ports-hardening5.md)，增查 4 个速记格式控制符 U+1BCA0–U+1BCA3，以及 3,769 个默认可忽略的保留码点 U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF、U+E01F0–U+E0FFF。与正文同用的补充变体选择符 U+E0100–U+E01EF 仍按原文保留。
- 匹配显式敏感标记时，仅在副本中合并连续空白、将全角冒号和等号转为半角。支持键名末尾的单双引号、分隔符前的空白和 `apiKey` 拼写。另检查 URI 中主机前的用户信息是否含密码分隔符。单有端口号或路径中的 @ 不会触发该项检查。
- 解码后先检查全文，再按原文的 UTF-8 字节数截短普通摘要。来源、类别、动作或摘要命中时跳过整行，连接 ID、连接名、片段名和文件名分别省略。已有写入路径复用标签校验。合法速记排版和恰好含标记的普通名称也可能被拦截。该规则只能识别部分显式格式，无法保证任意自由文本无秘密，旧文件仍为明文。

## 新增边界

专项只在本工作树 `target/` 的临时目录内构造两代假 JSONL。每次通过 `AuditLog::read` 读取，核对当前路径和字节数，并逐字节比对两代原文。敏感样例用拼接生成，检查序列化快照中没有假数据标记。

| 输入 | 实测结果 |
| --- | --- |
| 逐个遍历新增的 3,773 个码点，另测 JSON 转义、字面反斜杠和相邻码点 | 包含新增码点的必需文本使该行无效。可选标签无论仅含不可见内容还是夹在正文中都被省略。普通摘要在显示上限后的转义控制符同样生效 |
| 带空白、单引号、双引号或全角分隔符的标记，以及有用户名或空用户名的带密码 URI | 快照中没有假数据标记。保留普通说明文字和仅含用户名、端口及路径的 URI |
| 旧导入摘要和广播名单在 64 KiB 后出现标记 | 不安全的导入整行跳过，广播只省略连接名。恰好 64 KiB 的安全摘要和 64 KiB 加 1 字节的安全 ID 原样保留 |
| 两端的补充变体选择符分别使用 JSON 代理对，覆盖 128 / 129 和 1,024 / 1,025 字节 | 到界保留。超限来源、类别或动作使该行无效，超限标签省略。截短普通摘要时留下 1,020 字节正文及省略号，未切开四字节字符 |
| 当前代为空，旧代混有缺字段、空串、空值和错误类型 | 空来源合法。可选标签缺失、为 null 或空串的三条事件均保留且等值，布尔值或数字不能充当标签 |
| 完整对象后紧跟另一对象的逐字节截断片段、NUL、残缺 BOM 或 UTF-8 | 坏行不贡献事件。坏行之后和另一代的三条重复记录均保留 |
| 时间、进程 ID、大小和耗时的键末字母使用转义，数值取上限、上限加一、负数、显式正号、指数或极小小数尾数 | 只有四项都取合法整数上限的事件保留。转义键与原键重复且值分别为零和上限时整行跳过 |
| 恰好 5 MiB、5 MiB 加 1 字节，以及窗口前有未闭合对象前缀 | 到界可读首尾两行。即使窗口起点恰好出现完整对象，被裁掉数组或对象前缀的首行仍跳过，两代各自的末行保留 |

## 离线验证

在本工作树根目录使用 stable Rust 1.101.0 和主线 Cargo 缓存。第四轮专项在修正前执行，第五轮专项在修正前后各执行一次。

```sh
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test audit_hardening4
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test audit_hardening5
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

修正后专项、离线开发构建和整包测试的退出码均为 0。下表按整包测试的实际输出计数，专项不重复累计。

| 检查 | 实测结果 |
| --- | --- |
| 离线开发构建 | `dev` 通过 |
| 单元测试 | 198/198 通过 |
| 审计集成测试 | 原审计 17、第一轮 22、第二轮 7、第三轮 10、第四轮 10、第五轮 10，共 6 组，76/76 通过 |
| 其他集成测试 | 62 组，675/675 通过。含审计共 68 组，751/751 通过 |
| 文档测试 | 1/1 通过 |
| **整包合计** | **950/950 通过，0 失败、0 忽略、0 过滤** |

整包含既有本机回环测试。当前 stable 工具链没有 rustfmt，未安装组件。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机和真实数据库均未验收。
