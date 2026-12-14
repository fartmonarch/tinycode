# TinyCode-H-Lab 动手实验手册（破坏 → 观察 → 修复）

> **实验目的**：看十遍代码不如亲手改坏它一次！本手册为你设计了 **8 个刻意动手的实验**。每个实验都采用 **“动手改一行代码 / 敲一条命令 → 亲眼看到现象或红灯报警 → 理解设计原理 → 修复回绿灯”** 的节奏，帮你把假模型与真模型、核心循环、预算与急停、五层权限、记忆压缩、只读子代理和黄金转录全部吸收透彻。

---

## 实验前准备（1 分钟）

1. 在 `D:\Code\TinyCode\tinycode-h-lab` 打开终端，先确认当前全部测试是绿灯：
   ```powershell
   npm test
   ```
2. **重要安全提示**：做完每个实验的“刻意破坏”后，一定要按步骤**改回原样**并重新跑通对应测试（或用 `git checkout -- <文件路径>` 一键还原），确保仓库随时保持健康！

---

## 实验 1：假模型 vs 真模型（体会 Core 与 Adapter 解耦）

### 目标
感受第 1 关定义的 `ModelPort` 标准插座到底有什么用——**核心循环一行不改，把“假模型”拔下来换成“真大模型”，系统照常运转**。

### 动手步骤
1. **先跑离线假模型（零网络、零费用）**：
   ```powershell
   npx tsx src/demo-step1.ts
   ```
   观察控制台逐条打印的 `[#1]` 到 `[#10]` 实时事件流，以及最后输出的结果。
2. **再跑真实 CLI 的 Mock 模式**：
   ```powershell
   npm run dev -- -p "请看看当前目录有什么文件" --model mock
   ```
   你会看到 `Tokens` 用量统计，以及未配置 Key 时的友好提示。
