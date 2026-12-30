# Docker 容器列表排序

第十轮分支 `parallel/container-sort`，基线 `9ff4edc`。改动限于以下四个文件。

| 文件 | 改动 |
| --- | --- |
| `src/Containers.tsx` | 增加默认、名称、镜像和状态按钮，显示当前方向。列表与 CSV 共用已排序的匹配行 |
| `src/containerSort.ts` | 纯函数切换排序方向、比较名称和镜像、按 Docker 运行状态排序 |
| `scripts/test-container-sort.mjs` | 11 项假数据测试，含筛选、汇总与 CSV 的组合验证 |
| `docs/parallel/container-sort.md` | 记录排序规则、实测结果、合并事项和验收范围 |

## 用户操作和数据范围

- **默认**直接使用 `containerList` 的结果。运行中排在前面，其余状态合为一组，两组内按忽略大小写的名称字典序、短 ID 升序排列。有匹配行时点击「默认」可恢复该顺序。例如同组的 `worker-10` 默认在 `worker-2` 之前。
- **名称、镜像、状态**首次选中或切换字段时使用升序，重复点击反转方向。按钮箭头和辅助标签给出当前方向，悬停显示下一次操作。名称及完整镜像使用固定英语区域的 `Intl.Collator`，忽略大小写、区分重音、按数字段自然排序。名称升序时 `worker-2` 排在 `worker-10` 之前。主键相同时始终按名称自然升序、短 ID 文本升序回退。
- **状态升序**按 `running → restarting → paused → created → exited → removing → dead`，降序反转这七种状态。按 `state` 排序，健康检查等 `status` 说明不参与。当前后端只接受这七种状态，前端对未知值和空状态做防御处理，两种方向都将其放在最后。
- **会话和空态**排序保存在各在线会话自己的面板内。切换排序会回到列表顶部。首次没有成功快照时不显示排序和导出控件。空快照或零匹配时禁用全部排序按钮和 CSV，保留排序选择。刷新中或失败时仍可对上次成功的匹配行排序、导出。
- **筛选和汇总**沿用 `containerList` 对名称、镜像、短 ID 的搜索和 `group` 筛选。四组计数和占比仍按完整快照计算。显式排序只重排匹配行的副本，保留快照和默认列表。
- **CSV**原面板把筛选后的 `matches` 传给 `downloadContainers`，`containerCsv` 按传入行序写出。现在渲染和下载都取排序后的 `matches`，仍导出全部匹配行。七列字段、文件名、UTF-8 BOM、CRLF、转义和公式防护均未改动。

## 本工作树验证

在工作树根沿用 `HANDOFF.md` 复验 shell，设 `HARBOR_SSH_DATA="$PWD/.local/data-container-sort"`。Node.js 22.14.0、npm 10.9.2，离线使用已有依赖和假数据。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-container-sort.mjs` | 11/11 通过。覆盖默认与恢复、三键双向切换、大小写与数字段、前导零、名称和 ID 回退、七种已知状态和未知状态、输入逆序与冻结、空数组与单行、组合筛选、零匹配、CSV 行序和 2,048 行 |
| `node --experimental-strip-types --test scripts/test-containers.mjs scripts/test-container-export.mjs` | 原有列表 5 项、导出 11 项，合计 16/16 通过。两次 Node 测试均为 0 失败、0 取消、0 跳过、0 待办，均提示类型剥离为实验性功能 |
| `npm run build` | 首次类型检查通过，Vite 默认加载器写入只读的 `node_modules/.vite-temp` 报 `EROFS`，退出码 1。按下方命令切换配置加载器后退出码 0，TypeScript 5.8.3 检查与 Vite 6.4.6 生产构建通过，转换 118 个模块，生成 6 个文件、975,048 字节 |

构建脚本自行启动 Vite。复验时仅给该进程追加 Vite 支持的 `--configLoader runner` 参数，避免写入共享依赖目录。保留原构建脚本、项目配置和依赖链接。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

另用一次性 Node 脚本在内存中通过 esbuild 与 React 静态渲染面板，模拟快照、状态钩子和下载链接，调用实际按钮事件。**5/5 组通过**，覆盖首次加载及失败、空快照、默认与六种显式顺序和辅助标签、恢复默认与组合筛选、刷新中及失败后的导出。两份 CSV Blob 均核对了 BOM 和两条匹配行的 ID 顺序，额外刷新 0 次。

## 合并注意事项与未验收边界

- **未生成提交。** 仅对上述四个文件尝试一次暂存和提交。`git add` 因 Git 元数据只读无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。合并时需纳入 `src/Containers.tsx` 和三个未跟踪的新文件。工作树原有的 `node_modules` 链接不属于本次改动。
- 主线合并时统一更新 README 的「Docker 容器状态」搜索与排序说明、HANDOFF 和全量验证记录。保留默认顺序与显式自然排序的区别。`containerList.ts`、`containerExport.ts`、样式和后端均未修改，未新增 IPC、审计或持久化。
- 可用 Web Production 演示数据搜索 `fleet:`，点击「镜像」两次，降序列表和 CSV 应依次为 `tide-worker`、`beacon-export`。切至「运行中」应零匹配且禁用排序和 CSV，完整快照仍为全部 5、运行中 2、已停止 1、其他 2。
- 本工作树未配齐项目的浏览器预览依赖，未跑浏览器回归。合并后还需复核窄窗和深浅主题下的换行、滚动、键盘操作与辅助技术朗读。内存检查未覆盖浏览器或原生 WebView 下载落盘、电子表格导入。原生桌面、真实 SSH 主机与 Docker 输出、打包安装均未验收。
