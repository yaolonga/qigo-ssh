# 第四十六轮 · 监听端口解析加固（七）

分支 `parallel/ports-hardening7`，基线 `983a74b`。核对[第六轮记录](ports-hardening6.md)和前六轮用例后，仅改[端口解析器](../../crates/ops-ssh/src/ports.rs)，新增[内存假输出测试](../../crates/ops-ssh/tests/ports_hardening7.rs)和本文。固定只读命令、成功输出格式、字段上限、返回值及错误文案保持不变。

## 诊断边界

非零退出时，解析器逐行跳过进程名。原先从 `users:(("` 的首字母起截掉余下内容，会把 `ss: not foundusers:(("…` 中的 `found` 误认成独立单词。保留分隔符后，词尾检查仍能看到紧邻的 `u`，进程名中的文字不参与分类。

## 新增用例

| 场景 | 检查内容 |
| --- | --- |
| 诊断和截断 | 七个短语逐一紧贴完整字段或截断的进程名，单独出现时报通用失败，单独 CR 后仍可识别断连。插入一个 ASCII 空格后恢复各自的诊断 |
| 空列表后有残片 | 只有结束标记时返回零项。再追加第二个标记的任一非空、不完整前缀，均拒绝整批 |
| 重复端点和字段上限 | 三行相同的带接口后缀的 IPv4 映射 IPv6 端点按行保留。仅改中间行，端口 65535 通过，65536、−1 和 4294967297 失败。进程名的前 252 字节相同，末尾加 U+FFFD 恰好 255 字节时通过，换成等宽的 U+202E 或 U+FFFF，或换成使名称达到 256 字节的 U+10FFFD 均失败 |

## 本工作树离线验证

中断后首次恢复时工作树只读，测试与构建均在打开 `.cargo-build-lock` 时退出 101。恢复写权限后复用主线 `.local/cargo/registry` 的 `cache` 和 `index`，沿用[项目离线设置](services-hardening.md)。编译产物、临时目录和测试数据放在本工作树的 `target/` 下。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test ports_hardening7
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```
