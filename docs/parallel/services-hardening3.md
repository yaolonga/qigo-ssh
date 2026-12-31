# 第三十四轮 · systemd 服务状态解析加固（三）

分支 `parallel/services-hardening3`，基线 `fe2d9aa`。沿用[第一轮](services-hardening.md)的固定只读查询、整批校验和五列输出，以及[第二轮](services-hardening2.md)的描述处理。严格入口仍拒绝超长描述，桌面入口仍在校验后缩短描述。没有新增命令、写操作、依赖或返回字段。

## 本轮修正

改动前，服务单测 10 项、既有两组集成测试 13 项和 12 项全部通过。[新增集成测试](../../crates/ops-ssh/tests/services_hardening3.rs)首跑 **8/11 通过**。三项失败分别复现了负作业编号、只含 U+034F 的实例名和桌面描述省略部分的 U+034F 被接受。

- [服务解析器](../../crates/ops-ssh/src/services.rs)与同一 crate 的服务日志对齐，解码后增查 U+034F、U+1D173–U+1D17A、U+E0001 和 U+E0020–U+E007F。检查覆盖单元名、完整描述、作业文本和各层附加字段的键与字符串值。保留组合重音、补充平面汉字和补充变体选择符，名称仍按原文判重。
- 本轮将服务对象内的数字型 `job` 和可选的 `job_id` 视为无符号 32 位作业编号，范围为 0 至 4,294,967,295。两者均可省略。`job_id` 出现时必须是 JSON 整数。`job` 也允许 `null` 和作业类型文本，文本沿用 2,048 字节及控制字符检查。嵌套对象中的同名字段仍按普通元数据检查，合法负数和小数可保留在输入中。作业和其他附加信息均不传给界面。

## 补测边界

| 输入 | 实测行为 |
| --- | --- |
| 异常与截断 | 从第二项的指数数字开始，逐字符截断含代理对键、转义引号和作业编号的 JSON，所有不完整前缀均失败。拒绝非法转义、孤立代理项和残缺数字，不返回第一项 |
| 读取中断 | 两至四字节字符拆成两次读取可以还原，字符中间结束则失败。读到空数组、未闭合数组、完整数组或恰好 256 KiB 的完整数组后再遇超时或异常 EOF，均报错且不回显假数据 |
| 空输出 | 空数组用 CRLF 排到 4,096 行仍可返回零项，多一行就失败。空数组混入不可见字符、第二个值或半个数组也失败。空响应、空白、空数组和非空数组遇到负退出码、256 或 i32 两端值都失败 |
| Unicode 与超长字段 | 新增的 106 个不可见字符分别测试原字符和 JSON 转义。含代理对的单元名 255 与 256 字节、完全转义的三种状态 64 与 65 字节、作业文本及附加字段键和值 2,048 与 2,049 字节，均按解码后的长度判定 |
| 重复与总量 | 同一快照恰好 256 KiB、4,096 行、2,048 项时完整返回。分别多一字节、一行、一项都失败。末项用代理对转义与首项同名也失败。同一对象拒绝解码后重复的作业键和补充平面字符键，独立对象可以重用同一键 |
| 数值 | 两个编号字段都覆盖 0、上限和上限加一。拒绝负零、负数、超出 64 位的整数、800 位数字、小数和指数写法，包含会被浮点舍入到上限或下溢到零的输入 |

## 离线验证

本工作树使用 Cargo 和 rustc 1.101.0，借用主线 Cargo 离线缓存。编译产物、临时目录和测试数据放在本工作树的 `target/` 下。

```sh
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_TARGET_DIR="$PWD/target"
export HOME="$CARGO_TARGET_DIR/home" TMPDIR="$CARGO_TARGET_DIR/tmp" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --lib services::tests:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --test services_hardening --test services_hardening2 --test services_hardening3 -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked
```

修正后服务专项 **48/48 通过**，含单元测试 12 项、三组集成测试 13、12、11 项。本轮新增 2 项单元测试和 11 项集成测试。专项已计入下表。

| 检查 | 实测结果 |
| --- | --- |
| `ops-ssh` 单元测试 | 157/157 通过 |
| 集成测试 | 40 组，464/464 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **622/622 通过，0 失败、0 忽略、0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

新增测试只用内存假输出和模拟读取器，未执行 `systemctl`。整包既有测试使用本机回环和临时假数据。stable 工具链未安装 rustfmt，未运行自动格式检查。未跑浏览器回归，原生桌面、真实主机及其 `systemctl` 输出、真实数据库均未验收。
