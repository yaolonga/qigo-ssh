# 网络接口汇总与 CSV 导出

本路基于 `parallel/interfaces` 的基线 `4f97e6c`，只修改网络接口面板和对应的纯函数测试。

## 改动清单

- `src/Interfaces.tsx`
  - 在完整快照上显示接口总数、UP 数量、IPv4 地址总数和 IPv6 地址总数。搜索只改变列表与匹配数，不改变这四项汇总。
  - 增加浏览器 Blob 下载的当前筛选结果 CSV。空结果时按钮禁用，列表提示明确说明无法导出。下载失败显示浏览器设置提示。
  - 每个接口地址展开为一行。没有地址的接口保留一行，地址族和地址列为空。原有「IP / MAC 仅存内存，请勿外发」提醒始终保留。
- `src/interfaceExport.ts`
  - 提供完整快照汇总、地址展开、CSV 转义、防公式注入和按本地日期命名的纯函数。
  - CSV 列为接口名、索引、状态、链路类型、MAC、地址族和带前缀地址，使用 CRLF 行尾。
  - 当前 `NetworkInterface` IPC 类型没有暴露 `ifindex` 和 `link_type`。导出固定保留这两列，并兼容未来快照中的 `ifindex`、`ifIndex`、`index`、`linkType` 或 `link_type` 字段。当前数据模型没有这些字段时对应单元格留空，没有伪造内核索引或链路类型，也没有修改 API、查询或刷新流程。
- `scripts/test-interface-export.mjs`
  - 覆盖完整快照汇总、IPv4/IPv6 地址展开、无地址接口、CSV 引号与换行转义、公式前缀防护、空导出和日期文件名。
- `docs/parallel/interface-export.md`
  - 记录本路改动、实际验证结果、合并注意事项和未验收边界。

## 实际验证

命令沿用交接记录的本 worktree shell，使用 Node.js 22.14.0、项目内依赖和假数据。

| 命令 | 真实结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-interface-export.mjs` | 通过，4/4，失败 0、取消 0、跳过 0 |
| `node --experimental-strip-types --test scripts/test-interfaces.mjs scripts/test-interface-export.mjs` | 通过，9/9，失败 0、取消 0、跳过 0 |
| `npm run build` | 通过，TypeScript 检查和 Vite 6.4.6 生产构建完成，转换 94 个模块并生成 6 个产物 |
| `git diff --check` | 通过，无输出 |
| `node scripts/check-interfaces.mjs` | 未进入浏览器检查。启动阶段找不到 `puppeteer-core`，本 worktree 也没有交接记录中的 `.local/browser` 目录。未安装依赖，未重试扩大范围 |

## 合并注意事项

- 合并时只取 `src/Interfaces.tsx`、`src/interfaceExport.ts`、`scripts/test-interface-export.mjs` 和本记录文件。不要覆盖其他并行路的改动。
- 下载仍是浏览器 Blob 和临时对象 URL，没有新增 IPC。浏览器会在 CSV 前加 UTF-8 BOM 以便常见表格软件识别中文，纯函数返回的内容不含 BOM，便于测试和复用。
- `ifindex` 与 `link_type` 当前在后端解析后被丢弃。若后续要让真实导出填入这两列，需要另行调整前后端数据模型和相关审计范围，本路没有做此项修改。
- IPv4/IPv6 汇总来自 `snapshot.rows`，不能从 `matches` 计算。导出才使用搜索后的 `matches`。

## 未验收边界

- 没有运行完整浏览器回归、原生桌面 WebView、浏览器下载落盘或打包安装验证。网络接口专用浏览器脚本因缺少 `puppeteer-core` 未启动。
- 没有连接真实主机，也没有验证真实 `ip -j address show`、不同 iproute2 版本、权限、超时、超限、迟到回复或共享通道行为。
- 当前 IPC 数据模型下，CSV 的索引和链路类型列会留空。带有可选扩展字段的纯函数路径已用假数据覆盖。
