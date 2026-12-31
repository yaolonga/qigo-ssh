# 第四十三轮 · SFTP 文件传输加固（六）

分支 `parallel/transfer-hardening6`，基线 `bfa4e66`。对照[第五轮](transfer-hardening5.md)，本轮补查[下载记录与失败重试](../../crates/ops-ssh/src/transfer.rs)和[改名结果中的文本字段](../../crates/ops-ssh/src/transfer/replace.rs)。使用[假输出集成测试](../../crates/ops-ssh/tests/transfer_hardening6.rs)、[上传重试单测](../../crates/ops-ssh/src/transfer/tests.rs)和内存改名通道。未新增写操作、远程请求或快照字段。

## 本轮边界

| 场景 | 处理与验证 |
| --- | --- |
| 下载记录错误 | 解码到未知或重复键立即拒绝。未知键、误作大小或整条记录的字符串含换行、ESC、双向控制符或 65,536 个汉字时，切片、读取器和已解析 JSON 值三种入口的错误均不带原文，测试核对错误小于 256 字节。解析器仍需读取输入字符串，这项检查只限制诊断内容 |
| 文件名与异常断流 | 按解码顺序检查文件名。63 个转义表情加一个汉字共 255 个 UTF-8 字节，后续读取大小时断流仍报 I/O 错误。多 1 字节时在读取大小前就报告文件名无效。远程路径的额外文字检查仍在对话框前和入队时执行 |
| 重复条目与数值 | 流式读取同名项，原文与代理对转义解码后相同，分别保留 0 和 `u64::MAX`。上限加一、负数、负零、小数、指数形式、解码后重复的键均失败，显式 null 也占用一次大小字段。逐字节截断末项大小或结束符时仍报告 EOF。上游已合并的重复键无法复原 |
| 下载重试 | 三次选择同名文件。首项声明 2 字节、只返回 1 字节，第二项正常保存空文件，第三项等待冲突处理。首项重试排在队尾，丢弃旧估值 `u64::MAX`，等待时单项和总大小均未知。重试打开失败仍为未知。再次重试须重新处理冲突，改名保存未知长度的空输出后两份空文件都在，无残留临时文件 |
| 上传重试 | 模拟旧估值 `u64::MAX`、检查大小 0、关闭失败，重试时无法再打开源。第一次审计保留 0，重试的快照与审计均为大小未知 |
| 改名确认 | 状态码为成功且两个字段长度都匹配时，消息末尾四字节表情缺少 1–3 字节也拒绝。允许仅有状态码的旧响应和两个空字段。语言标签可为空，非空时以连字符分段，每段 1–8 个 ASCII 字节，首段限字母，后续允许数字。覆盖 8 与 9 字节、空段、控制字符、非 ASCII、`zh-Hant-TW` 和 `es-419`。只检查段格式，不核实语言注册信息 |

改名请求发出后收到坏响应，任务失败，不回显诊断，不自动重发。远端可能已执行改名，重试前仍需核实目标和临时文件。

## 离线验证

修复前传输单测 **39/42**，本轮新增集成 **1/4**。复现了改名成功响应接受截断的 UTF-8 和过长语言子标签、上传重试审计与下载重试快照沿用旧估值、未知字段进入错误信息、超长文件名被后续读取错误掩盖。

在本工作树根目录执行。沿用上轮的隔离方式，只借用主线 Cargo 缓存的索引与包，解包、构建与测试临时数据放在本工作树的 `target` 内。

```sh
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 仅首次准备时链接
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path "$manifest" --offline --locked --lib transfer:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --test transfer_hardening --test transfer_hardening2 --test transfer_hardening3 --test transfer_hardening4 --test transfer_hardening5 --test transfer_hardening6 -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 修复后实跑范围 | 结果 |
| --- | --- |
| 离线开发构建 | 通过，退出码 0 |
| 传输专项 | 单测 42/42，六轮集成依次 10/10、11/11、9/9、8/8、6/6、4/4，合计 **90/90**。其中本轮新增 3 项单测和 4 项集成 |
| 整包单测 | 205/205 |
| 整包集成 | 76 组，823/823 |
| 文档测试 | 1/1 |
| 整包合计，已含专项 | **1,029/1,029 通过**，失败、忽略、过滤均为 0，退出码 0 |

本轮只用合成数据、注入读取器、内存通道与隔离临时目录。整包包含既有本机回环测试。未跑浏览器回归或 Tauri 构建。原生桌面及 IPC、Windows 真机、真实主机、实际 SFTP 与真实数据库均未验收。

**本地提交**　仅对上述 4 个 Rust 文件与本文尝试一次本地提交流程，排除 `node_modules` 软链。沙箱中的 Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128。后续 `git commit` 未执行，5 个文件保留在工作区，未暂存、未重试、未推送。
