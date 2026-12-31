# 第四十轮 · 监听端口解析加固（五）

分支 `parallel/ports-hardening5`，基线 `475301a`。对照[第四轮记录](ports-hardening4.md)和前四轮测试，本轮只改[端口解析器与读取单测](../../crates/ops-ssh/src/ports.rs)，增加[假输出集成测试](../../crates/ops-ssh/tests/ports_hardening5.rs)。固定只读命令、返回字段和各项限额保持不变，未新增写操作或依赖。

## 复现与修正

改动前端口单测 **13/13 通过**。新增集成测试首跑 **6/9 通过**，三个失败用例分别复现了 U+1BCA0 能区分同一 PID 下的两个名称、U+2065 能充当唯一正文，以及 `ss: not foundry` 被误报为缺少命令。修正后新增集成测试 **9/9 通过**。

### 进程名

用本机 Node 的 Unicode 16.0 属性表核对 `Default_Ignorable_Code_Point`。在原有规则上补查以下 3,773 个码点，逐个测试缺少可见正文和夹在同名进程文字中的情况。任一命中均拒绝整批，实际使用速记格式控制符排版也会触发。

- 4 个速记格式控制符，U+1BCA0–U+1BCA3。
- 3,769 个默认可忽略的未分配码点，U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF、U+E01F0–U+E0FFF。

保留 U+E0100–U+E01EF 补充变体选择符与正文共用的规则。两个 255 字节的名称仅末尾选择符不同，同一 PID 下仍显示两项。PID 的前导零和不同的 fd 不影响同名进程的合并。名称多 1 字节则整批失败。字面反斜杠序列按原文保留。

### 失败诊断

普通非零退出时，七个诊断短语的末尾不能紧接 Unicode 字母、数字或下划线。以 `ss:` 开头的两种提示沿用第四轮的前缀限制，其余五种的开头也检查字母、数字和下划线。这样能跳过 `timed outside`、`broken pipeline` 等相似文字，继续识别后续行的完整提示。测试逐个拆开短语，跨行不匹配，大小写变化和末尾标点仍可识别。退出码优先级、进程名排除规则和固定中文提示不变。

## 补充边界

| 输入 | 实测结果 |
| --- | --- |
| 空输出与中断 | 在空列表结束标记的每个字节边界模拟一次 `Interrupted`，继续读取到完整标记和 EOF 才返回零项。中断后仍为空、标记后还有警告均失败 |
| 名称与截断 | `HARBOR_PORTS_END` 可以作为进程名。恰好在名称后截断，即使补 LF 或再接一行完整标记也失败 |
| 读取上限 | 标记后追加数据，让 512 KiB 边界分别落在二、三、四字节 UTF-8 字符内部的每处。恰好到限报格式异常，再多 1 字节优先报总量超限 |
| 控制字符和超长字段 | 在 255 字节进程名末尾逐个放入 C0、DEL、C1、双向控制符和行段分隔符，均失败。用过长接口名、对端地址或进程名单独填满 32 KiB 行也失败 |
| 重复项与数值 | 第 2,048 条重复端点占满 32 KiB，两个队列均为 4,294,967,295 时保留全部记录。任一队列改为上限加一、补零负数、负零、11 位零或指数形式均整批失败 |

## 本工作树离线验证

Cargo 和 rustc 均为 1.101.0。按[已有离线步骤](services-hardening.md)仅借用主线 `.local/cargo/registry` 的 `cache` 和 `index`。解包、编译、临时目录、HOME 和测试数据均隔离在本工作树的 `target/`。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test ports_hardening5
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib ports::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 项目 | 实测结果 |
| --- | --- |
| 监听端口专项（已计入整包） | 单测 15/15，五轮集成依次 15/15、8/8、10/10、10/10、9/9，共 **67/67 通过** |
| `ops-ssh` 单元测试 | 191/191 通过 |
| 集成测试 | 64 组，717/717 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **909/909 通过**，0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

当前 stable 工具链未安装 rustfmt，未运行自动格式检查。端口测试仅使用内存假输出，未执行实际 `ss`，未跑浏览器回归。原生桌面、真实主机和真实数据库均未验收。

本地提交在暂存时受阻。Git 工作树元数据只读，无法创建 `index.lock`，退出码 128。三份改动留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
