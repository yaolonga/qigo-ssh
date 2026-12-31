# 第二十九轮 · 本地连接存储加固

范围为 `ops-ssh` 的 `Store` 与 `servers.json`。保留原有的连接数组、字段名、v1 备份格式和桌面端写入互斥约定。

## 读写边界

| 情形 | 处理 |
| --- | --- |
| 数据目录或配置文件不存在 | 列表为空，读取不创建文件。首次保存创建目录和配置，删除最后一项后保留 `[]` |
| 文件存在 | 沿用片段与转发规则的普通文件检查，拒绝目录、文件软链和悬空软链。读取最多取上限加 1 字节 |
| 空文件、截断、损坏、非法 UTF-8、尾随数据 | 整份拒绝，保留原字节。修复后下次操作重新读取 |
| 结构和字段 | 顶层须为数组，元素须为对象，`auth` 须为字符串。先检查结构，再从原始字节反序列化，保留对重复键、未知字段和字段类型的检查 |
| 连接与跳板 | 逐条校验后检查全部 ID 及跳板关系。落盘 ID 沿用备份导入的 128 字节文本规则，拒绝空白、控制字符及重复 ID。新建草稿仍用空 ID 请求分配 UUID。空白名称不能保存或载入 |
| 旧配置 | 缺少分组、标签、收藏与最近使用时间时沿用默认值。读时整理分组和标签，不主动改写文件。OpenSSH 导入的未授权连接可暂缺用户名，普通编辑必须补齐 |
| 指纹 | 保留读取异常指纹后的逐跳诊断。写入前复核整份候选数据的字段、指纹、ID 和跳板关系，仍带异常指纹的候选数据不能写入 |

**新增限制**　`servers.json` 读写均限 2 MiB（2,097,152 字节），包含空白。写入按格式化后的实际字节数检查，紧凑文件或合并后的备份可能在保存时超限。超过上限的旧文件会保留，需先备份并缩减到限额内。原有备份文件限额独立计算。

**原子替换**　沿用同目录 `NamedTempFile`、`write_all`、`sync_all` 和 `persist`。校验或编码超限时不会创建写入临时文件。测试验证了替换失败后临时文件清理与重试，以及 Unix 下已打开的读取句柄仍能读完旧内容。未模拟断电或多进程并发写入。

**凭据边界**　`auth` 只记录认证方式，`keyPath` 只记录本机路径。密码、私钥内容和口令没有存储字段，普通保存不能指定指纹。测试以假标记检查配置及审计，不使用真实凭据。含未知字段的损坏文件原样保留。连接名称、用户名、路径等仍是明文元数据，请勿在这些字段中填写秘密。失败操作可能单独追加审计记录。

## 离线验证

在本工作树根目录使用 Rust 和 Cargo 1.101.0。工作树没有独立 `.local/cargo`，按 `crates/ops-ssh/Cargo.lock` 只读复用项目 Cargo 缓存中的索引条目和 46 个依赖包。下列命令使用已准备好的工作树内缓存，构建和测试均为单并发。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_TARGET_DIR="$PWD/crates/ops-ssh/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true
export CARGO_HOME="$CARGO_TARGET_DIR/cargo-offline" TMPDIR="$CARGO_TARGET_DIR/tmp"
export HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
export RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_INCREMENTAL=0
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$TMPDIR" "$HOME"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --locked --offline -p ops-ssh --test store_hardening -- --test-threads=1
cargo test --manifest-path "$manifest" --locked --offline -p ops-ssh --lib store::tests:: -- --test-threads=1
cargo test --manifest-path "$manifest" --locked --offline -p ops-ssh --quiet -- --test-threads=1
cargo build --manifest-path "$manifest" --locked --offline -p ops-ssh
```

改动前，原有 `store::tests` 6/6 通过。新增集成测试在原实现上 8 项通过、6 项失败，复现空白 ID、位置数组、悬空软链、异常指纹重写及读写超限问题。

| 改动后实跑范围 | 结果 |
| --- | --- |
| `store_hardening` 集成测试 | 14/14 通过，含 2 项 Unix 专项 |
| `store::tests` 单元测试 | 8/8 通过，新增 2 项检查候选数据和替换失败 |
| 整包单元测试 | 144/144 通过 |
| 整包集成测试 | 22 个测试文件，254/254 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计，已含上述专项 | **399/399 通过，0 失败，0 忽略，0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

新增测试只使用临时目录和假数据。整包既有网络测试使用本机回环。未跑浏览器回归或 Tauri 构建，原生桌面、Windows 真机、真实主机和真实数据库均未验收。
