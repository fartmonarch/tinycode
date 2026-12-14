import { randomUUID } from "node:crypto";
import {
  DEFAULT_RUN_BUDGET,
  isTerminalEvent,
  toRunId,
  toTaskId,
  type AgentEvent,
  type AgentState,
  type Decision,
  type ModelPort,
  type ModelStepResult,
  type Observation,
  type RunBudget,
  type RunErrorCode,
  type RunId,
  type Task,
  type TerminalAgentEvent,
  type ToolExecutionResult,
  type ToolPort,
  type UsageSummary,
} from "./types.js";

// ============================================================================
// 1. 纯函数：不可变状态构建与演进
//    原则：永远不直接修改旧 state，而是拷贝一份新对象返回，方便回放与排查 Bug
// ============================================================================

/** 创建一个带唯一 ID 和时间戳的任务对象 */
export function createTask(
  prompt: string,
  id: string = randomUUID(),
  now: number = Date.now(),
): Task {
  return {
    id: toTaskId(id),
    prompt,
    createdAt: now,
  };
}

/** 根据任务创建第 0 轮初始状态：把用户提问作为第 1 条消息放进对话历史 */
export function createInitialState(
  task: Task,
  now: number = task.createdAt,
): AgentState {
  return {
    task,
    messages: [
      {
        role: "user",
        content: task.prompt,
        timestamp: now,
      },
    ],
    observations: [],
    iteration: 0,
  };
}

/** 把模型刚拍板的决定（Assistant 消息）不可变地追加进状态 */
export function appendAssistantDecision(
  state: AgentState,
  decision: Decision,
  now: number = Date.now(),
): AgentState {
  return {
    ...state,
    messages: [
      ...state.messages,
      {
        role: "assistant",
        decision,
        timestamp: now,
      },
    ],
  };
}

/** 把工具执行完拿到的观察结果追加进状态，并让循环轮次 iteration + 1 */
export function appendToolObservation(
  state: AgentState,
  observation: Observation,
): AgentState {
  return {
    ...state,
    messages: [
      ...state.messages,
      {
        role: "tool_result",
        toolCallId: observation.toolCallId,
        toolName: observation.toolName,
        status: observation.status,
        output: observation.output,
        timestamp: observation.timestamp,
      },
    ],
    observations: [...state.observations, observation],
    iteration: state.iteration + 1,
  };
}

/** 把人类在 ask_human 阶段新输入的回答追加进状态，并让 iteration + 1 */
export function appendUserMessage(
  state: AgentState,
  content: string,
  now: number = Date.now(),
): AgentState {
  return {
    ...state,
    messages: [
      ...state.messages,
      {
        role: "user",
        content,
        timestamp: now,
      },
    ],
    iteration: state.iteration + 1,
  };
}

// ============================================================================
// 2. 运行循环配置与结果契约
// ============================================================================

export interface RunLoopOptions {
  readonly task: Task;
  readonly model: ModelPort;
  readonly tools: ToolPort;
  readonly runId?: RunId;
  readonly budget?: Partial<RunBudget>;
  readonly signal?: AbortSignal;
  readonly onHumanQuestion?: (
    question: string,
    signal: AbortSignal,
  ) => Promise<string>;
}

export interface CollectedRunResult {
  readonly runId: RunId;
  readonly events: readonly AgentEvent[];
  readonly finalState: AgentState;
  readonly terminalEvent: TerminalAgentEvent;
}

// ============================================================================
// 3. 内部辅助：信号判断与错误归一化
// ============================================================================

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return true;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  return false;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function classifyModelErrorCode(error: unknown): RunErrorCode {
  const msg = getErrorMessage(error).toLowerCase();
  if (msg.includes("rate") || msg.includes("429")) {
    return "rate_limited";
  }
  if (msg.includes("401") || msg.includes("403") || msg.includes("auth")) {
    return "auth";
  }
  if (msg.includes("timeout")) {
    return "timeout";
  }
  if (msg.includes("402") || msg.includes("unavailable") || msg.includes("503")) {
    return "provider_unavailable";
  }
  return "runtime_error";
}

// ============================================================================
// 4. 核心事件流循环（runAgentLoop）
//    async function* 是“异步生成器”：每执行到一个 yield，就会暂停并向外吐出一条实时事件
// ============================================================================

