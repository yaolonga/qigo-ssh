# 第三十九轮 · 进程列表解析加固（五）

分支 `parallel/processes-hardening5`，基线 `5187c80`。对照[第四轮记录](processes-hardening4.md)和前四轮测试，本轮沿用固定九列只读查询、字段限额、整批校验与本地错误提示。末列仍取 `comm`。未增加命令、远端写操作或依赖。

## 复现与修复

原实现的进程单测 **11/11** 通过。[第五轮假输出集成测试](../../crates/ops-ssh/tests/processes_hardening5.rs)首次运行 **7/9** 通过，复现两处问题。

- **不可见字符**　用户名中插入 U+17B4 后仍能取得快照。[进程解析器](../../crates/ops-ssh/src/processes.rs)现在与[服务日志](journal-hardening3.md)一致，整行拒绝高棉文固有元音标记 U+17B4–U+17B5 和埃及象形文字格式控制符 U+13430–U+1343F。测试逐一把这 18 个码点单独放入或夹在用户名、进程名中，任一命中均拒绝整批。正常排版使用这些字符也会触发限制。
- **错误归类**　普通非零退出时，`apps: not found` 被误报为找不到 `ps`。参照[监听端口](ports-hardening4.md)，缺少命令的诊断只匹配行首或紧跟 ASCII 空格、制表符、冒号、斜杠的 `ps`。保留路径、shell 前缀和大小写兼容。其他命令名以 `ps` 结尾时继续检查后续诊断，能识别下一行的权限错误。退出码优先级及跳过含两列进程号的截断行的规则不变。

## 本轮补测

| 边界 | 假输出与实测结果 |
| --- | --- |
| 无效 UTF-8 与读取上限 | 在两条完整记录之间分块送入过长编码的 NUL 和 LF、代理项、超过 U+10FFFF 的编码或残缺四字节序列，均拒绝。两、三、四字节字符在 512 KiB 处缺最后一字节时报格式异常，补齐后多一字节则报总量超限 |
| 空列表 | 仅表头带尾部填充达到 1,024 字节并以 LF 结束可返回零项。多一字节、缺 LF、LF 后残留空格、逐字节删除最简表头内容后补齐长度，以及尾部填充混入任一 C0、DEL 或 C1 字符均失败 |
| 字段上限与截断 | 固定数据行 1,024 字节，含相邻码点和字面反斜杠序列的用户名 64 字节、进程名 255 字节均原样返回。分别挪一个填充字节给任一字段就失败。255 字节进程名截去唯一可见字符后即使补回 LF 也失败 |
| 数值 | 保持列宽不变，分别将 PID、父 PID、CPU、内存、RSS 和时长改为负数或越界值。覆盖十位进程号越过 i32 和 u32 上限、CPU 整数位过多、内存 100.0 与 100.1、RSS 最大安全整数及其后一个整数、最大天数下的 24 时 |
| 重复项 | 对 12 个合法状态逐一验证六个不同标记，在总长度不变时将任一标记重复均失败。相同补零 PID 放在第 2,048 行报重复，放在第 2,049 行先报行数超限 |

## 本工作树离线验证

Cargo 和 rustc 均为 1.101.0。按[已有离线步骤](services-hardening.md)仅借用主线 `.local/cargo/registry` 的 `cache` 和 `index`，将解包、编译、临时目录、HOME 和测试数据隔离在本工作树的 `target/`。修复后首次验证被外部中断，以下数字取自恢复后完整执行的结果。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 项目 | 结果 |
| --- | --- |
| 进程专项（已计入整包） | 单元 13/13，五轮集成依次为 11/11、10/10、10/10、9/9、9/9，合计 **62/62** |
| `ops-ssh` 单元测试 | 187/187 通过 |
| 集成测试 | 60 组，680/680 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **868/868 通过，0 失败、0 忽略、0 过滤**，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

新增用例只用内存假输出和分块读取流，未执行实际 `ps`，未跑浏览器回归。原生桌面、Windows 真机、真实主机与真实数据库均未验收。若远端截短名称后保留合法内容并补回 LF，仍无法通过九列文本识别原始长度。
