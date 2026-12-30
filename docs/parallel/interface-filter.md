# 网络接口地址族筛选

## 改动清单

- `src/interfaceFilter.ts` 新增纯函数筛选层。地址族按 `ipv4`、`ipv6` 数组是否有条目判断，`有 IPv4` 和 `有 IPv6` 包含双栈，`双栈`要求两组都有条目，`无地址`要求两组都为空。关键词会检查接口名、MAC、IPv4 和 IPv6 原文，之后与仅 UP、地址族取交集。地址族计数、UP 计数和总数都来自完整快照。提供单维和全部清除的纯函数。
- `src/Interfaces.tsx` 在原搜索和仅 UP 工具栏中加入地址族下拉框及完整快照计数。排序、列表和七列 CSV 共用地址族、关键词、仅 UP 交集后的接口数组，顶部汇总仍取完整快照。零匹配时可分别清除关键词、仅 UP、地址族或全部筛选。
- `scripts/test-interface-filter.mjs` 覆盖五种地址族选择、双栈包含关系、关键词与仅 UP 交集、完整快照计数、空数组及单维或全部清除。

## 验证

工作区没有可执行的系统 `node`，使用现有 `/opt/hatch-image/bin/bun` 1.4.4 作为 Node 兼容运行时。Bun 的测试发现规则要求文件名带 `.test`，因此测试期间临时建立并随后移除 `scripts/interface-filter.test.mjs` 软链接，目标文件仍是本文件列出的测试脚本。

- `bun test scripts/interface-filter.test.mjs` 通过，4 个测试、4 pass、0 fail。
- `bun node_modules/typescript/bin/tsc --noEmit` 通过。
- `npm run build` 已实际执行。TypeScript 阶段通过，Vite 默认配置加载器在共享 `node_modules/.vite-temp` 写入时收到 `EROFS`，该命令未完成，原因是共享依赖目录只读。
- 按交接约定以 `npm exec -- vite build --configLoader runner` 复验，141 个模块转换完成，生产构建通过，输出 `dist/index.html` 和 5 个资源文件，构建耗时 6.32 秒。Vite 仅报告既有的大 chunk 提示，没有构建错误。

## 合并注意事项

- 只合并 `src/Interfaces.tsx`、`src/interfaceFilter.ts`、`scripts/test-interface-filter.mjs` 和本记录。`src/interfaceList.ts`、`src/interfaceSort.ts`、`src/interfaceExport.ts` 保持未改动。
- `interfaceCsv` 仍由匹配接口数组驱动，因此命中一个地址时会展开该接口的全部 IPv4、IPv6 地址，排序顺序也沿用当前匹配接口顺序。
- `node_modules` 是本地未跟踪软链，不能提交。

## 未验收边界

- 未连接真实主机，未调用真实 SSH、IPC 或下载真实 IP/MAC 数据，测试只使用虚构接口。
- 未做原生 Tauri 窗口和真实浏览器 750×520 像素回归，构建验证不替代桌面布局验收。
- 默认 `npm run build` 受共享依赖目录只读影响，已用 `--configLoader runner` 完成等价 Vite 生产构建复验。
