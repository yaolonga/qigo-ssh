# 第四十一轮 · 本地连接存储加固（五）

分支 `parallel/store-hardening5`，基线 `f41b429`。对照[第四轮记录](store-hardening4.md)和前四轮测试，改动限于 [store.rs](../../crates/ops-ssh/src/store.rs)、[route.rs](../../crates/ops-ssh/src/store/route.rs)、[backup.rs](../../crates/ops-ssh/src/store/backup.rs)、[新增集成测试](../../crates/ops-ssh/tests/store_hardening5.rs)和本文。文件格式、大小限额及写入流程不变，未新增写操作。

## 校验与诊断

- **不可见字符**　连接名称、用户名、分组、标签、私钥路径、最终 ID 和跳板引用沿用原有校验顺序，补查 4 个速记格式控制符 U+1BCA0–U+1BCA3，以及 3,769 个未分配且默认可忽略的码点 U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF、U+E01F0–U+E0FFF。用本机 Node 的 Unicode 16.0 属性表逐码点核对，合计 **3,773** 个。U+E0100–U+E01EF 仍可随文字保留，参与字节计数和精确匹配。
- **跳板不存在**　引用本身合法、目标却不存在时，本地列表和 v1 备份导入按各自输入顺序提示「第 2 条连接引用的跳板机不存在」等信息。序号从 1 开始，提示不再带入连接名。已有的逐跳指纹诊断不变。
- **兼容性**　旧配置即使正常使用了速记控制符，也会整份读取失败。程序保留原件，不自动移除字符或改写引用。请先备份原件，核对对应文本、ID 和引用后再重读。

## 新增只读集成测试

仅在隔离临时目录写入合成的 `servers.json`，模拟连接串由片段拼接。首条连接具备模拟共享条件。拒绝样本逐一核对 `list`、`get`、`route`、`desktop_profiles` 和 `shared_profiles`，确保各入口返回相同错误，不泄露测试标记、不返回合法前缀，文件字节及目录项保持原样。

| 范围 | 新增边界 |
| --- | --- |
| Unicode 与控制字符 | 逐个检查 3,769 个保留码点单独出现和夹在正文中的情况。4 个速记控制符和保留区间端点分别以原文和 JSON 转义在名称第 128 字节结束。另查相邻码点、字面反斜杠、空白分组、重复标签、用户名和路径 |
| ID 与引用 | 引用和目标同时含禁用字符也拒绝。分别以 U+E0100、U+E01EF 结尾的两个 128 字节 ID 能独立解析，转义后重复 ID 和 129 字节引用失败。悬空引用按记录定位，修复后同一实例可重读 |
| 异常、空输入与截断 | 空字段名、键内 NUL、孤立代理码元、非法十六进制、CRLF 后截在键名转义或代理对内部。空跳板引用与 null 区分，空用户名不能沿用共享，空认证方式或空私钥路径拒绝 |
| 文件限额 | 转义键完整且文件正好 2,097,152 字节可读。相同大小截在键名的十六进制转义中提示第 2 行意外结束，多 1 字节优先报大小超限 |
| 重复键 | 名称、主机、用户名和空分组用全转义键重复，即使两次值相同也整份拒绝 |
| 数值 | 端口和最近使用时间在整数上限后追加 96 个零并配负指数，正负两种均拒绝。另查超出有符号 32 位范围的指数、带指数的零与负零、Unicode 负号、全角数字和前导零 |

## 单并发离线验证

Rust 和 Cargo 均为 1.101.0。仅借用主线 Cargo 的 registry 缓存与索引，解包、编译、模拟用户目录和测试临时文件均在本工作树 `target/` 下。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 只在首次准备离线缓存时执行
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test store_hardening5 -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

原实现运行新增专项，6 项通过、5 项失败。其中 4 项复现不可见字符漏检，1 项复现悬空引用回显连接名。修复后专项 **11/11 通过**，离线开发构建退出码 0。中断前未完成的构建不计入结果。

| 最终整包实跑范围 | 结果 |
| --- | --- |
| 单元测试 | 198/198 通过 |
| 集成测试（68 个目标） | 752/752 通过，含五轮存储专项 14 + 11 + 12 + 11 + 11 = 59 项、`usage` 8 项、`backup` 14 项和 `proxy_jump` 9 项 |
| 文档测试 | 1/1 通过 |
| `ops-ssh` 合计 | **951/951 通过**，0 失败、0 忽略、0 过滤，退出码 0 |

新增专项只调用读取和校验接口。整包含已有的本机回环测试。未运行浏览器回归或 Tauri 构建，原生桌面、Windows 真机、真实主机与真实数据库均未验收。当前工具链未安装 `rustfmt`，未运行自动格式化。

**本地提交**　Git 元数据只读，暂存时无法创建 `index.lock`。按指定身份尝试一次 `git commit --only`，因两个新文件未能加入索引而失败。上述五个文件均留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
