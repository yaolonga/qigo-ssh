# 第十九轮 · 广播命令历史

分支 `parallel/broadcast-history`，基线 `54df241`。改动限于 `src/BroadcastPanel.tsx`、`src/broadcastHistory.ts`、`scripts/test-broadcast-history.mjs` 和本文。

## 使用与边界

- **记录时机**　整批逐项发送结束后，至少一个目标成功入队才记一次。成功仅表示输入已进入终端队列。全部失败、未确认和取消核对均不记录。发送中收起不影响记录，关闭结果后可在新草稿中选用。
- **原文与上限**　精确去重，最近一次成功入队的命令排在最前，最多 20 条。保留大小写、首尾空格和 Unicode 序列。每条最多 1024 个 Unicode 码点，超过时在草稿和核对页提示，整条跳过。广播仍按单行和 4096 个 UTF-8 字节校验。
- **回填与清空**　「从历史填入」按序号取完整原文并聚焦输入框。下拉预览超过 32 码点时省略中间部分。回填和清空均保留目标、筛选与回车开关。回填后可编辑，仍须核对并点「确认发送」。清空历史保留当前草稿。
- **隐私**　历史只存在弹窗外的 `useBroadcast` React 状态中，刷新或卸载后清空。只记命令，不附带目标、结果、片段名或发送时追加的回车。历史不写入本机存储、审计或 TXT、CSV 报告。请勿广播秘密。清空历史不会删除终端回显或远端 shell 记录。

## 工作树实测

恢复写权限后使用落盘源码、已有依赖和假数据离线运行。Node.js 22.14.0、npm 10.9.2。限制构建并发，Node 测试串行执行。

| 检查 | 结果 |
| --- | --- |
| 新增 `test-broadcast-history.mjs` | **11/11 通过**。覆盖空白、精确去重、满额淘汰、码点与字节边界、部分与全部失败、清空、预览和面板事件。回填、取消核对、清空均发送 0 次，编辑后确认发送 1 次 |
| 广播相关四份脚本 | **42/42 通过**，含上述 11 项、原广播 6 项、目标筛选 13 项、报告 12 项。失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验功能 |
| `npm run build` 使用下方临时加载器参数 | 退出 0。TypeScript 5.8.3 通过，Vite 6.4.6 转换 150 个模块。6 个产物共 1,048,141 字节，主 JS 536.73 kB，gzip 后 169.87 kB。保留超过 500 kB 的体积提示 |

此前只读环境中默认加载器写入共享 `node_modules/.vite-temp` 时遇到 `EROFS`。本轮只为 Vite 构建子进程追加 `--configLoader runner`，未修改构建脚本、依赖软链或配置。

```bash
export GOMAXPROCS=2 RAYON_NUM_THREADS=2 UV_THREADPOOL_SIZE=2
loader="if(process.argv[2]==='build'&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')"
NODE_OPTIONS="--v8-pool-size=2 --import=data:text/javascript,$loader" npm run build
node --experimental-strip-types --test --experimental-test-isolation=none --test-concurrency=1 --test-reporter=spec scripts/test-broadcast-history.mjs
node --experimental-strip-types --test --experimental-test-isolation=none --test-concurrency=1 --test-reporter=spec scripts/test-broadcast-history.mjs scripts/test-broadcast.mjs scripts/test-broadcast-report.mjs scripts/test-broadcast-target-filter.mjs
```

## 补充检查与待验收

此前使用同一实现做了内存检查，不重复计入 42 项。独立 Map 模型对照 10,000 步全部一致。React 模拟挂载检查 8 次无效启动、6 批共 18 次模拟输入和 6 份审计回执，验证发送锁、收起、审计失败、报告隔离和卸载清空。

750×520 静态核算按汉字 1 em、数字等宽 8 px 估算。工具栏约 504 px，可用 524 px。长命令提示下草稿约 454.85 px，核对提示按三行约 478.1 px，上限 478.4 px。两个下拉框可收窄，工具栏允许换行，目标列表可滚动。用 0、1、20 条历史检查了草稿和结果的静态渲染。

未跑全量浏览器回归，未实测浏览器或 WebView 布局、原生下拉、输入法和焦点。原生桌面、真实主机、SSH 和 PTY 未验收。主线整合时需同步根文档中关于客户端广播历史的隐私说明。

## 提交状态

恢复工作树写权限后按四个指定路径尝试提交。Git 元数据仍只读，`git add` 创建 `index.lock` 失败，退出码 128，未进入 `git commit`，未重试。四个文件已保留在工作区，未暂存。整合时排除原有 `node_modules` 软链和构建产物。
