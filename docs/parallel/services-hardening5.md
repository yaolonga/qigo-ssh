# 第四十轮 · systemd 服务状态解析加固（五）

分支 `parallel/services-hardening5`，基线 `475301a`。对照[第四轮记录](services-hardening4.md)和前四轮测试，仅调整[服务解析器及读取单测](../../crates/ops-ssh/src/services.rs)，新增[假输出集成测试](../../crates/ops-ssh/tests/services_hardening5.rs)。保留固定只读查询、五列返回值和原有数值上限，未增加写操作或依赖。

## 复现与修正

改动前服务单测 **13/13 通过**，新增集成测试 **4/9 通过**。五项失败涉及混合换行计数、截断引号、命令名误匹配和两处不可见字符漏检。修正后新增集成测试 **9/9 通过**。

- **混合换行**　行数检查和退出诊断共用分行逻辑。单独的 CR、LF 各算一次，CRLF 合算一次，结尾的换行不另起空行。用三种换行混排空数组，4,096 行可返回零项，4,097 行拒绝。纯空白、缺少右括号仍失败。未闭合的引号或行尾反斜杠不能遮住单独 CR 后的权限诊断，字符串中的字面 `\r` 不分行。
- **缺少命令**　对齐[进程](processes-hardening5.md)和[端口](ports-hardening4.md)的命令名匹配。普通非零退出时，在引号外查找缺少命令的诊断，要求 `systemctl` 位于行首或紧跟 ASCII 空格、制表符、冒号或斜杠。其他命令名以 `systemctl` 结尾时继续检查后续诊断。保留大小写兼容、路径、shell 前缀和专用退出码优先级。
- **不可见字符**　解码后增查速记格式控制符 U+1BCA0–U+1BCA3，以及 Unicode 默认可忽略属性中的保留码点 U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF、U+E01F0–U+E0FFF。原文和 JSON 转义覆盖四个速记控制符及保留区间端点。单元名、完整描述、作业文本和各层附加字段键值命中即整批失败，包括正常排版使用速记控制符的情况。U+E0100–U+E01EF 与正文同用仍原样保留。

## 补测边界

| 输入 | 实测结果 |
| --- | --- |
| 省略部分和读取分块 | 在第 2,048 字节之后逐个插入 C0、DEL 和 C1，原文与 JSON 转义均使桌面拒绝整批，双反斜杠不二次解码。内存字节流将过长编码的 NUL、LF、CESU-8 代理对及超出 U+10FFFF 的编码逐位置分块，即使后续描述和数组正常闭合也失败 |
| 字段末尾截断 | 作业文本、嵌套键以代理对结尾，解码后 2,048 字节通过，2,049 字节拒绝。只截断代理对、保留后续引号和外层 JSON 结构也失败 |
| 重复键与重复服务 | 引号、斜杠和反斜杠的短转义与 Unicode 转义组成同一个 2,048 字节的键，跨对象可复用，同一对象拒绝。附加的 `name` 和嵌套 `unit` 不能覆盖展示名或改变按顶层 `unit` 判重的结果 |
| 负数与溢出 | 嵌套作业字段可含 ±4,294,967,296。服务对象的 `job_id` 和数字型 `job` 仍限无符号 32 位整数，4,294,967,295 通过，多一、负数、指数和残缺数字均失败。`job` 仍可为文本或 `null`。普通元数据的 ±1e308 通过，±1e309 及残缺指数失败 |

## 离线验证

Cargo 和 rustc 均为 1.101.0。借用主线 `.local/cargo`，构建产物、临时目录和测试数据放在本工作树 `target/` 下。从本工作树根目录运行。

```sh
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_TARGET_DIR="$PWD/target"
export HOME="$CARGO_TARGET_DIR/home" TMPDIR="$CARGO_TARGET_DIR/tmp" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test services_hardening --test services_hardening2 --test services_hardening3 --test services_hardening4 --test services_hardening5 -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --lib services::tests:: -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

服务专项 **69/69 通过**，含 14 项单元测试和五组集成测试（13、12、11、10、9 项）。本轮新增 1 项读取单测和 9 项集成测试。专项已计入整包。

| 检查 | 实测结果 |
| --- | --- |
| `ops-ssh` 单元测试 | 190/190 通过 |
| 集成测试 | 64 组，717/717 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **908/908 通过，0 失败、0 忽略、0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

新增测试只用内存假输出、模拟字节流和退出码，没有执行 `systemctl`。整包既有测试使用本机回环和临时假数据。stable 工具链未安装 rustfmt，未运行自动格式检查。未运行浏览器回归，原生桌面、Windows 真机、真实主机及其 `systemctl` 输出、真实数据库均未验收。

**本地提交**　沙箱内仅尝试提交上述三个文件。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128。改动保留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
