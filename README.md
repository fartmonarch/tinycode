# TinyCode Plan-H Lab

这是一个用于**按方案 H（`R01 / R09 / R13 / R18 / R21`）从零复现并二开强化 TinyCode** 的独立实验仓库。  
目标是通过 **“弱模型 + `pi-coding-agent` Skill + `fullstack-desktop`（`typescript-pro` 等）Skill”** 协同开发，跑通核心闭环并深化这 5 个核心工程点。

---

## 一、方案 H 复现与二开强化清单

| 编号 | 核心模块 | 基础复现目标 | 推荐二开强化点（简历差异化亮点） |
|---|---|---|---|
| **R01** | 分层架构与运行时装配 | 表现层（CLI）→ 策略层（Core/Policy）→ 内核层（Pi Runtime `pi-agent-core` / `pi-ai`）解耦 | 严格按 `pi-coding-agent` Skill 抽出 `ModelPort` / `ToolPort` / `SessionStore` 接口与有序 `AgentEvent` 事件流，实现不改 Core 即可切换 Mock 与真实 LLM |
| **R09** | 权限闸门五层裁决 | 静态规则 → 硬拒绝正则（`HARD_DENY_BASH`）→ 会话词边界前缀记忆 → `auto` 模式 → 审批回调（缺失即拒绝） | 增加**结构化权限审计日志**（记录每次裁决命中的层级、原因、模式与时间戳），并补充常见高危变体命令的加固测试用例 |
| **R13** | Token 预算与自动压缩 | `transformContext` 钩子在超阈值（窗口 × 0.8）时触发摘要压缩，保留最近几轮对话不压缩 | 增加**压缩前后 Token 节省统计事件**与**工具长输出防爆前置截断（R12 联动）**，在压缩失败时支持安全降级裁剪而非中断会话 |
| **R18** | 只读子代理监督制度 | 独立白名单工具集（仅 `read/grep/find/ls`）、禁止递归派生、并发上限控制、结构化结果返回 | 增加**子代理执行预算与超时隔离**（独立 `AbortSignal` + 最大步数/耗时限制）与结构化 Trace 摘要，确保单个子代理失败不影响主流程 |
| **R21** | 全离线 Mock E2E 门禁 | 基于 `fauxProvider` / 脚本化 Mock 模型跑通工具调用、权限拒绝、压缩触发与子代理端到端测试 | 引入 `pi-coding-agent` Skill 强调的 **Golden Transcript（黄金转录回放）** 回归测试，确保 Fake 与真实适配器语义一致 |

> **范围取舍建议**：练手初期可先用简洁 CLI（`-p` 单次模式 + 交互命令行）跑通全部 5 个核心模块与测试；若后续时间充裕，再接入 `pi-tui` 或结合 `fullstack-desktop` 扩展桌面界面。

---

## 二、快速开始

```powershell
npm install
npm run typecheck
npm test
```

---

## 三、给弱模型的起步 Prompt（建议新建对话在 `tinycode-h-lab` 中使用）

```text
请严格加载并遵循 `pi-coding-agent` 和 `typescript-pro` 两个 Skill，在当前空白仓库 `tinycode-h-lab` 中从零实现方案 H 版本的 TinyCode（聚焦 R01 分层架构、R09 五层权限闸门、R13 上下文自动压缩、R18 只读子代理、R21 全离线 Mock E2E 测试，暂不引入 TUI 和 MCP）。

要求：
1. 先拆解任务并提出最小 Core/Runtime 契约（ModelPort / ToolPort / AgentEvent / RunBudget），不要一上来堆砌文件。
2. 遵循“先写 Core 与 Fake/Mock 适配器并跑通测试 → 再接入 `@earendil-works/pi-agent-core` / `pi-ai` 真实适配器”的顺序。
3. 每完成一个模块，必须运行 `npm run typecheck` 和 `npm test` 验证通过后再进入下一步。
4. 遇到不确定的 Pi SDK API，先查阅 `node_modules/@earendil-works/pi-agent-core` 和 `pi-ai` 的 `.d.ts` 类型定义，不要凭记忆猜测。
```
