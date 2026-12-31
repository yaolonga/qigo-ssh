# 第四十三轮 · systemd 服务状态解析加固（六）

分支 `parallel/services-hardening6`，基线 `bfa4e66`。已核对[第五轮记录](services-hardening5.md)和前五组测试。改动限于[服务解析器及读取单测](../../crates/ops-ssh/src/services.rs)、[假输出集成测试](../../crates/ops-ssh/tests/services_hardening6.rs)和本文。沿用固定只读查询、五列返回值和原有上限，没有新增依赖、远端命令或写操作。

## 非零退出诊断

第五轮已限制 `systemctl` 的前缀，并按 CR、LF、CRLF 分行跳过双引号内的文字。本轮核对诊断短语的两端，避免把 `systemctl: not foundry`、`timed outside`、`Failed to connect to business` 和 `broken pipeline` 当成完整提示。

修复前既有服务单测 **14/14 通过**，新增集成测试首跑 **6/8 通过**。两项失败分别把命令缺失短语的后缀、权限短语的前后缀误判为有效提示。修复后新增集成测试 **8/8 通过**，服务单测 **15/15 通过**。

按[进程解析器](processes-hardening6.md)的规则，21 个诊断短语末尾均不能紧接 Unicode 字母、数字或下划线。其中 2 个 `systemctl:` 提示仍要求行首、ASCII 空格、制表符、冒号或斜杠前缀，其余 19 个短语开头也检查字母、数字和下划线。跳过片段后继续查找完整提示，保留原有分类顺序、不区分 ASCII 大小写，退出码 124、126、127、255 仍优先。错误不回显远端原文。

## 新增假输出边界

| 场景 | 实测结果 |
| --- | --- |
| 读取中断 | 模拟一次 `Interrupted` 后重试。空流报未返回，只有 `[` 报格式异常，继续读到 `]` 返回零项。在 256 KiB 处中断，随后正常结束可保留完整输出，多读一个 LF 则报超限 |
| 空数组和截断 | 混合换行占满 4,096 行、256 KiB 时，空数组可用，纯空白报未返回。空数组后再跟半个数组、引号或 NUL 均失败。退出码 255 在限额内报断开，多一行或多一字节先报超限 |
| Unicode 与控制字符 | 第五轮只抽查保留区间端点。本轮逐一将 3,769 个默认可忽略的保留码点放入 JSON 转义的近似 `job_id` 键和原文实例末尾，两种入口均整批拒绝。U+E0100、U+E01EF 可与正文共用 |
| 重复项和过长描述 | 两个 255 字节单元名仅实例末尾的补充变体选择符不同。描述从 2,048 增至 2,049 字节后，严格入口拒绝，桌面入口保留第 2,045 字节结束的选择符并加省略号，两项的失败状态仍各自独立。改成解码后同名或 256 字节名称，桌面也拒绝 |
| 作业编号与文本 | `job_id` 取 4,294,967,295 时，`job` 可为看似数字的文本。负零、−4,294,967,295、4,294,967,297、18,446,744,073,709,551,617、`1e-9999` 和连续 2,048 个 9 都不能作为任一数值编号。相同的带引号文本用作 `job_id` 也失败。作业文本再加一个转义数字达 2,049 字节时失败 |
| 嵌套和重复键 | 按锁定的 serde_json 版本，外层列表、服务对象、124 层附加数组及末端对象共 127 层时，预组字符和组合写法的键可以共存。改成解码后同名、缺一层右括号或增至 128 层均失败 |
| 末项状态 | 第 2,048 项的 `load`、`active`、`sub` 分别使用转义连字符和 63 个数字时原样保留。增至 65 字节或第 64 字节为 U+001F 均失败。第 2,049 项即使状态合法也报项数超限 |

## 本工作树离线验证

Cargo 和 rustc 均为 1.101.0。借用主线 Cargo 缓存，构建、临时文件和测试数据保留在当前工作树的 `target/` 下。

```sh
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_TARGET_DIR="$PWD/target"
export HOME="$CARGO_TARGET_DIR/home" TMPDIR="$CARGO_TARGET_DIR/tmp" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

服务专项 **78/78 通过**，含 15 项单元测试和六组集成测试（13、12、11、10、9、8 项）。本轮新增 1 项单测和 8 项集成测试。专项已计入整包。

| 验证范围 | 实测结果 |
| --- | --- |
| `ops-ssh` 单元测试 | 203/203 通过 |
| 集成测试 | 76 组，827/827 通过 |
| 文档测试 | 1/1 通过 |
| 整包 | **1,031/1,031 通过，0 失败、0 忽略、0 过滤**，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

新增测试只使用内存假输出、模拟读取和退出码，未调用 `systemctl`。整包沿用既有本机回环和临时假数据测试。stable 工具链未安装 rustfmt，未做自动格式检查。未运行浏览器回归。原生桌面、Windows 真机、真实主机及其 `systemctl` 输出、真实数据库均未验收。

**本地提交**　仅对上述三个路径尝试一次。沙箱中的 Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未执行后续 `git commit`。三个文件保留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
