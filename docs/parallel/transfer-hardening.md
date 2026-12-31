# 第二十八轮 · SFTP 传输队列加固

分支 `parallel/transfer-hardening`。改动限于 [transfer.rs](../../crates/ops-ssh/src/transfer.rs)、[传输集成测试](../../crates/ops-ssh/tests/transfer_hardening.rs) 和本文。桌面端继续使用 `Queue::new`，快照字段及五种状态保持兼容。

## 队列和冲突

- 每个会话按入队顺序串行执行。每批 1 至 1,000 项。重复选择同一文件仍产生独立 ID，依次检查实际目标。同一队列的多个克隆传入 `snapshot` 时只统计一次，名称相同的不同队列各自统计。
- 同名冲突保持 `waiting` 且 `conflict = true`，暂停该会话。跳过记为取消，覆盖与自动改名重新检查目标。“本批全部应用”只影响同批等待项。已取消或已处理的冲突不能再次选择。
- 等待项可立即取消。复制中收到取消请求后先保持 `running`，停止计速并禁止再次取消，阻塞调用返回后转为 `cancelled`。即使此时读取报错，也保留首次取消原因。进入改名提交后拒绝取消，提交结果决定 `completed` 或 `failed`。
- 失败和取消保留单项已传字节，总进度排除这两类。仅在线的失败项可重试，重新分配 ID 和批次，清零进度并排到队尾，重新确认覆盖。断开后禁止重试和新入队。

## 边界处理

| 场景 | 行为 |
| --- | --- |
| 空文件与未知长度 | 已知零字节提交前为 0%，未知长度的总量和百分比为空。实际检查结果优先于目录估值，成功后按实传长度结算为 100% |
| 已传超过估值 | 保留实传字节，提交前百分比向下取整且最高 99%。已知源长度与复制结果不符仍按失败处理 |
| 超大队列 | 用 `u128` 累加并计算比例，对外的字节字段仍封顶到 `u64::MAX`。两项各为 `u64::MAX`，一项正在提交、另一项等待时，合计进度为 50% |
| 零速与停止 | 复制速度按字节和纳秒做整数运算，沿用 100 毫秒最小计时。尚未开始写入、正在中止、正在提交和已结束时均为 0 B/s |
| 空格与 Unicode | 保留连续空格、中文、表情及组合字符。远程完整路径和单个文件名沿用 4,096 与 255 个 UTF-8 字节的上限，计入拼接分隔符 |
| 超长路径 | 新增入队检查。本地完整路径按 `OsStr` 编码限制为 4,096 字节，拒绝内嵌 NUL。上传还须容纳同目录的 `.harbor-<UUID>.part`。任何一项超限时整批拒绝，不创建任务或传输审计。操作系统和远程文件系统仍可能有更低限额 |

## 离线验证

新增 `Queue::with_download_source` 用于注入读取器，复用现有下载保存、冲突、临时文件、提交及审计流程。集成测试只用假数据和隔离临时目录，通过通道控制读取返回的时机。超大计数的单元测试直接设置字节计数，无需创建大文件。

本工作树没有独立的 `.local/cargo`，默认离线缓存缺少 `base64`。按 `crates/ops-ssh/Cargo.lock` 从项目已有的 `.local/cargo/registry` 只读复制索引条目及 46 个依赖包到本工作树的 `target/cargo-offline`。以下命令从工作树根目录执行，使用准备好的缓存。

```bash
export RUSTUP_HOME="$HOME/.rustup" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/crates/ops-ssh/target"
export CARGO_HOME="$CARGO_TARGET_DIR/cargo-offline" TMPDIR="$CARGO_TARGET_DIR/tmp"
export HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh --lib transfer:: -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh --test transfer_hardening -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh -- --test-threads=1
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh
```

| 实跑范围 | 结果 |
| --- | ---: |
| 传输单元测试 | 22/22 通过 |
| 新增传输集成测试 | 10/10 通过 |
| 整包单元测试 | 135/135 通过 |
| 整包集成测试 | 204/204 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计，含上述专项 | **340/340 通过，0 失败，0 忽略** |
| 离线开发构建 | 通过，退出码 0 |

当前 stable 工具链缺少 rustfmt，未安装组件。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机、实际 SFTP 传输及真实数据库均未验收。
