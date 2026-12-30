# 告警阈值汇总与 JSON 导出

第七轮分支 `parallel/thresholds`，基线 `fb0eced`。在线「主机状态」和离线「指标历史」共用铃铛按钮「告警阈值」。

## 改动清单

- `src/Metrics.tsx` 在阈值弹窗中展示草稿汇总、校验提示和「导出 JSON」。沿用可换行的 `process-tools`、`disk-summary` 和原有警告样式。历史 CSV 和阈值 JSON 共用临时下载链接的创建与清理。
- `src/thresholdSummary.ts` 复用 `api.ts` 的 `metrics` 和 `Thresholds`，用纯函数校验百分比、汇总启用状态与极值、生成 JSON 和文件名。
- `scripts/test-threshold-summary.mjs` 用假数据验证全部 8 种开关组合、极值与并列、非法值、导出字段、草稿隔离和日期边界。
- `docs/parallel/threshold-summary.md` 记录本路行为、验证和合并事项。

## 统计与导出口径

**汇总和导出都使用弹窗当前草稿，包含未保存的修改。** 打开时通过已有的 `metric_thresholds` 读取全局设置。编辑后立即更新计数，最低和最高只比较已启用项，并列按 CPU、内存、磁盘顺序列全。同值或只启用一项时合并显示最低和最高。全关时提示「暂无启用的指标」，仍可导出三项配置。

所有阈值均须为 1 到 100 的整数，禁用项也要通过校验。启用项有错时保留计数，暂不显示极值。弹窗标出错误指标和修正要求，阻止无效草稿保存或导出。关掉正在编辑的非法项仍按原逻辑将其恢复为 90%。读取中、读取失败无草稿、保存或重置期间均禁用导出。

「导出 JSON」通过浏览器 Blob 下载 UTF-8 明文，文件名为 `harbor-metric-thresholds-YYYY-MM-DD.json`。日期取点击时的本地日历日期，`exportedAt` 取同一时刻的 UTC 毫秒时间。示例使用虚构草稿。

```json
{
  "format": "harbor-metric-thresholds",
  "version": 1,
  "exportedAt": "2026-12-30T02:03:04.567Z",
  "thresholds": {
    "cpu": { "enabled": true, "percent": 1 },
    "memory": { "enabled": true, "percent": 100 },
    "disk": { "enabled": false, "percent": 75 }
  }
}
```

序列化仅选取三项的布尔值 `enabled` 和整数 `percent`，拒绝非法值。不含连接、凭据、采样、错误、汇总或其他附加字段。下载不触发保存、重置、采样或审计，不关闭弹窗。链接用毕移除，1 秒后释放对象 URL。若无法发起下载，弹窗会提示检查浏览器下载设置。没有导入入口。

## 本路验证

在本 worktree 根沿用 `HANDOFF.md` 的复验 shell，设置 `HARBOR_SSH_DATA="$PWD/.local/data-thresholds"`。使用现有依赖、离线 npm、Node.js 22.14.0 和 npm 10.9.2。

| 命令或检查 | 最终结果 |
| --- | --- |
| `npm run build` | TypeScript 5.8.3 检查和 Vite 6.4.6 构建通过，转换 106 个模块，`dist/` 共 6 个产物、943,474 字节 |
| `node --experimental-strip-types --test scripts/test-threshold-summary.mjs` | **11/11 通过**，失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验性功能 |
| 一次性 Node 内存模拟 | **7/7 组通过**。使用 esbuild、React 静态渲染和模拟 Hook、IPC、链接与计时器，覆盖加载与默认并列、非法编辑及关停恢复、未保存草稿下载、全关及下载失败重试、保存失败重试、读取失败与二次确认重置、历史 CSV 复用及 URL 清理 |
| 与 `fb0eced` 对比 | `Metrics.tsx` 的 7 处 IPC 调用及参数一致，采样、告警提示、指标面板和重置函数代码一致。导出新增 IPC 调用 0 次 |
| `git diff --check` 及新文件的 `git diff --no-index --check` | 4 个文件均无空白问题。另用内存脚本核对上面的 JSON 示例与序列化结果、产物数量和总字节数，均一致 |

专项测试首跑 10/11 通过。测试辅助函数的默认参数把显式传入的 `undefined` 替换成了 90。改为直接构造该项输入后，复跑及最终验证均为 11/11 通过。内存模拟和基线核对另计。

## 合并注意事项与未验收边界

- 尝试提交一次。Git 元数据目录只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。合并时需收录本工作区修改的 `src/Metrics.tsx` 和清单中的 3 个未跟踪文件。
- 合并时保留 `Thresholds` 的 `enabled`、`percent` 以及原有保存和重置路径。保存后仍从下次采样起对全部连接生效。阈值草稿导出独立于应用设置的生效值导出、连接备份和历史 CSV。未修改 API、后端、`metricsExport.ts`、样式或依赖。根 README、HANDOFF 和全量回归交由主线整合。
- 本 worktree 未提供交接记录中的浏览器工具，未运行浏览器回归。仅检查了可换行样式和模拟交互，窄窗实际布局、焦点及浏览器或原生 WebView 下载落盘待验收。建议在 320×520 和 750×520 下检查三项并列、全关、非法输入、校验恢复和按钮换行。
- 只用假数据，未安装系统包，未启动原生桌面、连接真实主机或验证原生存储、重启持久化、实际采样与告警、打包安装。
