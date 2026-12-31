# 第三十七轮 · SFTP 文件传输加固（四）

分支 `parallel/transfer-hardening4`，基线 `e08557d`。对照[第一轮](transfer-hardening.md)、[第二轮](transfer-hardening2.md)和[第三轮](transfer-hardening3.md)，本轮修改 [下载记录与路径检查](../../crates/ops-ssh/src/transfer.rs)、[文件名校验的模块可见性](../../crates/ops-ssh/src/transfer/files.rs)和[改名协商](../../crates/ops-ssh/src/transfer/replace.rs)，新增[集成测试](../../crates/ops-ssh/tests/transfer_hardening4.rs)。未新增写操作、远程请求或快照字段。

## 下载记录和路径

- **记录结构**　原来的派生反序列化允许用位置数组代替对象。现在每项须为对象，继续由 Serde 校验具名字段、未知字段及重复字段。解码时复用文件名结构检查，拒绝空白名、控制字符、嵌入路径分隔符和超长名称。用 JSON 代理对和汉字拼成 255 个 UTF-8 字节时通过，256 字节及超长原文均拒绝。入队和对话框前仍按实际目录检查拼接后的路径。
- **重复与截断**　合法的同名对象各自保留。保留首项后逐字节截断第二项，整批解码失败。第二项用转义字段名，测试重复的空值与非空值、负数、指数下溢、4,096 位整数、`u64::MAX` 及上限加一。缺省或 null 仍表示大小未知。直接解码 JSON 时可识别重名键，已经合并为一个键的输入无法恢复原始重复项。
- **不可见字符**　对齐服务日志的 U+17B4–U+17B5 和 U+13430–U+1343F，逐一验证这 18 个码点以及相邻码点。与进程名称检查一致，韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 与空白、连接符、变体选择符混用时也不能单独构成路径段。与可见文字混用的填充符、组合音标和连接表情原样保留。路径检查覆盖远程目录、源名、本地父目录和文件名，一项出错整批不入队、不记审计。

## 改名和复制

| 假输出 | 结果 |
| --- | --- |
| VERSION 扩展名及版本 | 扩展名按 SSH 名称规则检查，限 1–64 字节可见 ASCII，排除逗号。空名、65 字节、空格、控制字节及非 ASCII 均失败。改名扩展的版本须为非空 ASCII 数字串，空值、正负号、全角数字、小数和夹带控制字节均在提交前失败。只有字面值 `1` 选用该扩展，其他纯数字版本仍走原有回退。无关扩展可重复，其值仍按二进制跳过 |
| STATUS 响应 | 含消息和语言标签的包体 65,536 字节通过，65,537 字节只读长度头即拒绝。两种情况都只发出一次改名请求。状态码为 `0x80000000` 或 `0xffffffff` 判失败，任一尾部字段用这两个长度但内容不足时拒绝，不回显诊断。请求发出后遇坏包仍需核实远端结果 |
| 同名覆盖 | 假源在确认前报告 0 字节，重开后报告 `u64::MAX` 却返回空输出。下一同名任务报告 0 字节却多出 1 字节。两项均失败并保留原件，后续真正的空文件正常提交。审计不采用目录估值 |
| 分块读 | 在汉字的 UTF-8 编码中间切分，尾块含 NUL、非 UTF-8 和控制字节。两块共 6 字节，声明 5 字节时只计第一块的 2 字节，声明 7 字节时保留已传的 6 字节，均无残留。声明 6 字节时按原字节保存 |

## 离线验证

改动前，首批新增集成测试 **2/6 通过**，传输单测 **32/34 通过**。复现位置数组、超长名称、填充符和格式控制符被接受，以及异常扩展名和空版本触发标准改名回退。修复后首批集成测试全部通过，再补充内存对象与流式解码、尾块部分越界两项。

工作树的 `target/cargo-home` 只读借用主线 `.local/cargo` 的 registry 索引和包缓存，解包、锁、构建和测试数据均留在本工作树。以下命令从工作树根目录执行。

```sh
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 首次准备时执行一次
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --lib transfer:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --test transfer_hardening --test transfer_hardening2 --test transfer_hardening3 --test transfer_hardening4 -- --test-threads=1
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh -- --test-threads=1
```

| 实跑范围 | 结果 |
| --- | --- |
| 传输专项 | 单测 34/34，四轮集成分别为 10/10、11/11、9/9、8/8，合计 **72/72**。本轮新增 4 项单测、8 项集成 |
| 整包单测 | 179/179 |
| 整包集成 | 52 组，596/596 |
| 文档测试 | 1/1 |
| 整包合计，已含专项 | **776/776 通过**，失败、忽略、过滤均为 0 |
| 离线开发构建 | 通过，退出码 0 |

测试仅使用假数据、内存通道、注入读取器和隔离临时目录。整包包含既有本机回环测试。stable 工具链缺少 rustfmt，未安装组件。未跑浏览器回归和 Tauri 构建。原生桌面及 IPC、Windows 真机、真实主机、实际 SFTP 和真实数据库均未验收。
