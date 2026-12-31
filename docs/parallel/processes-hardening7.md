# 第四十五轮 · 进程列表解析加固（七）

分支 `parallel/processes-hardening7`，基线 `b85dad8`。对照[第六轮记录](processes-hardening6.md)及前六轮测试，修改[进程解析器与读取单测](../../crates/ops-ssh/src/processes.rs)，新增[内存假输出集成测试](../../crates/ops-ssh/tests/processes_hardening7.rs)。固定九列只读查询、返回字段、各项限额和整批失败规则保持不变。未增加写操作、远端命令或依赖。

## 复现与修复

恢复工作树后，原进程单测 **15/15** 通过。新集成测试在修改解析器前 **2/8** 通过，6 项失败，退出码 101。修复后 **8/8** 通过。扩展重复行用例并增加读取单测后，专项复跑单元 **16/16**、第七轮集成 **8/8** 通过。

- **Unicode 非字符**　原先 U+FDD0 可以单独充当用户名，含 U+FFFF 的重复行也能进入 PID 判重。现与[监听端口进程名](ports-hardening6.md)一致，整行拒绝 U+FDD0–U+FDEF 和 17 个平面末尾各两个码点，共 66 个。即使远端有意把非字符用作内部标记，整份快照也会被拒绝。
- **非零退出诊断**　原先单独的 CR 会让截断行遮住后面的诊断，也可能把 CR 后进程中的 `timeout` 或 `ps: not found` 误当诊断。现按 CR 或 LF 分段，逐段判断前两列，跳过空段，保留退出码优先级、短语边界和固定中文提示。成功快照仍要求 LF，禁止 CR。

## 新增边界

| 场景 | 假输出及判定 |
| --- | --- |
| 名称与字节宽度 | 逐一将 66 个非字符作为用户名、进程名或放在第 64、255 字节末尾，均拒绝。U+FDCF、U+FDF0、字面 `\uFFFF` 及各平面末尾非字符之前的码点原样保留，含 U+FFFD。用户名多一个字母或进程名多一个尾空格即超限 |
| 截断与控制字符 | 截断行后仅用 CR 隔开的 8 种诊断均可识别。短语不能跨 CR。CR 后的进程行不能提供错误原因，也不能覆盖此前的权限诊断 |
| 空输出 | 零字节、单独 CR、混合空行在成功退出时报未返回，在普通非零退出时报通用失败。表头加 LF 可表示空列表，后接这些控制字符会失败 |
| 进程号边界 | CR 后的两列编号在范围内时跳过该段，包括 PID 2,147,483,647。任一列为 2,147,483,648、负数或补零到 11 位时，成功快照报字段错误，非零退出仍识别该段的超时诊断 |
| 重复与超限 | 第 2,048 行的补零重复 PID、255 字节进程名及填充共 1,024 字节，先于后续截断行报重复。将名称内 U+FFFD 换成等宽 U+FFFF 或把行增至 1,025 字节，先报字段错误。两种坏行移到第 2,049 行均先报行数超限 |
| 读取与总量 | CR 后的权限诊断恰好结束于 512 KiB 时可识别，退出码 255 仍优先提示断开。多一个 LF 或无效字节均先报超限。模拟流只读至第 524,289 字节，后续数据保持未读 |

## 本工作树离线验证

Cargo 与 rustc 均为 1.101.0。沿用[离线步骤](services-hardening.md)，通过本工作树 `target/cargo-home/registry` 下的 `cache` 和 `index` 软链借用主线 `.local/cargo/registry` 缓存。编译、临时目录、HOME 和测试数据均隔离在本工作树的 `target/`。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 验证范围 | 实跑结果 |
| --- | --- |
| 进程专项，已计入整包 | 单元 16，第一至七轮集成依次 11、10、10、9、9、8、8，合计 **81/81 通过** |
| `ops-ssh` 单元测试 | 210/210 通过 |
| 集成测试 | 84 组，897/897 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **1,108/1,108 通过，0 失败、0 忽略、0 过滤**，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

当前 stable 工具链缺少 `rustfmt`，未安装额外组件。新增测试只用内存假输出和模拟读取流，整包含既有本机回环测试。未执行真实 `ps`，未跑浏览器回归。原生桌面、Windows 真机、真实主机和真实数据库均未验收。若远端缩短名称后仍保留合法九列和 LF，无法由快照推断原始名称长度。

**本地提交**　核对文档链接、测试合计与改动空白后，仅指定本轮三份文件尝试一次本地提交。沙箱中的 Git 工作树元数据只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行。三份改动保留在工作区，未暂存、未重试、未推送，排除了 `node_modules` 软链和构建产物。
