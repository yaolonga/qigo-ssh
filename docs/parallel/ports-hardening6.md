# 第四十三轮 · 监听端口解析加固（六）

分支 `parallel/ports-hardening6`，基线 `bfa4e66`。核对[第五轮记录](ports-hardening5.md)和前五轮测试后，改动限于[端口解析器和读取单测](../../crates/ops-ssh/src/ports.rs)、[本轮假输出集成测试](../../crates/ops-ssh/tests/ports_hardening6.rs)和本文。固定只读命令、返回字段、数值范围、长度上限及错误提示均保持不变。未新增写操作或依赖。

## 复现与修复

外部中断后在原工作树继续。修改前端口单测 **15/15 通过**。新增集成测试首跑 **3/7 通过**，四项失败中三项涉及单独的 CR，一项涉及 Unicode 非字符。修复后新增集成测试 **7/7 通过**。

- **非零退出诊断**　原先只按 LF 分行。单独 CR 后的 `ss: not found` 无法按行首识别，完整或截断的进程名也可能遮住 CR 后的诊断。现在遇到 CR 或 LF 都重新检查该行首个 `users:(("` 之前的文字。混合 CR、LF、CRLF 时，七个短语逐一验证，短语不能跨行。名称内字面 `\r` 不分行。成功输出仍严格要求 LF。
- **进程名**　用本机 Node.js 22.14.0 的 Unicode 16.0 属性 `Noncharacter_Code_Point` 核对了 66 个永久保留的非字符，包括 U+FDD0–U+FDEF 及 17 个平面各自末尾两个码点。它们可用 UTF-8 编码，原先 U+FDD0 能充当唯一正文。现在逐个测试仅有非字符、空白和连接符等的名称，以及同一 PID 下两个名称只差一个非字符的情况，均拒绝整批。程序若把这些码点用作内部标记并写入名称，也会触发。邻近码点、U+FFFD 和字面 `\uFFFF` 保留原文。

## 新增边界

| 场景 | 假输出与结果 |
| --- | --- |
| 空输出与异常分行 | 空输出和把空列表结束标记的 LF 换成 CR、CRLF、LF 后跟 CR 或双 CR 后跟 LF 均报不完整。相同分隔符放在完整标记之前或用于结束套接字行均报格式异常 |
| 诊断优先级 | 恰好 512 KiB 时，截断进程名中的缺少命令提示不参与分类，CR 后的权限错误优先于先前的断连提示。退出码 124 仍优先报超时。多一字节时两个退出码均先报总量超限 |
| 读取边界 | 16 行有效数据连同标记恰好占 524,288 字节，读到 EOF 后解析为 16 项。追加 0xFF 和后续数据时先报超限，仅读取第 524,289 字节，后续数据留在内存流中 |
| 重复与截断 | 不用填充空格，256 个描述连同固定列恰好占满 32 KiB，含 255 字节名称、最大 PID 和最大 fd。同一行重复两次，各自显示三个进程。删掉末尾右括号或将最后一个未到名称上限的字段延长一字节，均拒绝整批 |
| 中间描述 | 首尾是相同进程。中间的同名描述补零 PID、fd 取上限时合并为一个。PID 上限加一、4,294,967,297、负数、30 KiB 零串、双向控制符，以及 fd 上限加一、负零、NUL、空值或多位补零均失败 |

## 本工作树离线验证

Cargo 和 rustc 均为 1.101.0。按[已有离线步骤](services-hardening.md)借用主线 `.local/cargo/registry` 的 `cache` 和 `index`。Cargo 主目录、编译产物、临时目录、HOME 和测试数据均放在本工作树的 `target/`。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test ports_hardening6
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib ports::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 监听端口专项，计入整包 | 单测 16/16，六轮集成依次通过 15、8、10、10、9、7 项，共 **75/75 通过** |
| `ops-ssh` 单元测试 | 203/203 通过 |
| 集成测试 | 76 组，826/826 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **1,030/1,030 通过**，0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

三份文件均已检查行尾空白，四个本地文档链接均可解析。当前 stable 工具链未安装 rustfmt，未运行自动格式检查。端口测试只用内存假输出，未执行真实 `ss`，未跑浏览器回归。原生桌面、Windows 真机、真实主机和真实数据库均未验收。

本地提交流程只尝试一次。沙箱内 Git 工作树元数据只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行。三份改动保留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链或构建产物。
