# 第三十一轮 · SFTP 传输队列加固（二）

分支 `parallel/transfer-hardening2`，基线 `586cc8b`。本轮修改 [transfer.rs](../../crates/ops-ssh/src/transfer.rs)，新增[集成测试](../../crates/ops-ssh/tests/transfer_hardening2.rs)。沿用[上轮传输校验](transfer-hardening.md)和[桌面 ETA 规则](transfer-eta.md)，快照字段、前端平滑和 CSV 保持兼容。

## 路径与文件名

- 原有构造器已拒绝独立的 `..` 路径段。本轮补测 Unicode 目录、多重分隔符和 `./` 混用。入队时再核对本地路径是否以原文件名结束，拒绝尾随分隔符、`/.` 等会被 `Path::file_name` 折叠的目录写法。任一项无效则整批拒绝，队列不启动读取、不创建任务、不记传输审计。
- 本地路径、远程目录和源名检查控制字符、Unicode 行段分隔符、双向文本控制符以及 U+200B、U+2060、U+FEFF。保留空格、组合音标、含连接符的表情、标点和名称中的连续点。SFTP 路径按字面传递，`%2e%2e` 无 URL 解码。新增检查在入队时执行，未改原生对话框前的检查。
- Windows 本地文件名另拒绝设备别名、流分隔符、非法标点以及尾随空格或点。用纯函数检查大小写、扩展名、上标数字和相似合法名称，不打开设备。
- 下载冲突改名覆盖多字节文件名加 ` (1)` 后恰好 255 字节和超限至 256 字节两侧。前者保留原件并写入副本，后者失败且无残留文件。

## 长度、百分比与预计剩余时间

- 假读取器只返回 3 字节。已知源长度为 0 时拒绝多出的内容，为 `u64::MAX` 时识别提前结束。两种覆盖尝试都保留旧目标并清理临时文件。
- `Snapshot::from_rows` 复用队列的汇总逻辑。每项最多按自身已知总量计入进度比例，保留实际已传字节，对外字节字段仍封顶 `u64::MAX`。例如一项传了 1,000 B、估值 1 B，另有两项各待传 1 B，总进度为 33%。比例按 `u128` 计算，提交前仍最多 99%，测试覆盖总量为 `u64::MAX` 时每个整数百分点的前一字节和临界字节。
- Rust 新增按快照**原始速度**计算的 `Progress::eta_seconds` 和 `Snapshot::eta_seconds`，只返回计算结果，不增加序列化字段。单项已无剩余字节时返回 0，即使尚未提交。长度未知或仍有剩余但零速时返回 `None`。
- 整队仅统计等待和传输中任务，包含同名冲突。逐项剩余量最低为 0，按 `u128` 累加后只向上取整一次。总速为零、没有待传任务或存在未知长度待传项时返回 `None`。极大计数直接构造内存行，无需创建大文件。

## 离线验证

工作树没有独立的 `.local/cargo`。按项目已有方式只读复用项目离线 registry 的 `cache` 和 `index`，Cargo 主目录、构建产物、临时文件及测试数据均隔离在本工作树的 `target/` 下。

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
cargo test --manifest-path "$manifest" -p ops-ssh --offline --locked --lib transfer:: --quiet -- --test-threads=1
cargo test --manifest-path "$manifest" -p ops-ssh --offline --locked --test transfer_hardening --test transfer_hardening2 --quiet -- --test-threads=1
cargo build --manifest-path "$manifest" -p ops-ssh --offline --locked
cargo test --manifest-path "$manifest" -p ops-ssh --offline --locked -- --test-threads=1
```

| 实跑范围 | 结果 |
| --- | --- |
| 传输专项 | 单测 23/23，上轮集成 10/10，本轮集成 11/11，共 44/44 |
| 整包单元测试 | 149/149 通过 |
| 整包集成测试 | 28 组，339/339 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计，已含专项 | **489/489 通过**，失败、忽略、过滤均为 0 |
| 离线开发构建 | 通过，退出码 0 |

专项使用假数据、内存读取器与临时目录。整包包含既有本机回环测试。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机、实际 SFTP 和真实数据库均未验收。当前 stable 工具链未安装 rustfmt，未安装新组件。
