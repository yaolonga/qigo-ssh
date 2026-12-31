# 第三十三轮 · 远端 Docker 容器状态解析第三轮加固

沿用[首轮](containers-hardening.md)和[第二轮](containers-hardening2.md)的七字段模板、限额、分组和整批失败规则。查询仍为固定的只读 `docker ps --all --format`，未增加命令、写操作、返回字段或依赖。

## 修正与复现

修改解析器前，前两轮 19 项容器集成测试通过。首批两项新测试均复现了问题。

- 镜像含 U+034F 仍能通过。现在原始 JSON 行和解码后的展示文本还会拒绝 U+034F、音乐格式控制符 U+1D173–U+1D17A、语言标记 U+E0001 和标签字符 U+E0020–U+E007F。假输出覆盖原文和转义代理对。中文、组合重音、带变体选择符的表情和可见乐谱符号仍原样保留。
- 非零退出时，状态说明里的 `permission denied` 曾使普通失败误报为权限不足。现在判断错误原因时跳过首个非空白字符为 `{` 的行，包括未写完的 JSON 行。仍识别独立诊断行和退出码，只返回本地提示。与记录挤在同一行的诊断也会被跳过，缺少其他依据时返回通用失败。

## 其余新增假输出边界

| 边界 | 检查 |
| --- | --- |
| 异常与截断 | 字段中可出现结束标记文本。标记截断字符串、残缺标记混入记录均失败。读取层用内存流模拟超时和意外断流，即使已收到完整标记也拒绝。 |
| 空输出 | 空响应和混入不可见前后缀的标记不能清空列表。负数、256 和 i32 极值退出码均失败。七个字段逐一注入 null、布尔值、数组或对象均失败。 |
| 超长字段 | 名称、镜像、状态说明、创建时间、端口摘要逐个完全转义，解码后恰好达到字节上限时通过，多 1 字节时失败。同一批字段原文可通过，合并转义后若单行超过 16 KiB 则失败。 |
| 重复条目 | 七个键分别在原键前后重复，转义后同名且值相同仍失败。第 2,048 行改名并转义键和值，仍能识别与首行重复的短 ID。 |
| 数值 | 暴露端口、映射两端及范围端点拒绝负号、Unicode 减号、65537、超出 u64 的整数及 1,800 位数字。创建时间另测偏移截断、负小时、世纪闰年、秒和偏移越界，以及多字节字符跨越偏移边界。合法负偏移保留。 |

## 本工作树验证

只使用假数据。构建和测试均单并发，借用主线离线缓存，产物及测试目录位于本工作树的 `target` 下。

```bash
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true RUST_TEST_THREADS=1
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME" || exit 1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib containers::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test containers_hardening --test containers_hardening2 --test containers_hardening3
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 结果 |
| --- | --- |
| 容器专项集成测试 | 11/11、8/8、本轮 10/10，共 29/29 |
| 容器专项单元测试 | 11/11，含本轮新增的 1 项读取测试 |
| `ops-ssh` 单元测试 | 154/154 |
| `ops-ssh` 集成测试 | 36 个测试程序，420/420 |
| `ops-ssh` 文档测试 | 1/1 |
| `ops-ssh` 合计 | **575/575 通过，0 失败、0 忽略、0 过滤**。容器专项已计入，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

当前 stable 工具链未安装 `rustfmt`，未执行自动格式化。未跑浏览器回归。原生桌面、实际 Docker 输出、真实主机和真实数据库均未验收。