3. **（可选，若有 API Key）插上真实大模型**：
   在终端设置任意已配置厂商的 Key（例如 DeepSeek 或 Gemini）：
   ```powershell
   $env:DEEPSEEK_API_KEY="sk-你的真实密钥"
   npm run dev -- -p "列出当前目录并告诉我这个项目是干嘛的" --model deepseek/deepseek-chat
   ```
   **观察**：你会看到真实大模型自主决定调用 `ls` 和 `read` 工具读你的 [package.json](file:///D:/Code/TinyCode/tinycode-h-lab/package.json)，然后总结回答——而我们写的 `loop.ts` 和 7 个工具没有改过半行！

---

## 实验 2：最小循环与空转守卫（`no_progress`）

### 目标
体验如果大模型突然“抽风”返回空白或者剧本演完了还不结束，Core 里的防空转守卫怎么防止死循环烧钱。

### 动手步骤
1. 打开 [src/demo-step1.ts](file:///D:/Code/TinyCode/tinycode-h-lab/src/demo-step1.ts)，找到第 2 轮假模型返回的 `content` 字段，**刻意破坏**成纯空白：
   ```ts
   content: "   ",
   ```
2. 运行演示脚本：
   ```powershell
   npx tsx src/demo-step1.ts
   ```
3. **观察现象**：
   输出不会假装“✅ 运行完成”，而是会立刻触发守卫：
   `❌ 运行失败 (no_progress): 模型返回了空响应，未产生有效进展`。
4. **还原修复**：把 `content` 改回正常文本（或运行 `git checkout -- src/demo-step1.ts`），再跑一遍确认恢复 `✅ 运行完成`。

---

## 实验 3：运行预算墙（`budget_iterations`）

### 目标
体验给智能体设置“最多跑几轮”的安全预算，防止 AI 陷入无限调用工具的死循环。

### 动手步骤
1. 打开 [src/demo-step1.ts](file:///D:/Code/TinyCode/tinycode-h-lab/src/demo-step1.ts)，找到调用 `runAgentLoop` 的那一行，**刻意传入一个极小预算**：
   ```ts
   for await (const event of runAgentLoop({
     task,
     model,
     tools,
     budget: { maxIterations: 1 },
   }))
   ```
   *(注：正常跑完第 1 轮调工具后，`iteration` 会变成 1，第 2 轮进入时就会撞上 `maxIterations: 1` 的预算墙！)*
2. 运行：
   ```powershell
   npx tsx src/demo-step1.ts
   ```
3. **观察现象**：
   第 1 轮工具执行完拿到观察结果后，第 2 轮还没来得及请求模型，循环直接终止并打印：
   `❌ 运行失败 (budget_iterations): 达到最大循环轮次上限 (1)`。
4. **还原修复**：去掉 `budget: { maxIterations: 1 }`，重新运行确认恢复正常。

---

## 实验 4：手动急停拉绳（`AbortSignal`）

### 目标
体验用户在工具执行中途按下 `Ctrl+C` 时，`AbortSignal` 急停信号如何贯穿全链路立即中止并持久化 `run_cancelled`。

### 动手步骤
1. 打开 [src/demo-step1.ts](file:///D:/Code/TinyCode/tinycode-h-lab/src/demo-step1.ts)，在 `main()` 开头加一个 `const controller = new AbortController();`，在 `check_project_status` 工具执行时**刻意拉响急停**：
   ```ts
   check_project_status: async (args, signal) => {
     controller.abort();
     signal.throwIfAborted();
     return { status: "success", output: "..." };
   }
   ```
   并把 `signal: controller.signal` 传给 `runAgentLoop({ task, model, tools, signal: controller.signal })`。
2. 运行 `npx tsx src/demo-step1.ts`。
3. **观察现象**：
   工具刚起步就被立刻拉停，后续第 2 轮模型根本不会被调用，终端直接打印：
   `🛑 运行已被取消`。
4. **还原修复**：执行 `git checkout -- src/demo-step1.ts`，确认恢复绿灯。

---

## 实验 5：五层权限安检门与防漏洞回归

### 目标
亲眼验证“灾难命令硬拒绝不可覆盖”和“词边界记忆防绕过”为什么缺一不可。

### 动手步骤
1. **刻意破坏第 1 层（硬拒绝）**：
   打开 [src/permissions/manager.ts](file:///D:/Code/TinyCode/tinycode-h-lab/src/permissions/manager.ts)，找到 `check()` 方法里的 `if (rule.hardDeny || rule.verdict === "deny")`，临时把这整个 `if` 块注释掉。
2. 只运行权限专项测试文件：
   ```powershell
   npx vitest run tests/permissions.test.ts
   ```
3. **观察红灯报警**：
   第 3 题会立刻报红失败！因为开启了 `auto` 模式后，`rm -rf /` 竟然被 `auto_mode` 放行了！
4. **刻意破坏第 3 层（词边界匹配）**：
   恢复刚才的注释后，把 `matchesWordBoundaryPrefix` 函数里的最后两行改成粗暴的 `return candidate.startsWith(rememberedPattern);`。再跑 `npx vitest run tests/permissions.test.ts`。
5. **观察红灯报警**：
   第 2 题会立刻抓出漏洞：记住 `bash:npm test` 后，危险的 `bash:npm test2` 竟然也被误放行了！
6. **还原修复**：
   ```powershell
   git checkout -- src/permissions/manager.ts
   npx vitest run tests/permissions.test.ts
   ```
   看到 6/6 全绿！

---

## 实验 6：JSONL 断电防损毁 + 上下文安全切分防劈断

### 目标
体验“只追加文本存档”的抗崩溃能力，以及“对齐 `user` 边界压缩”为什么能保护工具调用对。

### 动手步骤

#### 6A. 模拟断电毁坏会话文件最后一行
1. 先跑一次 CLI 生成一个真实会话文件：
   ```powershell
   npm run dev -- -p "记录一下我做过实验6" --model mock
   ```
2. 去当前用户目录下的 `.tinycode\sessions\`（即 `$env:USERPROFILE\.tinycode\sessions\`）找到最新生成的 `.jsonl` 文件，用记事本打开它：
   - 你会看到第 1 行是 `{ "type": "session", ... }`，后面每条消息占一行。
   - **刻意破坏**：在文件最末尾新起一行，随便敲半截残缺 JSON，比如：
     `{"type":"message","message":{"role":"us`
   - 保存文件！
3. 运行恢复最近会话命令：
   ```powershell
   npm run dev -- --continue
   ```
   在交互提示符里输入 `/status` 回车。
4. **观察现象**：程序没有因为那半行坏 JSON 崩溃，而是精准恢复了刚才的会话 ID（断电坏尾行已被自动安全跳过）！输入 `/exit` 退出。

#### 6B. 刻意破坏上下文压缩的 `user` 边界对齐
1. 打开 [src/context/compact.ts](file:///D:/Code/TinyCode/tinycode-h-lab/src/context/compact.ts)，找到 `findSafeCutIndex` 函数，**刻意破坏**成不看消息角色直接一刀切：
   ```ts
   return Math.max(0, messages.length - keepRecentMessages);
   ```
2. 运行上下文测试：
   ```powershell
   npx vitest run tests/context.test.ts
   ```
3. **观察红灯报警**：第 3 题立刻报错，因为切分点落在 `assistant(call_tool)` 和 `tool_result` 中间，把工具调用对劈成了两半！
4. **还原修复**：执行 `git checkout -- src/context/compact.ts`，重跑 `npx vitest run tests/context.test.ts` 恢复全绿。

---

## 实验 7：只读子代理的四条防失控铁律

### 目标
验证子代理“只能看不能改”、“禁止套娃”以及“并发上限 3”的保护到底是怎么生效的。

### 动手步骤
1. 打开 [src/agents/manager.ts](file:///D:/Code/TinyCode/tinycode-h-lab/src/agents/manager.ts)，找到 `createReadOnlySubAgentRegistry` 函数，**刻意违规**往里面偷塞一个写入工具：
   - 顶部导入 `import { createWriteTool } from "../tools/write.js";`
   - 在 `createReadOnlySubAgentRegistry` 里加上 `registry.register(createWriteTool(projectRoot));`
2. 运行子代理测试：
   ```powershell
   npx vitest run tests/subagents.test.ts
   ```
3. **观察红灯报警**：
   第 1 题 `隔离防线` 立刻把红牌亮出来：`expected true to be false`（抓到子代理工具箱里混进了 `write`）！
4. **还原修复**：执行 `git checkout -- src/agents/manager.ts`，重跑 `npx vitest run tests/subagents.test.ts` 恢复 3/3 全绿。

---

## 实验 8：王牌全离线 E2E 与黄金转录回归（Golden Transcript）

### 目标
感受为什么说 Golden Transcript 是 Agent 系统的“行为心电图”——只要主循环的事件节奏少了一拍，它就能在离线状态下 1 秒抓出来。

### 动手步骤
1. 打开 [src/core/loop.ts](file:///D:/Code/TinyCode/tinycode-h-lab/src/core/loop.ts)，搜索 `type: "tool_started"`，**刻意把这一个 `yield { ... type: "tool_started" ... };` 注释掉**。
2. 运行全离线端到端测试：
   ```powershell
   npx vitest run tests/harness.e2e.test.ts
   ```
3. **观察红灯报警**：
   测试立刻对比出“标准心电图”和“实际事件流”少了一个 `tool_started` 节点，当场拦截失败！
4. **还原并做最终全量检查**：
   ```powershell
   git checkout -- src/core/loop.ts
   npm run typecheck
   npm test
   ```
   确认 **14 个测试文件、46 条测试** 重新全部绿灯通过！

---

> 💡 **做完这 8 个实验后，你已经真正吃透了 TinyCode 每一层设计存在的意义。** 这时候再去看原版 `tinycode-main` 或迈向下一阶段的 **MiniClaw / Craft**，你会发现所有套路都一眼看穿！
