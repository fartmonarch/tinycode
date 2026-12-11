import { describe, expect, it } from "vitest";
import {
  AllowlistFakeToolPort,
  ScriptedFakeModel,
} from "../src/adapters/fake/fake-ports.js";
import { collectRun, createTask } from "../src/core/loop.js";
import { toToolCallId } from "../src/core/types.js";

describe("Step 1: 最小智能体循环与离线假模型评测", () => {
  it("1. 单轮直接回答：应该按严格序号发出完整事件流", async () => {
    // 准备一个只会直接说答案的假模型
    const model = new ScriptedFakeModel([
      {
        decision: { kind: "respond", content: "你好，我是最小智能体闭环！" },
        usage: { model: "fake/test", inputTokens: 12, outputTokens: 8 },
      },
    ]);
    const tools = new AllowlistFakeToolPort({});

    const result = await collectRun({
      task: createTask("打个招呼"),
      model,
      tools,
    });

    // 校验事件名称顺序
    expect(result.events.map((e) => e.type)).toEqual([
      "run_started",
      "model_requested",
      "decision_made",
      "usage_reported",
      "run_completed",
    ]);

    // 校验事件序号必须严格从 1 开始每次 +1
    expect(result.events.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5]);

    // 校验最终结果
    expect(result.terminalEvent.type).toBe("run_completed");
    if (result.terminalEvent.type === "run_completed") {
      expect(result.terminalEvent.status).toBe("complete");
      expect(result.terminalEvent.result).toBe("你好，我是最小智能体闭环！");
    }
  });

  it("2. 调工具再回答：模型应该能看到工具观察结果，并正确统计用量", async () => {
    const model = new ScriptedFakeModel([
      // 第 1 轮：决定先调用 read_note 工具查资料
      {
        decision: {
          kind: "call_tool",
          toolCallId: toToolCallId("tc-1"),
          intent: { name: "read_note", arguments: { file: "README.md" } },
        },
        usage: { model: "fake/test", inputTokens: 20, outputTokens: 10 },
      },
      // 第 2 轮：从 state.observations 读出第 1 轮拿到的工具结果，总结回答
      (state) => {
        const firstObs = state.observations[0];
        return {
          decision: {
            kind: "respond",
            content: `已读取文件内容：${firstObs?.output ?? "无"}`,
          },
          usage: { model: "fake/test", inputTokens: 35, outputTokens: 15 },
        };
      },
    ]);

    const tools = new AllowlistFakeToolPort({
      read_note: (args) => ({
        status: "success",
        output: `《${String(args.file)}》核心目标：学习 Coding Agent`,
      }),
    });

    const result = await collectRun({
      task: createTask("帮我看看 README.md 写了什么"),
      model,
      tools,
    });

    expect(result.events.map((e) => e.type)).toEqual([
      "run_started",
      "model_requested",
      "decision_made",
      "tool_started",
      "tool_completed",
      "observation_added",
      "model_requested",
      "decision_made",
      "usage_reported",
      "run_completed",
    ]);

    expect(result.finalState.iteration).toBe(1);
    expect(result.finalState.observations).toHaveLength(1);

    // 检查用量汇总事件（2 轮 token 累加 + 1 次工具调用）
    const usageEvent = result.events.find((e) => e.type === "usage_reported");
    expect(usageEvent?.type).toBe("usage_reported");
    if (usageEvent?.type === "usage_reported") {
      expect(usageEvent.usage.inputTokens).toBe(55);
      expect(usageEvent.usage.outputTokens).toBe(25);
      expect(usageEvent.usage.toolCalls).toBe(1);
    }

    if (result.terminalEvent.type === "run_completed") {
      expect(result.terminalEvent.result).toContain("学习 Coding Agent");
    }
  });

  it("3. 安全默认关闭：调用不在白名单的未知工具会被拒绝且不崩溃，并支持 partial 部分完成", async () => {
    const model = new ScriptedFakeModel([
      {
        kind: "call_tool",
        toolCallId: toToolCallId("tc-bad"),
        intent: { name: "delete_database", arguments: {} },
      },
      (state) => {
        const obs = state.observations[0];
        return {
          kind: "respond",
          status: "partial",
          content: `无法完成操作，原因：${obs?.output}`,
          missingMaterial: ["delete_database 工具未授权"],
        };
      },
    ]);

    // 空白名单：任何未知工具都不允许执行
    const tools = new AllowlistFakeToolPort({});

    const result = await collectRun({
      task: createTask("删掉数据库"),
      model,
      tools,
    });

    // 工具虽然被拒绝，但作为 error 观察记入状态，循环没有崩溃
    expect(result.finalState.observations[0]?.status).toBe("error");
    expect(result.finalState.observations[0]?.errorCode).toBe("unknown_tool");

    expect(result.terminalEvent.type).toBe("run_completed");
    if (result.terminalEvent.type === "run_completed") {
      expect(result.terminalEvent.status).toBe("partial");
      expect(result.terminalEvent.missingMaterial).toEqual([
        "delete_database 工具未授权",
      ]);
    }
  });

  it("4. 人类确认闭环：ask_human 后接收用户回答并继续完成任务", async () => {
    const model = new ScriptedFakeModel([
      {
        kind: "ask_human",
        question: "确定要修改配置文件吗？",
      },
      (state) => {
        const lastUserMsg = state.messages[state.messages.length - 1];
        const answer =
          lastUserMsg?.role === "user" ? lastUserMsg.content : "未知";
        return {
          kind: "respond",
          content: `收到用户指令“${answer}”，已完成处理`,
        };
      },
    ]);
    const tools = new AllowlistFakeToolPort({});

    const result = await collectRun({
      task: createTask("改配置"),
      model,
      tools,
      onHumanQuestion: async () => "同意修改",
    });

    expect(result.events.map((e) => e.type)).toContain("human_input_requested");
    expect(result.events.map((e) => e.type)).toContain("human_input_received");
    if (result.terminalEvent.type === "run_completed") {
      expect(result.terminalEvent.result).toBe("收到用户指令“同意修改”，已完成处理");
    }
  });

  it("5. 预算与防死循环守卫：超最大轮次报错 budget_iterations，空回复报错 no_progress", async () => {
    // 场景 A：一直只调工具不结束，第 3 轮时撞上 maxIterations=2 预算墙
    const endlessModel = new ScriptedFakeModel([
      {
        kind: "call_tool",
        toolCallId: toToolCallId("tc-1"),
        intent: { name: "ping", arguments: {} },
      },
      {
        kind: "call_tool",
        toolCallId: toToolCallId("tc-2"),
        intent: { name: "ping", arguments: {} },
      },
      {
        kind: "call_tool",
        toolCallId: toToolCallId("tc-3"),
        intent: { name: "ping", arguments: {} },
      },
    ]);
    const pingTools = new AllowlistFakeToolPort({
      ping: () => ({ status: "success", output: "pong" }),
    });

    const budgetResult = await collectRun({
      task: createTask("一直 ping"),
      model: endlessModel,
      tools: pingTools,
      budget: { maxIterations: 2 },
    });

    expect(budgetResult.terminalEvent.type).toBe("run_failed");
    if (budgetResult.terminalEvent.type === "run_failed") {
      expect(budgetResult.terminalEvent.error.code).toBe("budget_iterations");
    }

    // 场景 B：模型返回纯空白内容，触发 no_progress 守卫
    const emptyModel = new ScriptedFakeModel([
      { kind: "respond", content: "   " },
    ]);
    const emptyResult = await collectRun({
      task: createTask("空回复测试"),
      model: emptyModel,
      tools: pingTools,
    });

    expect(emptyResult.terminalEvent.type).toBe("run_failed");
    if (emptyResult.terminalEvent.type === "run_failed") {
      expect(emptyResult.terminalEvent.error.code).toBe("no_progress");
    }
  });

  it("6. 急停信号（AbortSignal）：执行途中取消，立刻中止并发出 run_cancelled", async () => {
    const controller = new AbortController();

    const model = new ScriptedFakeModel([
      {
        kind: "call_tool",
        toolCallId: toToolCallId("tc-slow"),
        intent: { name: "slow_task", arguments: {} },
      },
      {
        kind: "respond",
        content: "这句不应该被执行到",
      },
    ]);

    const tools = new AllowlistFakeToolPort({
      slow_task: async (_args, signal) => {
        // 模拟运行到一半，外部按下了 Ctrl+C（触发 AbortController）
        controller.abort();
        signal.throwIfAborted();
        return { status: "success", output: "done" };
      },
    });

    const result = await collectRun({
      task: createTask("执行耗时任务并中途取消"),
      model,
      tools,
      signal: controller.signal,
    });

    expect(result.terminalEvent.type).toBe("run_cancelled");
    // 确认取消后绝不会再去调用第 2 轮模型
    expect(model.seenStates).toHaveLength(1);
  });
});
