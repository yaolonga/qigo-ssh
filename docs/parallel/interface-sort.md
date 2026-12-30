# 网络接口排序与仅 UP 筛选

第十轮并行开发，分支 `parallel/interface-sort`，基线 `9ff4edc`。

## 改动清单

- `src/Interfaces.tsx` 在搜索框旁增加「仅 UP」，下方提供「原序」「名称」「链路状态」「地址数」。默认按快照原序显示全部接口。选择新键从升序开始，重复点击切换方向，当前方向用箭头和无障碍名称标明。「原序」只重置排序。零匹配时禁用 CSV，「清除筛选」清空搜索、关闭仅 UP、保留排序并将焦点移回搜索框。空快照仍提示「暂无网络接口」。
- `src/interfaceSort.ts` 提供排序、方向切换和管理状态过滤纯函数。主动排序只改副本。名称按原文区分大小写比较。地址数为每个接口的 IPv4 和 IPv6 条目数之和，无地址计 0。地址数或链路状态相同时，两个方向都按名称升序。
- `scripts/test-interface-sort.mjs` 用假数据测试三键双向、切换和恢复、同值回退、未知链路、空数组、无地址、搜索交集、汇总与 CSV。边界用例对 1,024 个接口分别按原输入和反转输入排序，六组结果一致。单个接口有 128 条 IPv6 地址，搜索命中末条后导出全部 128 行。
- `docs/parallel/interface-sort.md` 记录本路口径、验证和合并注意事项。

## 状态与数据口径

- `up` 是来自 `flags` 的管理状态。「仅 UP」、已启用汇总、接口徽标和 CSV 状态列都看这个布尔值。管理状态已启用时，即便链路为 `DOWN` 或 `UNKNOWN` 也会通过「仅 UP」。
- 链路排序使用 `operState`。取解析器列出的已知值，升序依次为 `UP`、`DOWN`、`NOTPRESENT`、`LOWERLAYERDOWN`、`TESTING`、`DORMANT`，降序反转这六项。`UNKNOWN` 和未识别值始终排最后。
- `interfaceList` 保留名称、MAC、单条带前缀 IP 的原有搜索规则。搜索结果与「仅 UP」取交集后排序。列表和 CSV 共用这份接口数组。列表每个接口显示一次，CSV 才按 IPv4、IPv6 依次展开，保留组内原序及无地址接口的空地址行。命中一条地址也会导出该接口的其他地址。
- `interfaceSummary` 仍直接读取完整的 `snapshot.rows`。接口总数、已启用数、IPv4 和 IPv6 地址总数均不随筛选或排序改变。「显示」的分子为匹配接口数。

## 实际验证

沿用 `HANDOFF.md` 的离线复验 shell，项目根为当前 worktree，`HARBOR_SSH_DATA="$PWD/.local/data-interface-sort"`。使用 Node.js 22.14.0、npm 10.9.2 和预置依赖。

| 命令或检查 | 真实结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-interface-sort.mjs` | 最终 13/13 通过，失败、取消、跳过、待办均为 0 |
| `node --experimental-strip-types --test scripts/test-interfaces.mjs scripts/test-interface-export.mjs scripts/test-interface-sort.mjs` | 最终 22/22 通过，含搜索 5 项、导出 4 项、排序与筛选 13 项，失败、取消、跳过、待办均为 0 |
| `npm run build` 默认配置加载器 | TypeScript 检查通过，Vite 向只读的 `node_modules/.vite-temp` 写入配置临时文件时遇到 `EROFS`，退出码 1 |
| `npm run build` 使用下方临时环境 | 退出码 0。TypeScript 5.8.3 检查和 Vite 6.4.6 生产构建通过，转换 118 个模块，生成 6 个产物 |
| Node 内存组件检查 | 通过。用 esbuild 在内存编译面板，模拟快照、React 钩子和下载链接，检查静态渲染及回调。4 个假接口中筛出 2 个，CSV Blob 有 3 行数据，完整汇总不变。验证了排序、零匹配禁用、清除后调用聚焦、保留排序、恢复原序与空快照 |
| `git diff --check` 及新文件的 `git diff --no-index --check` | 四个文件均无空白错误 |

预置 `node_modules` 为只读依赖目录的符号链接。`scripts/build.mjs` 直接调用 Vite，未转发命令行参数。复验时用以下临时环境，仅给 Vite 构建进程追加官方的 `--configLoader runner` 选项。保留原有类型检查和生产构建，未改动依赖链接、构建脚本或配置。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]?.endsWith('/vite/bin/vite.js')%26%26process.argv[2]==='build')process.argv.push('--configLoader','runner')" npm run build
```

## 合并注意事项

- 提交流程在 `git add` 阶段因 Git 元数据只读而无法创建 `index.lock`，退出码 128。未进入 `git commit`，未重试。四个文件保留在工作区，尚未暂存。预置的未跟踪 `node_modules` 链接不在本路改动内。
- 只取改动清单中的四个文件。保留 `interfaceList.ts`、`interfaceExport.ts`、`style.css` 与现有 IPC。排序和筛选只保留在当前会话的面板内存中。刷新失败仍沿用上次成功快照。
- 主线更新 README 和 HANDOFF 时注明默认原序、链路排序与管理状态的区别、按接口计数及按地址展开导出。合并后由主线统一跑全量验证。

## 未验收边界

本路未运行浏览器回归。没有验收窄屏布局、实际键盘焦点和读屏、浏览器或原生 WebView 下载落盘、原生桌面、真实 SSH 主机与远端命令，也没有打包安装。组件检查只覆盖内存中的渲染、回调和下载内容。
