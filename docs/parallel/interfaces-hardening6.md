# 第四十二轮 · 网络接口解析加固（六）

分支 `parallel/interfaces-hardening6`，基线 `89ed244`。改动限于[接口解析器](../../crates/ops-ssh/src/interfaces.rs)、[第六轮集成测试](../../crates/ops-ssh/tests/interfaces_hardening6.rs)和本文。

[第五轮](interfaces-hardening5.md)已覆盖填充符、地址标签、队列数和闭合数组后的非法 UTF-8。本轮沿用固定只读命令 `env LC_ALL=C ip -j address show`，新增测试只把内存假输出交给 `NetworkInterface::parse_output`。IPC 仍只返回 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。

## 新增边界

| 范围 | 验证内容 |
| --- | --- |
| Unicode | 对齐[第四十轮字符范围](../../README.md#快照中的不可见字符)，新增 3,769 个默认可忽略的保留码点和 U+1BCA0–U+1BCA3 四个速记格式控制符。主名原文、别名 JSON 转义逐一覆盖这 3,773 个码点。抽查附加键值、收发计数键、地址标签和接口说明。夹在正文中也拒绝，包括正常速记排版。U+E0100 和 U+E01EF 仍可随文字保留 |
| 接口说明 | 接口层 `ifalias` 可省，出现时须为字符串。按 Linux `IFALIASZ` 为结尾 NUL 预留一字节，解码后最多 255 个 UTF-8 字节。覆盖中文、代理对、255 与 256 字节分界、128 KiB 长字段、控制字符和错误类型。允许空串、空格、斜杠和冒号 |
| 重复与层级 | 说明可跨接口复用或与主名相同，不参与 `ifname`、`altnames` 判重。同一对象里 `ifalias`、`min_mtu`、`max_mtu` 解码后重复键均失败。地址或嵌套对象内同名字段仍按附加字段检查 |
| MTU 上下限 | 接口层 `min_mtu`、`max_mtu` 可分别省略。各自只接受 0 至 4,294,967,295 的 JSON 无符号整数，当前 `mtu` 仍要求非零。覆盖上限加一、超出 64 位、负数、负零、小数、指数和错误类型。只校验表示范围，不比较三者大小或推断设备能力 |
| 异常与截断 | 在第二个接口的说明和上限字段内按 UTF-8 字符边界截出 47 个不完整前缀，全部整批失败。另测外层闭合时的残缺代理对、转义及数字 |
| 空输出与总长度 | 仅含新增不可见字符、混入空数组或附在其前后都失败。合法空数组仍返回零项。含 255 字节说明的数组恰好 524,288 字节时通过。将说明中的 `/` 改写为 `\/` 后解码结果相同，原始输出多一字节触发超限，去掉一个前导空格后恢复成功 |

## 本工作树验证

修改前，前五轮集成测试 **63/63 通过**。第六轮首跑 2/9，发现假数据全局替换误造了重复键。限定为首次替换后，原解析器 **3/9 通过**，其余 6 项复现不可见字符、错误类型或过长说明、异常 MTU 上下限被接受。修正后 9/9，补齐截断、空输出和原始字节上限后 **12/12 通过**。

| 检查 | 实测结果 |
| --- | --- |
| 网络接口专项 | 单元 14，六轮集成依次为 14、14、13、11、11、12，合计 **89/89 通过**，已包含在整包结果中 |
| `ops-ssh` 整包 | 单元 198，72 个集成目标共 795，文档测试 1，合计 **994/994 通过**。0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | `cargo build` 通过，退出码 0 |

使用 Rust 和 Cargo 1.101.0，借用主线离线缓存。构建、临时文件和模拟数据使用本工作树的 `target`。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test interfaces_hardening6
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

整包包含已有的本机回环测试。本轮未运行浏览器回归。原生桌面、Windows 真机、真实主机、实际远端 `ip` 输出和真实数据库均未验收。stable 工具链未安装 `rustfmt`，未安装额外组件。

## 本地提交状态

仅对上述三个文件尝试一次本地提交流程。沙箱中的 worktree Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未执行后续 `git commit`。改动留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
