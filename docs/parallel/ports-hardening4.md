# 第三十七轮 · 监听端口解析加固（四）

分支 `parallel/ports-hardening4`，基线 `e08557d`。延续[第一轮](ports-hardening.md)、[第二轮](ports-hardening2.md)和[第三轮](ports-hardening3.md)的固定只读命令、返回字段与限额。[本轮集成测试](../../crates/ops-ssh/tests/ports_hardening4.rs)只向 `ListeningPort::parse_output` 传入假输出和退出码。[模块单测](../../crates/ops-ssh/src/ports.rs)使用内存字节流。

## 复现与修正

修正前新增集成 **7/10 通过**，以下三项失败。修正后 **10/10 通过**。

- **重复进程名中的不可见字符**　同一 PID 的两个名称仅差高棉文固有元音标记时，解析器会显示两个进程。对齐[服务日志](journal-hardening3.md)，逐个检查 U+17B4–U+17B5 和 U+13430–U+1343F 共 18 个码点。任一名称命中即整批拒绝，包括用于正常排版的情况。相邻码点和字面反斜杠序列原样保留。
- **看似空白的进程名**　对齐[进程列表](processes-hardening4.md)，韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 不能单独或仅和空白、连接字符、变体选择符一起充当名称。与正文同用时参与原名去重和字节计数。五种字符分别构造 255 字节的名称，原文保留，多 1 字节整批拒绝。
- **缺少命令的误报**　非零退出时，`process: not found` 曾因末尾的 `ss` 被误报为缺少命令，还会掩盖另一行的权限错误。现在要求诊断中的 `ss` 位于行首或紧随空格、制表符、冒号、斜杠。保留退出码优先级和对进程名的排除规则。前缀不符合这些条件且无其他诊断依据时返回通用失败。

## 补充的边界

| 输入 | 实测结果 |
| --- | --- |
| 异常读取与截断 | 在空响应、仅有结束标记、缺末尾 LF 和完整快照之后分别模拟超时、意外 EOF 和连接重置，均失败。把过长编码的 NUL、代理项、超出 U+10FFFF 的编码及缺末字节的四字节序列分块送入，后续进程字段和完整标记均不能补救 |
| 空结果与结束标记 | 对空列表和单行响应逐位置删除标记字节，或插入换行、控制字符和不可见字符，均失败。破损标记后再接完整标记仍失败。只有空白的 512 KiB 响应与空输出同样失败，多 1 字节时优先报总量超限 |
| 分列 | 逐一把六处分隔空格替换为 C0、DEL、C1 或四种非 ASCII 空格。即使出现在可选进程列之前，也不会把坏行当作无可见进程 |
| 地址数值 | 遍历 IPv4、带接口的 IPv4 映射 IPv6 的每个十进制段和完整 IPv6 的每个十六进制段。`255`、`ffff` 通过，`256`、`10000`、负数、显式正号、全角数字及超长数值均拒绝。地址仍在 64 字节以内 |
| 重复项与叠加限额 | 固定行长 32 KiB，前 255 个描述各不相同。第 256 个描述的 PID 和 fd 同时到上限时保留 256 个进程，改用补零 PID 重复首项则保留 255 个进程。三条同端点记录按原序返回。末项 PID 或 fd 为负、溢出、补零超位或 fd 长达 20 KiB 时整批拒绝。只多 1 字节或在行长不变时加第 257 个重复描述也拒绝 |

## 离线验证

按[项目已有步骤](services-hardening.md)仅借用主线 `.local/cargo/registry` 中的 `cache` 和 `index`。Cargo 主目录、构建产物、临时目录、HOME 和测试数据均隔离在本工作树的 `target/`。Cargo 和 rustc 均为 1.101.0。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test ports_hardening4
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib ports::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 本工作树检查 | 实测结果 |
| --- | --- |
| 监听端口专项 | 模块 13/13，四轮集成 15/15、8/8、10/10、10/10，共 56/56 通过，已计入整包 |
| `ops-ssh` 单元测试 | 176/176 通过 |
| 集成测试 | 52 组，598/598 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **775/775 通过，0 失败、0 忽略、0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

当前 stable 工具链未安装 rustfmt，未执行自动格式检查。未运行浏览器回归，未执行实际 `ss` 命令。原生桌面、Windows 真机、真实主机及真实数据库均未验收。
