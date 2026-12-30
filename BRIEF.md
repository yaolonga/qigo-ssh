# SSH 远程运维桌面客户端 — 任务简报（2026-12-29 用户口述）

- 形态：桌面客户端，Tauri 框架，Rust 后端，React 界面
- 功能：SSH 连接远程服务器进行运维；支持 AI 控制；提供 MCP 给外部调用
- 样式：按市面上常见运维工具构建
- 分工：Gemini（最强模型）做客户端；Codex 做后端
- 纪律：Pirten 规则见 ~/workspace/codex-pirten/PIRTEN-RULES.md；真实任务、单会话 15~100 轮、不乱开会话、卡住原会话 resume、78~80 轮写 HANDOFF 收尾
- 2026-12-29 23:16 用户改定：暂时不用 Gemini，全部用 Codex，模型 gpt-6.3-astra
