# 第四十轮 · 连通性检测加固（五）

分支 `parallel/reachability-hardening5`，基线 `475301a`。改动限于[连通性模块](../../crates/ops-ssh/src/reachability.rs)、[第五轮集成测试](../../crates/ops-ssh/tests/reachability_hardening5.rs)和本记录。

[第四轮](reachability-hardening4.md)已覆盖零端口、重复字段、IPv6 流信息与作用域、地址流结束及到期检查。本轮保留第一跳校验顺序、零预算行为、六个返回字段、超时和并发上限。没有新增写操作、远端命令、依赖或公开接口。

## 复现与修正

改动前第四轮集成测试 **9/9 通过**，第五轮 **4/9 通过**。其中两项失败涉及入口显示名，两项涉及未指定地址，一项涉及同一端点重复尝试。修正后第五轮 **9/9 通过**。

- **入口显示名**　`checkedName` 拒绝速记格式控制符 U+1BCA0–U+1BCA3 和 Unicode 默认可忽略的保留码点 U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF、U+E01F0–U+E0FFF。即使用于正常速记排版，也会提示「检测入口名称无效」。旧配置不改写。补充变体选择符 U+E0100–U+E01EF 仍可随正文保留。
- **未指定地址**　部分系统可能把未指定的目标地址连到本机。探测跳过解析结果中的 `0.0.0.0`、`::` 和 `::ffff:0.0.0.0`，包含带作用域的结果。期限内全被跳过时返回 `dns`，有效端点之后的无效项不改变已有结果。入口字面量的语法检查保持原样。
- **同一端点**　单次探测按规范化 IP、端口和作用域去重。IPv4 与它的无作用域 IPv4 映射 IPv6 地址只尝试一次，按首次出现的原地址调用连接回调，保留其流信息。不同作用域、不同端口、IPv4 兼容 IPv6 和 NAT64 地址仍分别尝试。若映射地址先出现，即使尝试失败也不会再用同一端点的 IPv4 形式重试。

## 新增边界

探测不读取 SSH 命令输出。新增测试使用内存中的假入口 JSON、地址迭代器、模拟连接结果和可控剩余时间，不访问存储、DNS 或套接字。

| 边界 | 实测行为 |
| --- | --- |
| 异常与截断 | 入口名称结尾放入孤立续字节、过长 NUL 编码、代理码点、超过 U+10FFFF 的编码或残缺的二至四字节字符，即使保留闭合引号和完整后续字段，仍无法解码。有效端点返回 `UnexpectedEof` 后遇到未指定地址和流末尾，保留 `other`，不再取下一项 |
| Unicode 与长度 | 4 个速记控制符分别验证原文和恰好在第 128 字节结束的转义代理对。逐一检查 3,769 个保留码点单独出现及夹在正文中的情况。240 个补充变体选择符与文字合计 128 个 UTF-8 字节时通过，129 字节拒绝。字面反斜杠序列仍按普通文字处理 |
| 数值 | 未压缩 IPv6 的内嵌 IPv4 四段逐一换成 255、256、负数、超过 `u64` 的整数和空段。只有 255 通过，即使预算为零也先校验 |
| 空结果与重复项 | 仅含未指定地址的结果不触发回调。端口 65535 的 IPv4 和映射地址按两种先后顺序分列在端口 1 的端点两侧，只回调前两项，保留第二项的 `refused`。另测作用域 1 与 `u32::MAX`、原生 IPv6 回环及首次成功后不再取地址 |
| 共用期限 | 单测每取一项扣 1 ns，两个有效端点之间夹有未指定地址和映射重复项。预算 4 ns 时取到末项恰好超时，预算 5 ns 时把剩余 1 ns 交给末项并成功 |

## 离线验证

Cargo 和 rustc 均为 1.101.0。沿用[第三轮的环境设置](reachability-hardening3.md#离线验证)，只借用主线 `.local/cargo/registry` 的 `cache` 和 `index`。本工作树的 `target/` 存放独立 Cargo 主目录、构建产物、临时文件和假数据。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening5
cargo test --manifest-path "$manifest" --offline --locked --lib reachability::tests::
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening --test reachability_hardening2 --test reachability_hardening3 --test reachability_hardening4
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 连通性专项 | 单元 18 项，五轮集成分别为 8、8、12、9、9 项，合计 **64/64 通过**。本轮新增 1 项单元、9 项集成。专项已计入整包 |
| `ops-ssh` 整包 | 单元 190 项、64 组集成 717 项、文档 1 项，合计 **908/908 通过**。0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

整包保留既有本机回环与套接字对测试。未连接外部主机或数据库。原生桌面、Windows 真机、真实主机、真实跳板和真实数据库均未验收。未跑浏览器回归。当前工具链缺少 rustfmt，未运行自动格式检查。

**本地提交**　仅对开头列出的三个文件尝试一次。沙箱中的 Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128。三份改动保留在工作树中，未暂存、未提交、未重试、未推送，未纳入 `node_modules` 软链。
