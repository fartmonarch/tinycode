# Pi Agent SDK 适配器映射笔记（Adapter Anchoring）

> 本文档严格遵循 `Pi Coding Skill` 规定，直接核对 `node_modules/@earendil-works/pi-ai/dist/*.d.ts` 与 `@earendil-works/pi-agent-core/dist/*.d.ts`（版本 `0.84.3`）后编写，绝不凭记忆猜测 API。

## 1. 核心接口映射表

| TinyCode 内部契约 | Pi SDK 真实落点（来源 `.d.ts`） | 转换与注意事项 |
|---|---|---|
| `ModelPort.decide(state, signal)` | `models.streamSimple(model, context, options)`<br>（`pi-ai/dist/models.d.ts`） | 返回 `AssistantMessageEventStream`，消费 `for await (const ev of stream)` 或 `await stream.result()` 获取最终 `AssistantMessage`。 |
| `AgentState` → `Context` | `{ systemPrompt?, messages: Message[], tools?: Tool[] }`<br>（`pi-ai/dist/types.d.ts`） | 将 `CoreMessage` 的 `user` / `assistant(call_tool\|respond)` / `tool_result` 分别映射为 `UserMessage` / `AssistantMessage` / `ToolResultMessage`。 |
| `RegisteredTool.schema` (Zod) → `Tool.parameters` (TSchema) | `Type.Unsafe(zodToJsonSchema(schema))`<br>（`pi-ai` 导出 `Type` 与 `TSchema`，将当前 `zod` v3 工具 schema 转为 JSON Schema） | 若单个工具转 JSON Schema 异常，需有安全兜底，不能阻塞主流程启动。 |
| `AssistantMessage` → `ModelStepResult` | `content: (TextContent \| ThinkingContent \| ToolCall)[]`<br>`stopReason` / `usage` | 优先检查 `content` 中的 `ToolCall`（本步映射为 `{ kind: "call_tool", toolCallId, intent }`）；否则拼接 `TextContent` 映射为 `{ kind: "respond" }`。 |
| `TokenUsage` | `AssistantMessage.usage` (`input`, `output`, `totalTokens`) | 注意部分第三方兼容接口可能缺省 usage 字段，读取时使用可选链与安全回退。 |
| 错误与取消信号 | `options.signal?: AbortSignal`<br>`stopReason: "aborted" \| "error"` | 将 `signal` 直接透传进 `streamSimple`；当 `stopReason === "aborted"` 或 `signal.aborted` 时抛出 `AbortError`，交由主循环收尾 `run_cancelled`。 |
| 离线测试模型 | `fauxProvider` / `fauxAssistantMessage` / `fauxToolCall`<br>（`pi-ai/dist/providers/faux.d.ts`） | 注册 `provider: "mock"`，即可走**真实的 `Models.streamSimple` 编解码路径**完成全离线测试。 |
