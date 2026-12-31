# 第三十九轮 · 网络接口解析加固（五）

分支 `parallel/interfaces-hardening5`，基线 `5187c80`。改动限于[接口解析器和读取单测](../../crates/ops-ssh/src/interfaces.rs)、[第五轮集成测试](../../crates/ops-ssh/tests/interfaces_hardening5.rs)和本文。

## 本轮补充的边界

[第四轮](interfaces-hardening4.md)已覆盖主名和别名判重、链路索引、地址度量值、空数组的字节上限和读取中断。本轮继续使用固定只读命令 `env LC_ALL=C ip -j address show`。新增测试只用内存中的假输出，不发起 SSH 请求。返回字段仍为 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。

| 范围 | 本轮检查 |
| --- | --- |
| 主名和别名 | 韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 单独使用、互相组合或只与变体选择符组合时无效。与文字同用时按解码后的原文保留，参与字节计数和整批判重。测试含原文、转义及主名 15、16 字节分界 |
| 地址标签 | `addr_info[].label` 可省略。提供时须为字符串，沿用附加文本的控制字符检查，按 Linux `IFA_LABEL` 的 `IFNAMSIZ` 去掉末尾 NUL 后最多 15 个 UTF-8 字节。允许空字符串及 `net2:1` 形式的标签，冒号和后缀均计入长度。覆盖中文及代理对解码后的 15、16 字节和 128 KiB 单字段 |
| 重复项与层级 | 不同地址可复用标签，标签可与接口名相同，重复地址仍按原顺序保留。同一对象中转义后重名的标签键、队列数键均失败。其他层级的同名字段继续按普通附加字段校验 |
| 收发队列数 | 接口层 `num_rx_queues` 和 `num_tx_queues` 可分别省略，出现时只接受 0 至 4,294,967,295 的无符号 JSON 整数。只检查表示范围，不推断设备能力。覆盖最大值加一、超出 64 位、负数、负零、小数、指数和错误类型 |
| 异常与截断 | 检查第二个接口的队列数、最后一个地址标签的残缺转义和代理对，即使外层数组闭合也须整批失败。含双接口和中文标签的非空数组正好在第 524,288 字节闭合可通过，少右括号或多一字节均失败 |
| 空输出与读取 | 仅有填充符、终端控制序列或将其混入空数组、附于空数组后都失败。读取单测在闭合空数组后添加孤立续字节、过长编码、代理码点或超过 U+10FFFF 的编码。恰好 512 KiB 报格式错误，多一字节优先报超限 |

## 本工作树验证

修改前，前四轮集成测试 **52/52 通过**。第五轮首批 **3/8 通过，5 项失败**，复现了仅含填充符的名称、超长或错误类型标签、负数或非整数类型队列数被接受。修正后连同截断、空输出和非空快照上限三项，新增集成测试 **11/11 通过**。

补齐字节读取单测和别名、空标签断言后，首次整包进程中断，未计入结果。以下数字取自恢复后的完整运行。

| 检查 | 实测结果 |
| --- | --- |
| 接口专项 | 单元 14，五轮集成依次为 14、14、13、11、11，共 **77/77 通过**，已包含在整包中 |
| `ops-ssh` 整包 | 单元 186，60 个集成目标共 682，文档测试 1，共 **869/869 通过**。0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | `cargo build` 通过，退出码 0 |

使用 Rust 和 Cargo 1.101.0，复用主线离线缓存。构建产物、临时目录和模拟数据目录均在本工作树的 `target` 下。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test interfaces_hardening5
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

整包包含已有的本机回环测试。未跑浏览器回归。原生桌面、Windows 真机、真实主机、实际远端 `ip` 输出和真实数据库均未验收。stable 工具链未安装 `rustfmt`，未安装额外组件。

## 本地提交状态

仅对上述三个文件尝试一次本地提交流程。沙箱中的 worktree Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`。改动留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