export async function* runAgentLoop(
  options: RunLoopOptions,
): AsyncGenerator<AgentEvent, AgentState, void> {
  const runId = options.runId ?? toRunId(randomUUID());
  // 合并默认预算：最大轮次、最大工具调用次数、最大超时毫秒数
  const budget: RunBudget = {
    maxIterations: options.budget?.maxIterations ?? DEFAULT_RUN_BUDGET.maxIterations,
    maxToolCalls: options.budget?.maxToolCalls ?? DEFAULT_RUN_BUDGET.maxToolCalls,
    timeoutMs: options.budget?.timeoutMs ?? DEFAULT_RUN_BUDGET.timeoutMs,
  };

  // 把“外部用户取消信号”和“超时倒计时信号”拧成同一根急停拉绳 combinedSignal
  const timeoutSignal = AbortSignal.timeout(budget.timeoutMs);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const startedAt = Date.now();
  let sequence = 0; // 严格递增的事件序号：1, 2, 3...
  let state = createInitialState(options.task, startedAt);
  let toolCalls = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let hasTokenMetrics = false;
  let lastModel: string | undefined;

  /** 每次发事件前调用，自动生成递增序号 sequence 和当前时间戳 */
  const nextEnvelope = (): {
    readonly runId: RunId;
    readonly sequence: number;
    readonly timestamp: number;
  } => {
    sequence += 1;
    return {
      runId,
      sequence,
      timestamp: Date.now(),
    };
  };

  /** 汇总本次运行的 Token、工具调用次数与总耗时 */
  const buildUsageSummary = (): UsageSummary => ({
    ...(hasTokenMetrics
      ? { inputTokens: totalInputTokens, outputTokens: totalOutputTokens }
      : {}),
    toolCalls,
    durationMs: Date.now() - startedAt,
    ...(lastModel !== undefined ? { model: lastModel } : {}),
  });

  // ⚠️ 注意：下面只是“定义”了两个应急收尾小助手函数，此时不会执行里面的 yield！
  // 只有后面真的遇到取消、超时或失败，用 yield* 调用它们时才会执行。
  const emitAbortOrTimeout = function* (): Generator<AgentEvent, AgentState, void> {
    yield {
      ...nextEnvelope(),
      type: "usage_reported",
      usage: buildUsageSummary(),
    };
    if (options.signal?.aborted) {
      yield {
        ...nextEnvelope(),
        type: "run_cancelled",
      };
      return state;
    }
    yield {
      ...nextEnvelope(),
      type: "run_failed",
      error: {
        code: "budget_timeout",
        message: `运行超时：超过最大允许时长 ${budget.timeoutMs}ms`,
      },
    };
    return state;
  };

  const emitFailure = function* (
    code: RunErrorCode,
    message: string,
  ): Generator<AgentEvent, AgentState, void> {
    yield {
      ...nextEnvelope(),
      type: "usage_reported",
      usage: buildUsageSummary(),
    };
    yield {
      ...nextEnvelope(),
      type: "run_failed",
      error: { code, message },
    };
    return state;
  };

  // 👉 真正从上往下执行到的第 1 个语句：广播“开始运行”事件（序号 #1）
  yield {
    ...nextEnvelope(),
    type: "run_started",
  };

  // 进入 Agent 核心主循环：看状态 -> 问模型 -> 执行工具/回复 -> 更新状态 -> 下一轮
  while (true) {
    // 1. 每轮开头先检查急停信号（用户取消或超时）和最大轮次预算
    if (combinedSignal.aborted) {
      return yield* emitAbortOrTimeout();
    }

    if (state.iteration >= budget.maxIterations) {
      return yield* emitFailure(
        "budget_iterations",
        `达到最大循环轮次上限 (${budget.maxIterations})`,
      );
    }

    // 2. 广播“正在请求模型”
    yield {
      ...nextEnvelope(),
      type: "model_requested",
    };

    // 3. 通过 ModelPort 插座向模型（假模型或真实 Pi SDK）发起决策请求
    let modelResult: ModelStepResult;
    try {
      modelResult = await options.model.decide(state, combinedSignal);
    } catch (error) {
      if (combinedSignal.aborted || isAbortError(error)) {
        return yield* emitAbortOrTimeout();
      }
      return yield* emitFailure(
        classifyModelErrorCode(error),
        `模型决策失败: ${getErrorMessage(error)}`,
      );
    }

    if (combinedSignal.aborted) {
      return yield* emitAbortOrTimeout();
    }

    // 4. 记录模型返回的 Token 用量，并把模型决定写进状态
    if (modelResult.usage) {
      if (
        modelResult.usage.inputTokens !== undefined ||
        modelResult.usage.outputTokens !== undefined
      ) {
        hasTokenMetrics = true;
        totalInputTokens += modelResult.usage.inputTokens ?? 0;
        totalOutputTokens += modelResult.usage.outputTokens ?? 0;
      }
      if (modelResult.usage.model !== undefined) {
        lastModel = modelResult.usage.model;
      }
    }

    const { decision } = modelResult;
    state = appendAssistantDecision(state, decision);

    yield {
      ...nextEnvelope(),
      type: "decision_made",
      decision,
    };

    // 5. 根据模型的 3 选 1 决策分流处理：respond（完成）/ call_tool（调工具）/ ask_human（问人类）
    switch (decision.kind) {
      // 分支 A：模型决定直接回答，结束循环
      case "respond": {
        const status = decision.status ?? "complete";
        // 防原地空转守卫：非 partial 模式下返回纯空白内容视为无有效进展
        if (decision.content.trim().length === 0 && status !== "partial") {
          return yield* emitFailure(
            "no_progress",
            "模型返回了空响应，未产生有效进展",
          );
        }

        yield {
          ...nextEnvelope(),
          type: "usage_reported",
          usage: buildUsageSummary(),
        };
        yield {
          ...nextEnvelope(),
          type: "run_completed",
          status,
          result: decision.content,
          ...(decision.missingMaterial !== undefined
            ? { missingMaterial: decision.missingMaterial }
            : {}),
        };
        return state;
      }

      // 分支 B：模型决定调用工具，执行完后把结果塞进状态继续下一轮
      case "call_tool": {
        if (toolCalls >= budget.maxToolCalls) {
          return yield* emitFailure(
            "budget_tools",
            `达到最大工具调用次数上限 (${budget.maxToolCalls})`,
          );
        }

        const toolStart = Date.now();
        yield {
          ...nextEnvelope(),
          type: "tool_started",
          toolCallId: decision.toolCallId,
          toolName: decision.intent.name,
        };

        let toolResult: ToolExecutionResult;
        try {
          toolResult = await options.tools.execute(decision.intent, combinedSignal);
        } catch (error) {
          if (combinedSignal.aborted || isAbortError(error)) {
            return yield* emitAbortOrTimeout();
          }
          toolResult = {
            status: "error",
            errorCode: "tool_exception",
            output: `工具执行抛出未捕获异常: ${getErrorMessage(error)}`,
          };
        }

        if (combinedSignal.aborted) {
          return yield* emitAbortOrTimeout();
        }

        toolCalls += 1;
        const durationMs = Date.now() - toolStart;
        const finishedAt = Date.now();

        yield {
          ...nextEnvelope(),
          type: "tool_completed",
          toolCallId: decision.toolCallId,
          toolName: decision.intent.name,
          status: toolResult.status,
          output: toolResult.output,
          ...(toolResult.errorCode !== undefined
            ? { errorCode: toolResult.errorCode }
            : {}),
          durationMs,
        };

        // 无论工具成功还是报错（非取消），都封装为 Observation 喂回给下一轮模型
        const observation: Observation = {
          toolCallId: decision.toolCallId,
          toolName: decision.intent.name,
          status: toolResult.status,
          output: toolResult.output,
          ...(toolResult.details !== undefined ? { details: toolResult.details } : {}),
          ...(toolResult.errorCode !== undefined
            ? { errorCode: toolResult.errorCode }
            : {}),
          durationMs,
          timestamp: finishedAt,
        };

        state = appendToolObservation(state, observation);

        yield {
          ...nextEnvelope(),
          type: "observation_added",
          observation,
        };
        break;
      }

      // 分支 C：模型拿不准，向人类提问等待输入后继续下一轮
      case "ask_human": {
        yield {
          ...nextEnvelope(),
          type: "human_input_requested",
          question: decision.question,
        };

        if (!options.onHumanQuestion) {
          return yield* emitFailure(
            "no_progress",
            "需要人工确认但未提供交互回调 (onHumanQuestion)",
          );
        }

        let humanInput: string;
        try {
          humanInput = await options.onHumanQuestion(
            decision.question,
            combinedSignal,
          );
        } catch (error) {
          if (combinedSignal.aborted || isAbortError(error)) {
            return yield* emitAbortOrTimeout();
          }
          return yield* emitFailure(
            "runtime_error",
            `读取人类输入失败: ${getErrorMessage(error)}`,
          );
        }

        if (combinedSignal.aborted) {
          return yield* emitAbortOrTimeout();
        }

        yield {
          ...nextEnvelope(),
          type: "human_input_received",
          input: humanInput,
        };

        state = appendUserMessage(state, humanInput);
        break;
      }

      // 编译期穷尽检查：如果以后给 Decision 加了第 4 种类型却忘了写 case，这里会直接编译报错
      default: {
        const _exhaustive: never = decision;
        throw new Error(`未处理的决策分支: ${JSON.stringify(_exhaustive)}`);
      }
    }
  }
}

// ============================================================================
// 5. 便捷运行收集器（供测试与无头单次模式复用）
// ============================================================================

export async function collectRun(
  options: RunLoopOptions,
): Promise<CollectedRunResult> {
  const events: AgentEvent[] = [];
  const iterator = runAgentLoop(options);

  let next = await iterator.next();
  while (!next.done) {
    events.push(next.value);
    next = await iterator.next();
  }

  const finalState = next.value;
  const terminalEvent = [...events].reverse().find(isTerminalEvent);
  if (!terminalEvent) {
    throw new Error("循环结束但未产生终止事件");
  }

  const firstEvent = events[0];
  if (!firstEvent) {
    throw new Error("循环结束但未产生任何事件");
  }

  return {
    runId: firstEvent.runId,
    events,
    finalState,
    terminalEvent,
  };
}
