# 端口转发规则列表排序

第十一轮，分支 `parallel/forward-sort`，基线 `7830e6b`。

| 文件 | 改动 |
| --- | --- |
| `src/Forwards.tsx` | 在计数与导出工具栏加入默认顺序和三个排序按钮，列表与下载共用排序结果 |
| `src/forwardSort.ts` | 纯函数处理方向切换、类型和状态顺序、名称与 ID 的并列规则 |
| `scripts/test-forward-sort.mjs` | 用虚构规则和状态验证排序、输入不变、组合筛选及 JSON 行序 |
| `docs/parallel/forward-sort.md` | 记录行为、验证结果与合并边界 |

## 排序与数据范围

当前连接的已保存规则和启动中、运行中的快照仍按规则 ID 合并。默认保留合并后的顺序，同 ID 的活动快照替换原行，新增的活动行排在末尾。关键词（名称或单个端点）、类型和状态筛选取交集，排序只作用于匹配行。计数仍为匹配数与合并后的总数。

| 排序键 | 首次点击的升序 |
| --- | --- |
| 名称 | 按原始字符串的 UTF-16 码元顺序比较，区分大小写，保留空白，数字按文本比较 |
| 类型 | 本地 `local`、远程 `remote`、动态 `dynamic`，与类型筛选菜单一致 |
| 状态 | 运行中 `running`、启动中 `starting`、已停止 `stopped`、出错 `error` |

- 再点同一键切换升降序，换键从升序开始。降序仅反转主键，未知类型或状态在对应排序的两个方向都排最后。同值按名称升序，再按规则 ID 升序，完全相同保留输入顺序。
- 运行中的警告和停止原因不改变状态。状态快照可用时缺项按已停止处理。快照读取失败时，指定状态仍无匹配，选全部状态后按状态排序的行均视为未知，按名称和 ID 升序排列。
- 按钮组复用 `process-tools` 并允许换行。用 `aria-pressed` 标记当前选择，箭头和无障碍名称提示方向。切换排序回到列表顶部，轮询更新不重置滚动。零匹配或空列表禁用排序和导出，清除筛选及刷新保留排序。点「默认」或重开面板恢复原顺序。
- 基线中行渲染与 `downloadForwards` 共用 `matches`，`forwardJson` 按输入顺序逐条取字段。本轮两者继续共用 `matches`，JSON 包含当前显示顺序下的全部匹配行。仅导出 `id`、`profileId`、`name`、`type`、`localHost`、`localPort`，本地另含 `targetHost`、`targetPort`，远程另含 `remotePort`。不附带运行状态或排序设置。

## 本工作树验证

沿用 `HANDOFF.md` 的复验 shell，使用 `HARBOR_SSH_DATA="$PWD/.local/data-forward-sort"`、现有依赖和假数据。Node.js 22.14.0，npm 10.9.2。

| 命令 | 实测结果 |
| --- | --- |
| `npm run build` | TypeScript 5.8.3 的 `tsc --noEmit` 通过。Vite 默认加载器写入共享的 `node_modules/.vite-temp` 时遇到 `EROFS`，命令退出码 1 |
| `node node_modules/vite/bin/vite.js build --configLoader runner` | Vite 6.4.6 生产构建通过，退出码 0。转换 122 个模块，耗时 7.54 秒，`dist/` 共 6 个文件、982,164 字节 |
| `node --experimental-strip-types --test scripts/test-forward-sort.mjs` | 15/15 通过，失败、取消、跳过、待办各 0 |
| `node --experimental-strip-types --test scripts/test-forward-list.mjs` | 既有筛选与导出测试 15/15 通过，失败、取消、跳过、待办各 0 |

以下为一次性内存检查，单独计数。

- 枚举 6 条虚构规则的 720 种输入顺序。三键双向共 4,320 次排序与预期一致，720 次默认顺序均保持原样。
- 使用 React、模拟 DOM 和模拟后端挂载面板，检查空列表、连接隔离、活动快照合并、按钮与方向、滚动重置、零匹配、清除筛选、刷新、快照失败及重开。默认、六种排序与一次筛选合计 8 份 Blob，行序均与面板一致，8 个模拟对象 URL 均已回收。排序、筛选和导出新增后端调用与刷新均为 0。按排序后的行模拟启动 1 次、停止 2 次，规则 ID 正确，其中 1 次停止发生在规则读取失败后。
- 用 TypeScript 语法树与基线对照，`Forwards.tsx` 的 6 处 `api.invoke` 调用及参数保持一致。

## 合并注意事项与未验收边界

- 本工作树尝试提交时，`git add` 无法在只读的 Git 元数据目录创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。以上四个文件留在工作区，收取改动时请排除已有的 `node_modules` 软链。
- 合并时请更新 README「筛选转发规则与导出 JSON」中保留原顺序的说明，补充默认顺序、三键方向及导出跟随列表。排序仅保存在面板内，不改完整规则校验、启停、轮询、存储、IPC、共享样式或后端。根文档和全量验证留给整合会话。
- 本路未跑全量浏览器回归、全量 Node 或 Rust 测试。模拟 DOM 未测量布局。请在 750×520 和 320×520 下复核深浅主题、按钮换行、键盘焦点、列表滚动和长名称。未启动原生桌面，未验收 WebView 下载落盘，未连接真实主机或实测 SSH 转发。
