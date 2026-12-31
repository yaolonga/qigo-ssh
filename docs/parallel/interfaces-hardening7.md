# 第四十五轮 · 网络接口解析加固（七）

分支 `parallel/interfaces-hardening7`，基线 `b85dad8`。仅改[解析器](../../crates/ops-ssh/src/interfaces.rs)、[第七轮集成测试](../../crates/ops-ssh/tests/interfaces_hardening7.rs)和本文。

[第六轮](interfaces-hardening6.md)已覆盖接口说明、MTU 上下限及 3,773 个不可见码点。本轮沿用固定只读命令 `env LC_ALL=C ip -j address show`。新增测试只把内存假输出传给 `NetworkInterface::parse_output`，不执行命令。返回字段仍为 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。

## 新增边界

| 范围 | 检查与结果 |
| --- | --- |
| Unicode 非字符 | 对齐[监听端口](ports-hardening6.md)，在 JSON 解码后拒绝 U+FDD0–U+FDEF 和 17 个平面末尾各两个码点。主名原文和别名转义各遍历 66 个码点，另抽查接口说明、地址标签、嵌套键值和收发计数键。相邻合法字符和字面反斜杠序列保留。用 Node 的 Unicode 16.0 属性 `Noncharacter_Code_Point` 逐个标量核对，66 个吻合，0 差异 |
| 链路引用名 | 接口层 `link`、`master` 可省略。出现时按主接口名校验，解码后限 1–15 个 UTF-8 字节。原文与代理对转义各测 15 和 16 字节，另测 128 KiB 单字段。拒绝空名、空白、单独填充符与选择符组合、控制字符、双向控制符、错误类型等 |
| 重复与层级 | 引用不占用主名或别名，可跨接口复用，也可指向后续接口或快照外的目标。四个新增字段在同一对象中与转义后同名的键重复会整批失败。在地址和其他嵌套对象中仍当作普通附加字段 |
| 模式引用计数 | 接口层 `promiscuity`、`allmulti` 可分别省略。提供时只接受 0–4,294,967,295 的 JSON 整数。检查上限、上限加一、超出 64 位、负数、负零、小数、指数及错误类型。计数不决定管理状态，仍只看 `flags` 的 `UP` |
| 异常与截断 | 在第二个接口的转义键、中文引用名、代理对及计数字段中按 UTF-8 字符边界截出 52 个不完整前缀，全部拒绝。即使外层闭合，残缺转义、孤立代理项或未写完的数字也使整批失败 |
| 空输出与总长度 | U+10FFFF 单独出现或混入空数组均失败。空数组以空格补足 524,288 字节时返回零行，最后四个空格换成 U+10FFFF 后报格式异常，再加一字节优先报超限 |

## 本工作树验证

中断前，前六轮集成测试 **75/75 通过**。原解析器运行第七轮 **6/12 通过**，另外 6 项复现非字符、过长或无效的引用名、计数越界或错误类型被接受。修正后第七轮 **12/12 通过**。

| 检查 | 实测结果 |
| --- | --- |
| 网络接口专项 | 单元 14，七轮集成依次 14、14、13、11、11、12、12，合计 **101/101 通过**，已计入整包 |
| `ops-ssh` 整包 | 单元 209，84 个集成目标共 901，文档测试 1，合计 **1,111/1,111 通过**。0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | `cargo build` 通过，退出码 0 |

Rust 和 Cargo 1.101.0，单并发，借用主线离线缓存。在本工作树根目录复验可用以下命令。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test interfaces_hardening7
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

整包含已有本机回环测试。未运行浏览器回归，原生桌面、Windows 真机、真实主机、实际远端 `ip` 输出和真实数据库均未验收。stable 工具链缺少 `rustfmt`，未安装组件。

## 本地提交状态

仅对上述三个文件尝试一次本地提交流程。沙箱将工作树的 Git 元数据挂载为只读，`git add` 无法创建 `index.lock`，退出码 128。后续 `git commit` 未执行。三个文件保留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
