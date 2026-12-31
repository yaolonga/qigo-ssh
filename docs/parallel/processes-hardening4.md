# 第三十六轮 · 进程列表解析加固（四）

分支 `parallel/processes-hardening4`，基线 `e2789ec`。沿用[第一轮](processes-hardening.md)、[第二轮](processes-hardening2.md)和[第三轮](processes-hardening3.md)的九列只读查询、整批校验和限额。末列仍只取 `comm`。本轮没有新增远端命令、写操作或依赖。

## 复现与修正

[新增集成测试](../../crates/ops-ssh/tests/processes_hardening4.rs)首次运行 **8/9 通过**。用户名仅含 U+115F 时，解析器接受了看似空白的字段。Rust 的 `char::is_whitespace` 不包含韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800。

现在这五个字符与空白、连接字符、变体选择符一样，不能单独或相互组合充当用户名或进程名。有其他内容时保留原文并计入字节限额。用户名仍禁止空白字符。修正后新增集成测试 **9/9 通过**。

百分比在现有十进制语法检查后显式检查有限值。RSS 以常量表示最大安全整数 9,007,199,254,740,991 KiB。这两处保留原有数值范围。

## 补充覆盖

| 边界 | 内存假数据与结果 |
| --- | --- |
| 读取异常 | 在零字节、完整表头、缺末尾 LF 和完整数据行后模拟超时、意外 EOF、连接重置。均返回本地错误，已收到的完整行也不会返回 |
| 分块与截断 | 在用户名和进程名的两、三、四字节字符内部拆分读取，续读完整时保留原文，直接续接 LF 时拒绝。总量恰好 512 KiB 但缺末尾 LF 也拒绝 |
| 空输出 | 负数、256、65,536 和 i32 两端的退出码配空响应、仅表头或截断末行均失败。仅含空白的 512 KiB 响应按退出码和空输出处理，多一字节优先报超限 |
| Unicode 与控制字符 | 五个填充字符混入正文后，用户名 64 字节、进程名 255 字节原样返回，分别多一字节拒绝。八处分隔位置各替换为 C0、C1 控制字符或非 ASCII 空格时均拒绝 |
| 数字、状态和时长 | PID、父 PID、CPU、内存、RSS 和天数同时补零到位数上限，逐列再加一位均失败。六种状态标记同时出现可用，再重复任一标记均失败。另测负零小数、指数上溢和下溢、非 ASCII 小数位及超出 u64 或长达 900 位的时分秒 |
| 多项限额与重复 | 一份快照同时达到 2,048 条数据、表头与末行各 1,024 字节、总量 512 KiB。调整倒数第二行填充，仅增加一条数据、末行一字节或总量一字节分别触发对应错误。等长替换末行 PID 为首行的十位补零形式触发重复错误 |

若远端先缩短名称再补足 LF，且字段仍合法，九列文本无法揭示原始长度。

## 离线验证

按[项目已有步骤](services-hardening.md)在本工作树 `target/` 隔离 Cargo 主目录、编译产物、临时目录、HOME 和测试数据。仅借用主线 `.local/cargo/registry` 的 `cache` 和 `index`。Cargo 和 rustc 均为 1.101.0。

```sh
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --lib processes::tests::
cargo test --manifest-path "$manifest" --offline --locked --test processes_hardening4
cargo test --manifest-path "$manifest" --offline --locked
cargo build --manifest-path "$manifest" --offline --locked
```

| 本工作树检查 | 实际结果 |
| --- | --- |
| 进程专项 | 模块 11/11，四轮集成分别为 11/11、10/10、10/10、9/9，共 51 项，已计入整包 |
| `ops-ssh` 单元测试 | 170/170 通过 |
| `ops-ssh` 集成测试 | 48 组，557/557 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **728/728 通过，0 失败，0 忽略，0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

新增用例只使用内存假输出和模拟读取流，未执行本机或远端的 `ps`。工具链未安装 rustfmt，未运行自动格式检查。未跑浏览器回归，原生桌面、Windows 真机、真实主机上的 procps-ng 输出和真实数据库均未验收。
