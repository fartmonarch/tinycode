import {
  AllowlistFakeToolPort,
  ScriptedFakeModel,
} from "./adapters/fake/fake-ports.js";
import { createTask, runAgentLoop } from "./core/loop.js";
import { toToolCallId, type AgentEvent } from "./core/types.js";

function printEvent(event: AgentEvent): void {
  const prefix = `[#${event.sequence}]`;

  switch (event.type) {
    case "run_started":
      console.log(`${prefix} 🚀 开始运行 (runId: ${event.runId})`);
      break;
    case "model_requested":
      console.log(`${prefix} 🤔 正在请求模型思考下一步...`);
      break;
    case "decision_made":
      if (event.decision.kind === "call_tool") {
        console.log(
          `${prefix} 🧠 模型决策：调用工具 "${event.decision.intent.name}"，参数 = ${JSON.stringify(event.decision.intent.arguments)}`,
        );
      } else if (event.decision.kind === "respond") {
        console.log(`${prefix} 🧠 模型决策：直接回复用户`);
      } else {
        console.log(`${prefix} 🧠 模型决策：向用户提问 "${event.decision.question}"`);
      }
      break;
    case "tool_started":
      console.log(`${prefix} 🔧 开始执行工具：${event.toolName}`);
      break;
    case "tool_completed":
      console.log(
        `${prefix} 📦 工具执行结束：${event.toolName} (${event.status}, 耗时 ${event.durationMs}ms)`,
      );
      break;
    case "observation_added":
      console.log(
        `${prefix} 👀 记入观察结果：${event.observation.output}`,
      );
      break;
    case "human_input_requested":
      console.log(`${prefix} 🙋 等待人类输入：${event.question}`);
      break;
    case "human_input_received":
      console.log(`${prefix} 💬 收到人类输入：${event.input}`);
      break;
    case "usage_reported":
      console.log(
        `${prefix} 📊 用量汇总：工具调用 ${event.usage.toolCalls} 次，输入 Token ${event.usage.inputTokens ?? 0}，输出 Token ${event.usage.outputTokens ?? 0}，总耗时 ${event.usage.durationMs}ms`,
      );
      break;
    case "run_completed":
      console.log(`\n${prefix} ✅ 运行完成 (${event.status})！最终回复：`);
      console.log(`----------------------------------------`);
      console.log(event.result);
      console.log(`----------------------------------------`);
      break;
    case "run_failed":
      console.log(
        `${prefix} ❌ 运行失败 (${event.error.code}): ${event.error.message}`,
      );
      break;
    case "run_cancelled":
      console.log(`${prefix} 🛑 运行已被取消`);
      break;
    default: {
      const _exhaustive: never = event;
      throw new Error(`未知事件: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

async function main(): Promise<void> {
  const model = new ScriptedFakeModel([
    // 第 1 轮：假模型决定先调工具查看项目状态
    {
      decision: {
        kind: "call_tool",
        toolCallId: toToolCallId("demo-tc-1"),
        intent: {
          name: "check_project_status",
          arguments: { target: "tinycode-h-lab" },
        },
      },
      usage: { model: "fake/demo-v1", inputTokens: 18, outputTokens: 12 },
    },
    // 第 2 轮：假模型读取上一轮工具返回的观察结果，拼出最终答复
    (state) => {
      const obs = state.observations[0];
      return {
        decision: {
          kind: "respond",
          content: `我已经帮你查过项目啦！工具反馈如下：\n${obs?.output ?? "无结果"}\n结论：当前最小内核循环运转完全正常，可以进入第 2 关！`,
        },
        usage: { model: "fake/demo-v1", inputTokens: 42, outputTokens: 28 },
      };
    },
  ]);

  const tools = new AllowlistFakeToolPort({
    check_project_status: async (args) => ({
      status: "success",
      output: `项目 [${String(args.target)}] TypeScript 编译正常，测试 8/8 全部绿灯。`,
    }),
  });

  const task = createTask("帮我检查一下当前实验项目状态");
  console.log(`📝 收到用户任务：${task.prompt}\n`);

  for await (const event of runAgentLoop({ task, model, tools })) {
    printEvent(event);
  }
}

void main();
