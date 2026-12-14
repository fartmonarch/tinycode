# TinyCode-H-Lab

**一个用于系统学习 Coding Agent 核心原理与工程实践的 TypeScript 实验仓库。**

本项目基于 [Pi](https://github.com/earendil-works/pi) 运行时（`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`）构建，从零拆解并实现了一个极简但完整的 Coding Agent Harness，涵盖核心执行循环、工具系统、权限闸门、会话持久化、上下文工程、只读子代理以及全离线端到端评测。

---

## 核心特性

- **分层内核与标准端口契约（`src/core/` & `src/adapters/`）**
  - 纯 TypeScript 领域内核（`AgentState`、`Decision`、`ModelPort`、`ToolPort`），与具体 LLM SDK 解耦。
  - 统一通过 `AbortSignal` 贯穿取消与超时控制，内置 `RunBudget` 预算限制与 `no_progress` 防空转守卫，对外输出有序产品级 `AgentEvent` 事件流。
  - 通过 `PiModelPort` 对接真实模型厂商（Anthropic、OpenAI、DeepSeek、Google 等）与 Pi 官方 `fauxProvider` 离线 Mock 驱动。
- **7 大内置工具与工作区边界守卫（`src/tools/`）**
  - 提供 `read`、`write`、`edit`（精确匹配并返回 Unified Diff）、`bash`（超时与输出封顶）、`grep`、`find`、`ls` 七个工具，使用 `zod` 做参数校验。
  - 通过双侧 `fs.realpathSync` 校验限制文件工具仅在项目工作区内操作，防止 `../` 与软链接逃逸。
- **五层权限闸门与结构化审计（`src/permissions/`）**
  - Shell 命令三级风险分类（`safe` / `write` / `destructive`）与五层裁决顺序：灾难级硬拒绝正则（`HARD_DENY_BASH`）→ 静态规则放行 → 会话级词边界前缀记忆 → `auto` 模式 → 交互式审批回调（无头 `-p` 模式缺失回调时默认安全拒绝）。
  - 每次权限裁决均生成可追溯的结构化审计日志（命中层级、原因、模式与时间戳）。
- **崩溃安全会话与上下文工程（`src/session/` & `src/context/`）**
  - 一会话一文件追加写入 `<dataHome>/sessions/<id>.jsonl`，自动跳过崩溃残缺尾行，支持按项目目录 `--continue` 续聊与 `--session <id>` 恢复。
  - 工具超长输出自动掐头留尾截断并将完整文本归档为附件；对话超阈值时按 `user` 消息边界自动摘要压缩为 `<conversation-summary>`（支持失败安全降级裁剪）。
- **只读子代理监督与渐进式技能（`src/agents/` & `src/skills/`）**
  - 最多 3 个并发的只读子代理（仅提供 `read / ls / find / grep`，禁止递归派生，具备独立预算与超时隔离）。
  - 支持扫描 `.tinycode/skills/<name>/SKILL.md`，系统提示词仅注入名称与简介，按需通过 `load_skill` 加载正文。
- **全离线评测与黄金转录回归（`tests/`）**
  - 基于 `fauxProvider` 驱动真实 `Harness` 完成全离线自动修 Bug 端到端测试与 Golden Transcript 事件序列断言。

---

## 目录结构

```text
tinycode-h-lab/
├── docs/
│   ├── ROADMAP.md            # 分阶段开发路线图
│   ├── pi-sdk-mapping.md     # Pi SDK 接口映射说明
│   └── LAB_MANUAL.md         # 核心机制动手实验手册（破坏 → 观察 → 修复）
├── src/
│   ├── core/                 # 纯领域类型、状态演进与事件循环
│   ├── adapters/             # Fake 适配器与 PiModelPort 真实适配器
│   ├── config/               # 配置加载与敏感字段安全检查
│   ├── model/                # 模型注册表与离线 Mock 驱动
│   ├── tools/                # 路径守卫、ToolRegistry 与 7 大内置工具
│   ├── permissions/          # 命令分类器、静态规则与五层权限闸门
│   ├── session/              # 追加式 JSONL 会话存储与管理器
│   ├── context/              # 超长结果截断归档与上下文自动压缩
│   ├── agents/               # 只读子代理监督管理器与调度工具
│   ├── skills/               # 渐进式披露技能发现与按需加载
│   ├── agent/                # 系统提示词与项目记忆 (TINY.md) 装配
│   ├── cli/                  # 命令行参数解析、斜杠命令与交互入口
│   └── bootstrap.ts          # 统一组合根装配 (bootstrapHarness)
└── tests/                    # 14 个测试文件、46 条离线单元测试与 E2E 测试
```

---

## 快速开始

### 环境要求
- Node.js `>= 22.19`

### 安装与验证

```bash
npm install
npm run typecheck
npm test
npm run build
```

### 运行 CLI

```bash
# 1. 全离线 Mock 模式（无需配置任何 API Key）
npm run dev -- --model mock
npm run dev -- -p "你好，请自我介绍" --model mock

# 2. 连接真实大模型（API Key 仅通过环境变量传入）
# PowerShell:
$env:DEEPSEEK_API_KEY="sk-..."
npm run dev -- --model deepseek/deepseek-chat

# 3. 恢复当前目录最近一次会话
npm run dev -- --continue
```

---

## 安全边界说明

- 本项目的权限系统与路径守卫属于**应用层安全防护，而非操作系统级沙箱**；对不可信代码的隔离运行仍需依赖外部容器或虚拟机。
- **API Key 仅允许通过环境变量配置**。若在 `.tinycode/config.json` 中检测到疑似密钥字段，启动时会主动输出安全警告。

---

## 延伸阅读

- [分阶段学习路线图](docs/ROADMAP.md)
- [Pi SDK 适配器映射笔记](docs/pi-sdk-mapping.md)
- [动手实验手册（8 个破坏与修复实验）](docs/LAB_MANUAL.md)

## License

[MIT](./LICENSE)
