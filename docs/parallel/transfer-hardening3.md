# 第三十四轮 · SFTP 文件传输加固（三）

分支 `parallel/transfer-hardening3`，基线 `fe2d9aa`。对照[第一轮](transfer-hardening.md)和[第二轮](transfer-hardening2.md)，保留重复任务、排队和取消规则、进度与 ETA 算法。改动限于 [transfer.rs](../../crates/ops-ssh/src/transfer.rs)、[子模块](../../crates/ops-ssh/src/transfer/)、[新增集成测试](../../crates/ops-ssh/tests/transfer_hardening3.rs)和本文。未增加写操作、远程请求或快照字段。

## 本轮补齐的边界

| 入口 | 处理与验证 |
| --- | --- |
| 改名协商 | 模拟通道逐字节截断 VERSION 和 STATUS，含零字节输入。协商包体 65,536 字节可读，65,537 字节读完长度头即拒绝。声明长度超过剩余字节、缺值或重复声明 `posix-rename@openssh.com` 均在提交前失败，同值重复也拒绝。其他扩展的数据按二进制跳过 |
| 改名结果 | 保留只带状态码的旧响应。若有尾部，消息和语言标签两个长度字段及内容必须齐全，禁止多余字节。诊断内容不回显。发出改名请求后收到坏包或断流，任务失败，绝不再发第二条改名请求。远端是否已执行仍需核实 |
| 复制 | 每次读写均核对返回计数与所给缓冲区。写入一块前检查累计字节，即使源长度未知也只允许到 `u64::MAX`，再多 1 字节失败。极值用内存计数测试。假读取器报出超长计数时保留已写进度、清理临时文件，后续任务继续 |
| 空输出与截断 | 长度未知且正常读到空文件时结算为 0 字节、100%。已知非零长度却没有内容、少一字节或多一字节均失败。64 KiB 和 64 KiB + 1 的正常文件按原字节保存。遇到 `Interrupted` 重读，读足后仍需正常结束。文件内容可含 NUL、控制字节及非 UTF-8 数据 |
| 下载元数据 | 用原始 JSON 字节直接解码 `Vec<Download>`，覆盖空输入、逐字节截断、非法 UTF-8、孤立代理项、未知字段和转义后重名的字段。沿用 `Option<u64>`，缺省和 null 表示未知，0 至 `u64::MAX` 的整数可用，负数、小数、指数形式和上限加一拒绝。同名记录仍分配独立 ID。未验证桌面 IPC 预处理 |
| 路径文字 | `Request::check_download` 在原生对话框前检查远程目录和文件名。构造请求仍做结构检查，入队再整批核对本地及远程路径段。补拒 U+00AD、U+034F、U+180E、U+2061–2064、U+206A–206F、U+FFF9–FFFB、U+1D173–1D17A、U+E0001 和 U+E0020–E007F。仅有空白、连接符或变体选择符的路径段也拒绝。保留重复分隔符、正常表情、组合音标和文字中的连接符。转义解码后按 UTF-8 计，255 字节可用，256 字节拒绝 |
| 自动改名 | 后缀加入后按本地原始父路径拼写复核完整长度。Unix 临时目录用重复分隔符构造边界，4,096 字节成功，4,097 字节复制前失败，原件不变。内存模拟第 1,000 个候选可用或已占用，均不再检查第 1,001 个 |

修复前，新用例复现了重复声明和残缺状态尾部误报成功、读取计数超过缓冲区时线程越界，以及对话框前放过不可见字符。修复后下列验证全部通过。

## 离线验证

从工作树根目录执行。只读借用主线离线 registry 的 `cache` 和 `index`。Cargo 解包、构建、临时文件和测试数据均在本工作树的 `target/` 下。

```sh
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 首次准备隔离缓存时执行一次
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo build --manifest-path "$manifest" --offline --locked -p ops-ssh
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --lib transfer:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --test transfer_hardening --test transfer_hardening2 --test transfer_hardening3 -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh -- --test-threads=1
```

| 实跑范围 | 结果 |
| --- | --- |
| 传输专项 | 单测 30/30，三轮集成分别为 10/10、11/11、9/9，合计 **60/60**，其中本轮新增单测 7 项、集成 9 项 |
| 整包单测 | 162/162 |
| 整包集成 | 40 组，462/462 |
| 文档测试 | 1/1 |
| 整包合计，已含专项 | **625/625**，失败、忽略、过滤均为 0 |
| 离线开发构建 | 通过，退出码 0 |

新增用例只用假数据、内存通道、注入读取器和隔离临时目录。整包包含既有本机回环测试。stable 工具链缺少 rustfmt，未安装组件，未运行自动格式检查。未跑浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机、实际 SFTP 和真实数据库均未验收。
