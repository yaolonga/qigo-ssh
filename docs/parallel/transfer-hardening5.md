# 第四十轮 · SFTP 文件传输加固（五）

分支 `parallel/transfer-hardening5`，基线 `475301a`。对照[第四轮](transfer-hardening4.md)，本轮补查[冲突选择、路径与大小](../../crates/ops-ssh/src/transfer.rs)和[改名通道的分段收发](../../crates/ops-ssh/src/transfer/replace.rs)。新增[传输单测](../../crates/ops-ssh/src/transfer/tests.rs)与[假输出集成测试](../../crates/ops-ssh/tests/transfer_hardening5.rs)。未增加文件写操作、远程请求或快照字段。

## 补齐的边界

| 场景 | 实现与假数据验证 |
| --- | --- |
| 冲突选择 | 原先派生的枚举可接受以选项为键、值为 null 的对象。现在只接受解码后精确等于 `skip`、`overwrite` 或 `rename` 的字符串。转义后仍为这 9 个 ASCII 字节的 `overwrite` 可用，多 1 字节、逐字节截断、空输入、空串、对象、重复键、数组、形似字母、控制字符和孤立代理项均失败。数字不能代表选择，包括负数、`u64::MAX` 及上限加一。无效字符串含控制符或 65,536 个汉字时，错误不回显输入 |
| 路径段 | 补拒 Unicode 默认可忽略属性中的保留码点 U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF 和 U+E01F0–U+E0FFF。下载记录仍先做结构解码，对话框前检查远程名称和目录，入队再整批检查两端路径。非法项排在正常项之后时也不启动队列、不记审计。可见文字中的 U+E0100、U+E01EF 变体选择符仍保留 |
| 重复下载和冲突重开 | 第一项保存 3 字节，第二项同名，目录估值 42，冲突前检查为 `u64::MAX`。选择覆盖或改名时清除过期大小，重开失败则快照和审计均为未知，原件保留。模拟上传以 `u64::MAX` 为估值、0 为检查值，重开失败也不回退到估值，直接跳过仍保留 0 |
| 空输出和异常截断 | 注入读取器在空输出、读完 65,536 字节或恰好读足声明的 65,537 字节时返回 `UnexpectedEof`。任务均失败，保留已传字节，目标和临时文件均未留下。下一项未知长度正常读到空输出时成功保存空文件 |
| 改名通道 | 逐次按剩余缓冲区核对计数。VERSION 和 STATUS 的长度头或包体只剩 1 字节时报告 2 字节，均立即失败。部分发送 INIT 或改名请求后返回 0、超过余量或 `usize::MAX` 也失败，不重发。双向各中断一次、随后每次仅收发 1 字节时，中文和表情路径按原字节传递，仅发一条改名请求。发出请求后通信异常仍须核实远端结果 |
| 第 1,000 个候选名 | 用内存回调模拟原名和前 999 个候选均已占用。文件名含 61 个四字节字符，加上 ` (1000).txt` 正好 255 字节时可选，多 1 字节则在查询该候选之前失败 |

## 离线复验

修复前首批传输单测 **35/38**，新增集成测试 **2/6**。模拟通道多报读写计数触发切片越界，上传和下载重开失败沿用旧大小。另复现了对象形式的冲突选择被接受、无效选项原文进入错误信息和路径放过 U+2065。修复后补测第四位后缀数字和部分发送后的零写入。

在本工作树根目录执行，首次准备时借用主线缓存的索引和包文件。解包、构建和测试临时数据均放在本工作树的 `target` 内。

```sh
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 仅首次准备时执行
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --lib transfer:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --test transfer_hardening --test transfer_hardening2 --test transfer_hardening3 --test transfer_hardening4 --test transfer_hardening5 -- --test-threads=1
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 实跑范围 | 结果 |
| --- | --- |
| 传输专项 | 单测 39/39，五轮集成依次 10/10、11/11、9/9、8/8、6/6，合计 **83/83**。其中本轮新增 5 项单测、6 项集成 |
| 离线开发构建 | 通过，退出码 0 |
| 整包单测 | 194/194 |
| 整包集成 | 64 组，714/714 |
| 文档测试 | 1/1 |
| 整包合计，已含专项 | **909/909 通过**，失败、忽略、过滤均为 0，退出码 0 |

本轮使用假数据、内存通道、注入读取器和隔离临时目录。整包包含既有的本机回环测试。未跑浏览器回归或 Tauri 构建。原生桌面与 IPC、Windows 真机、真实主机、实际 SFTP 和真实数据库均未验收。

**本地提交**　仅指定上述 4 个 Rust 文件与本文，排除 `node_modules` 软链。沙箱内 Git 元数据只读，`git add` 创建 `index.lock` 失败，退出码 128。提交步骤未执行，改动保留在工作区，未重试、未推送。
