# 第四十二轮 · 文件系统容量解析第六轮加固

分支 `parallel/filesystems-hardening6`，基线 `89ed244`。对照[第五轮记录](filesystems-hardening5.md)及前五轮测试，本轮只改[文件系统解析器](../../crates/ops-ssh/src/filesystems.rs)的名称检查，补充字节读取单测和[假输出集成测试](../../crates/ops-ssh/tests/filesystems_hardening6.rs)。固定只读命令、六列格式、容量算法、限额和错误提示均保持不变，未增加写操作。

## 复现与修复

原有文件系统单测 **12/12 通过**。新增集成首批 **5/8 通过**。三项失败分别复现了 U+2065 让看似空白的来源段通过、U+1BCA0 夹在来源正文中通过，以及 4,096 字节的挂载点末尾混入 U+E01F0 仍被接受。修复时另补一项总字节数与退出码优先级测试。

来源和挂载点增查下列 **3,773** 个码点，任一命中即整批失败。用 Node.js 22.14.0 的 Unicode 16.0 属性表逐码点核对了范围。

- 默认可忽略的保留码点共 3,769 个，覆盖 U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF 和 U+E01F0–U+E0FFF。
- 速记格式控制符 U+1BCA0–U+1BCA3 共 4 个。正常速记排版用到这些字符时也会被拒绝。

仍按 `/` 分段检查。补充变体选择符 U+E0100–U+E01EF 可与正文同段，按原文计入 UTF-8 字节数和挂载点判重。字面文本 `\u2065` 不解码。

## 新增边界

| 场景 | 实测行为 |
| --- | --- |
| Unicode 与控制字符 | 在来源和挂载点逐个插入上述码点，首尾有正常记录也拒绝整批。结束标记内部逐处插入 NUL、CR、U+2065 或 U+1BCA0 均失败，残缺标记另起一行再补完整标记也失败 |
| 空结果与表头 | 无数据行时，表头刚好 16 KiB（不含 LF）报缺少记录，多 1 字节报格式异常。结束标记少末尾 LF 与零字节输出均报未收到完整列表 |
| 名称与重复项 | 两个 4,096 字节挂载点仅末尾选择符不同可并存。重复原路径报重复，给挂载点或来源多加 1 字节则先报字段异常。重复首条记录放在第 2,048 条报重复，放在第 2,049 条先报条数超限 |
| 截断与总长 | 512 KiB 末尾只收到四字节字符的前三字节时读取报编码异常。多 1 字节无论补全字符或追加非法字节都先报超限。含截断诊断的假输出刚好 512 KiB 且退出码 124 时报超时，再多 1 字节时退出码 0、124 均报超限 |
| 负数与溢出 | 4,294,967,295 和 4,294,967,296 KiB 均能精确返回。三列容量中的负数及 −255%、257% 即使按窄整数回绕能得到合法行，仍会整批失败 |
| 取整 | 总量取最大安全整数并保留部分空间。在已用与可用间移动 1 KiB，分别跨过 70% 和 90% 的严格边界，移动前后只接受对应的 70% 与 71%、90% 与 91% |

## 离线验证

Rust/Cargo 1.101.0 stable。沿用[第五轮的隔离环境](filesystems-hardening5.md#本工作树离线验证)，`CARGO_HOME=$PWD/target/cargo-home` 只链接主线 `.local/cargo/registry` 的 `cache` 和 `index`，`CARGO_TARGET_DIR=$PWD/target`。设置 `CARGO_BUILD_JOBS=1`、`RUST_TEST_THREADS=1`、`RAYON_NUM_THREADS=1`，关闭增量构建和开发、测试调试信息。最初编译受外部中断，以下只统计恢复后完整结束的运行。

```sh
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test filesystems_hardening6
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib filesystems::tests::
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 修复后实测结果 |
| --- | --- |
| 单独运行 | 新增集成测试 **9/9 通过**，模块单测 **13/13 通过**（过滤其他模块 186 项），退出码均为 0 |
| 文件系统专项 | 单元 13，六轮集成 14 + 10 + 10 + 10 + 9 + 9，合计 **75/75 通过**，已计入整包 |
| `ops-ssh` 整包 | 单元 199/199，72 组集成 792/792，文档测试 1/1，共 **992/992 通过**。失败、忽略、过滤均为 0，退出码 0 |
| 离线开发构建 | `cargo build` 通过，退出码 0 |

新增测试只使用内存假输出和字节切片。整包沿用既有本机回环测试。当前工具链未安装 `rustfmt`。未运行浏览器回归或 Tauri 构建，原生桌面、Windows 真机、真实主机、实际远端 `df` 输出和真实数据库均未验收。

**本地提交**　仅指定解析器、新增集成测试和本文。沙箱内 Git 元数据只读，`git add` 无法创建 `index.lock`（退出码 128）。按指定身份尝试一次 `git commit --only`，两个新文件未能加入索引，提交失败（退出码 1）。三份改动保留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
