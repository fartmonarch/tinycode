import type {
  AgentState,
  Decision,
  ModelPort,
  ModelStepResult,
  ToolExecutionResult,
  ToolIntent,
  ToolPort,
} from "../../core/types.js";

// ============================================================================
// 1. 剧本化假模型（ScriptedFakeModel）
// ============================================================================

export type FakeModelStep =
  | Decision
  | ModelStepResult
  | ((
      state: AgentState,
      signal: AbortSignal,
    ) => Decision | ModelStepResult | Promise<Decision | ModelStepResult>);

function isModelStepResult(
  value: Decision | ModelStepResult,
): value is ModelStepResult {
  return "decision" in value;
}

export class ScriptedFakeModel implements ModelPort {
  private readonly steps: readonly FakeModelStep[];
  private cursor = 0;

  /** 记录模型每次被调用时看到的状态快照，便于测试回溯检查 */
  public readonly seenStates: AgentState[] = [];

  public constructor(steps: readonly FakeModelStep[]) {
    this.steps = steps;
  }

  public async decide(
    state: AgentState,
    signal: AbortSignal,
  ): Promise<ModelStepResult> {
    signal.throwIfAborted();
    this.seenStates.push(state);

    const currentStep = this.steps[this.cursor];
    this.cursor += 1;

    if (currentStep === undefined) {
      // 剧本耗尽时返回空响应，触发核心循环的 no_progress 防空转保护
      return {
        decision: { kind: "respond", content: "" },
        usage: { model: "fake/scripted", inputTokens: 0, outputTokens: 0 },
      };
    }

    const rawResult =
      typeof currentStep === "function"
        ? await currentStep(state, signal)
        : currentStep;

    signal.throwIfAborted();

    if (isModelStepResult(rawResult)) {
      return rawResult;
    }

    return {
      decision: rawResult,
      usage: {
        model: "fake/scripted",
        inputTokens: 10,
        outputTokens: 5,
      },
    };
  }
}

// ============================================================================
// 2. 白名单假工具箱（AllowlistFakeToolPort）
// ============================================================================

export type FakeToolHandler = (
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
) => Promise<ToolExecutionResult> | ToolExecutionResult;

export class AllowlistFakeToolPort implements ToolPort {
  private readonly handlers: Readonly<Record<string, FakeToolHandler>>;

  public readonly executedIntents: ToolIntent[] = [];

  public constructor(handlers: Readonly<Record<string, FakeToolHandler>>) {
    this.handlers = handlers;
  }

  public async execute(
    intent: ToolIntent,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult> {
    signal.throwIfAborted();
    this.executedIntents.push(intent);

    // 安全默认关闭原则：不在白名单内的未知工具一律拒绝
    if (!Object.hasOwn(this.handlers, intent.name)) {
      return {
        status: "error",
        errorCode: "unknown_tool",
        output: `拒绝执行：工具 "${intent.name}" 不在允许的白名单中`,
      };
    }

    const handler = this.handlers[intent.name];
    if (!handler) {
      return {
        status: "error",
        errorCode: "unknown_tool",
        output: `拒绝执行：工具 "${intent.name}" 未配置处理器`,
      };
    }

    try {
      const result = await handler(intent.arguments, signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: "error",
        errorCode: "tool_error",
        output: `工具 "${intent.name}" 执行失败: ${message}`,
      };
    }
  }
}
