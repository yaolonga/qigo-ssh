# 第四十五轮 · 文件系统容量解析第七轮加固

分支 `parallel/filesystems-hardening7`，基线 `b85dad8`。核对[第六轮记录](filesystems-hardening6.md)和前六轮用例后，在[文件系统解析器](../../crates/ops-ssh/src/filesystems.rs)补充名称校验和读取单测，新增[假输出集成测试](../../crates/ops-ssh/tests/filesystems_hardening7.rs)。固定只读命令、六列格式、容量算法、限额和错误文案保持不变，未增加写操作。

## 复现与修复

修复前首批集成测试 **1/4 通过**。来源和挂载点夹入 U+FDD0、4,096 字节的来源末尾换成 U+FFFE 时，解析器均接受了整份快照。相邻合法码点的对照用例通过。

来源和挂载点现在拒绝 **66 个 Unicode 非字符**，包括 U+FDD0–U+FDEF 以及 17 个平面各自最后两个码点。这些码点能通过 UTF-8 解码。任一名称命中即整批报字段异常，即使远端实际使用了这样的名称。用 Node.js 22.14.0 的 Unicode 16.0 `Noncharacter_Code_Point` 属性逐个核对所有 Unicode 标量值，结果与校验范围一致。

## 新增边界

| 场景 | 实测行为 |
| --- | --- |
| 名称与判重 | 在三行快照的中间一行，来源和挂载点各遍历 66 个非字符，均整批失败。U+FDCF、U+FDF0、U+1FDD0 和各平面的倒数第三个码点按原文保留。字面量 `\uFDD0`、`\U0010FFFF` 不解码。重复原路径仍报重复 |
| 字段和行长 | 行长保持 16 KiB，来源和挂载点均为 4,096 字节时，末尾 U+FFFD 通过。任一末字换成等长的 U+FFFE、U+FFFF 或使字段增至 4,097 字节的 U+10FFFD 均失败。仅增加一个列间空格使行长超限也失败 |
| 异常和截断 | 完整快照后接第二份快照的 92 个非空截断前缀，均报未收到完整列表。第二份完整时也拒绝整批。读取刚满 512 KiB 遇到一次 `Interrupted` 后继续读，正常结束可返回原字节，追加一个 NUL 则先报超限 |
| 空输出 | 零字节和仅表头加结束标记两种情况下，退出码 0、124、126、127、255 各加减 256 后均报通用查询失败，不按低八位归类 |
| 数值与控制字符 | 重复路径上的合法行总量为最大安全整数，已用加可用恰好多 1 KiB，报重复。四个数值字段逐列换成负数、混入 NUL，或将容量改为 9,007,199,254,740,992 KiB、使用率改为 101%，均先报字段异常 |
| 取整 | 总量 100 KiB、已用和可用合计 101 KiB。已用从 1 到 100 KiB 逐一验证，仅对应的整数百分比通过，上下各偏 1 个百分点均失败 |
| 条数和总长 | 512 KiB 内第 2,048 条路径重复，来源末尾为 U+10FFFD 时报重复，换成 U+10FFFF 先报字段异常。保持字节数不变，将该异常行移到第 2,049 条先报条数超限。再追加一个 NUL 先报总量超限 |

## 离线验证

沿用[第五轮的隔离环境](filesystems-hardening5.md#本工作树离线验证)。Rust/Cargo 1.101.0 stable，`CARGO_TARGET_DIR=$PWD/target`，`CARGO_HOME=$PWD/target/cargo-home` 仅链接主线 `.local/cargo/registry` 的 `index` 和 `cache`。设置 `CARGO_BUILD_JOBS=1`、`RUST_TEST_THREADS=1`、`RAYON_NUM_THREADS=1`，关闭增量构建和开发、测试调试信息。机器重启中断了最初的编译，恢复初期只读沙箱使 Cargo 无法打开构建锁（退出码 101）。下列结果只统计恢复写权限后的完整运行。

```sh
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib filesystems::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test filesystems_hardening7
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 修复后实测结果 |
| --- | --- |
| 单独运行 | 文件系统单测 **14/14**（过滤其他模块 196 项），第七轮集成 **9/9**，退出码均为 0 |
| 离线开发构建 | `cargo build` 通过，退出码 0 |
| 文件系统专项 | 单测 14，七轮集成 14 + 10 + 10 + 10 + 9 + 9 + 9 = 71，合计 **85/85 通过**，已计入整包 |
| `ops-ssh` 整包 | 单元 210/210，84 组集成 898/898，文档测试 1/1，共 **1,109/1,109 通过**。失败、忽略、过滤均为 0，退出码 0 |

新增测试仅使用内存假输出，未执行本机或远端 `df`。整包沿用既有本机回环测试。当前工具链未安装 `rustfmt`。未跑浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机及实际远端 `df` 输出、真实数据库均未验收。

**本地提交**　沙箱内 Git 元数据只读，`git add` 无法创建 `index.lock`（退出码 128）。按指定身份对上述三个文件尝试一次 `git commit --only`，两个新文件未进入索引，提交失败（退出码 1）。三份改动留在工作树，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
