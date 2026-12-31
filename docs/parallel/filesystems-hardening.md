# 第二十七轮 · 文件系统容量解析加固

分支 `parallel/filesystems-hardening`。本轮在 [filesystems.rs](../../crates/ops-ssh/src/filesystems.rs) 增加纯内存入口 `Filesystem::parse_output(&str, i32)`。[14 项集成测试](../../crates/ops-ssh/tests/filesystems_hardening.rs) 和桌面 `Remote::list_filesystems` 共用这个入口。命令、结束标记和六个序列化字段均未变。

## 复现与修复

接入测试时原校验通过 13/14 项。来源名 `di\u{200b}sk` 中的零宽空格可以通过原有空白和控制字符检查，挂载点也存在同样的问题。两条字节不同的路径可能显示成同一个名称。

现在来源和挂载点都拒绝 U+200B 至 U+200D、U+2060 和 U+FEFF，遇到这些字符整批失败。这样也会拒绝使用零宽连接符的复合表情或文字。普通中文、单个表情和组合重音按原始 UTF-8 保留。不删字符、不做 Unicode 归一化，预组合的 `é` 和 `e` 加组合重音仍是不同路径。

## 核对后的解析规则

| 边界 | 处理 |
| --- | --- |
| 响应完整性 | `LC_ALL=C df -P -k` 必须成功退出，包含固定英文表头、至少一条数据和独立的 `HARBOR_DISKS_END` 行及末尾 LF。空输出、只有表头、缺失或重复标记、截断和尾随诊断均失败 |
| 列与挂载点 | 每行六列，仅用 ASCII 空格分隔，挂载点必须为绝对路径。名称含空格时无法可靠区分路径和多余列，拒绝整批。拒绝首尾空格、拆行、控制字符和双向控制符 |
| 重复挂载 | 按挂载点原文判重。即使两行不相邻或来源不同，重复路径也整批失败。同一来源的不同挂载点按返回顺序保留 |
| 容量 | 表头单位只接受 `1024-blocks`。三列均为最多 16 位的 ASCII 十进制非负整数，上限为 9,007,199,254,740,991 KiB。拒绝单位后缀、负值、小数、指数和零总容量。已用与可用各自不超过总量，独立向上取整允许两者之和比总量多 1 KiB |
| 使用率 | 只接受 1 至 3 位 ASCII 数字和一个半角 `%`，范围 0–100。缺失、非数字或越界均失败。按已用与可用校验取整范围，保留远端百分比。例如总量 10000、已用 9000、可用 500 时接受 95%，拒绝 90% |
| 限额 | 来源和路径各最多 4096 个 UTF-8 字节，表头和数据行各最多 16 KiB（不含 LF），最多 2048 行数据。合并输出含表头、换行和结束标记最多 512 KiB。四项均覆盖恰好到界和超限 |

任一坏行使整个快照失败，错误信息不带远端原文。SSH 读取层仍在解析前限制字节数并拒绝非法 UTF-8。专项测试只构造内存文本，不执行 `df`。

## 本工作树验证

在 worktree 根目录使用 Rust/Cargo 1.101.0 stable。临时 `CARGO_HOME`、构建产物、假数据和临时目录都在该工作树的 `target/` 下。离线复用项目 `.local/cargo/registry` 的 `cache` 和 `index`。仅运行 `ops-ssh`，已有网络测试使用本机回环。

```bash
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_NET_OFFLINE=true CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test filesystems_hardening
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实际结果 |
| --- | --- |
| 新增专项集成测试 | 修复后 14/14 通过，计入下方集成测试 |
| 单元测试 | 134/134 通过，含文件系统 9 项 |
| 集成测试 | 158/158 通过 |
| 文档测试 | 1/1 通过 |
| 整包测试合计 | **293/293 通过**，失败、忽略、过滤均为 0 |
| 开发构建 | 退出码 0 |

当前工具链未安装 `rustfmt`。未跑浏览器回归。原生桌面、真实主机及其实际 `df` 输出、真实数据库均未验收。
