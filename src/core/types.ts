/**
 * 第 1 关：纯领域核心契约（Zero SDK Imports）
 *
 * 设计来源：
 * - Pi Coding Skill：Core 与 Runtime 彻底解耦，所有第三方模型与工具都躲在 ModelPort / ToolPort 后面
 * - Fullstack Skill (typescript-pro)：Branded ID 防误传、可辨识联合类型状态机、全 readonly、零 any、零 enum
 */

// ============================================================================
// 1. 品牌防呆 ID（Branded Types）
// ============================================================================

export type Brand<T, B extends string> = T & { readonly __brand: B };

export type TaskId = Brand<string, "TaskId">;
export type SessionId = Brand<string, "SessionId">;
export type RunId = Brand<string, "RunId">;
export type ToolCallId = Brand<string, "ToolCallId">;

export const toTaskId = (id: string): TaskId => id as TaskId;
export const toSessionId = (id: string): SessionId => id as SessionId;
export const toRunId = (id: string): RunId => id as RunId;
export const toToolCallId = (id: string): ToolCallId => id as ToolCallId;

// ============================================================================
// 2. 任务、工具意图、决策（3 选 1 可辨识联合）与不可变状态
// ============================================================================

export interface Task {
  readonly id: TaskId;
  readonly prompt: string;
  readonly createdAt: number;
}

export interface ToolIntent {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export type Decision =
  | {
      readonly kind: "respond";
      readonly content: string;
      readonly status?: "complete" | "partial";
      readonly missingMaterial?: readonly string[];
    }
  | {
      readonly kind: "call_tool";
      readonly toolCallId: ToolCallId;
      readonly intent: ToolIntent;
    }
  | {
      readonly kind: "ask_human";
      readonly question: string;
    };

export type CoreMessage =
  | {
      readonly role: "user";
      readonly content: string;
      readonly timestamp: number;
    }
  | {
      readonly role: "assistant";
      readonly decision: Decision;
      readonly timestamp: number;
    }
  | {
      readonly role: "tool_result";
      readonly toolCallId: ToolCallId;
      readonly toolName: string;
      readonly status: "success" | "error";
      readonly output: string;
      readonly timestamp: number;
    };

export interface Observation {
  readonly toolCallId: ToolCallId;
  readonly toolName: string;
  readonly status: "success" | "error";
  readonly output: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly errorCode?: string;
  readonly durationMs: number;
  readonly timestamp: number;
}

export interface AgentState {
  readonly task: Task;
  readonly messages: readonly CoreMessage[];
  readonly observations: readonly Observation[];
  readonly iteration: number;
}

// ============================================================================
// 3. 标准插座接口（Ports）
// ============================================================================

export interface TokenUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly model?: string;
}

export interface ModelStepResult {
  readonly decision: Decision;
  readonly usage?: TokenUsage;
}

export interface ToolExecutionResult {
  readonly status: "success" | "error";
  readonly output: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly errorCode?: string;
}

export interface ModelPort {
  decide(state: AgentState, signal: AbortSignal): Promise<ModelStepResult>;
}

export interface ToolPort {
  execute(intent: ToolIntent, signal: AbortSignal): Promise<ToolExecutionResult>;
}

// ============================================================================
// 4. 运行预算、错误码与有序产品级事件流（AgentEvent）
// ============================================================================

export interface RunBudget {
  readonly maxIterations: number;
  readonly maxToolCalls: number;
  readonly timeoutMs: number;
}

export const DEFAULT_RUN_BUDGET: RunBudget = {
  maxIterations: 12,
  maxToolCalls: 20,
  timeoutMs: 30_000,
} as const;

export type RunErrorCode =
  | "budget_iterations"
  | "budget_tools"
  | "budget_timeout"
  | "no_progress"
  | "rate_limited"
  | "timeout"
  | "auth"
  | "invalid_tool"
  | "provider_unavailable"
  | "runtime_error";

export interface UsageSummary {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly toolCalls: number;
  readonly durationMs: number;
  readonly model?: string;
}

export interface EventEnvelope {
  readonly runId: RunId;
  readonly sequence: number;
  readonly timestamp: number;
}

export type AgentEvent = EventEnvelope &
  (
    | { readonly type: "run_started" }
    | { readonly type: "model_requested" }
    | { readonly type: "decision_made"; readonly decision: Decision }
    | {
        readonly type: "tool_started";
        readonly toolCallId: ToolCallId;
        readonly toolName: string;
      }
    | {
        readonly type: "tool_completed";
        readonly toolCallId: ToolCallId;
        readonly toolName: string;
        readonly status: "success" | "error";
        readonly output: string;
        readonly errorCode?: string;
        readonly durationMs: number;
      }
    | { readonly type: "observation_added"; readonly observation: Observation }
    | { readonly type: "human_input_requested"; readonly question: string }
    | { readonly type: "human_input_received"; readonly input: string }
    | { readonly type: "usage_reported"; readonly usage: UsageSummary }
    | {
        readonly type: "run_completed";
        readonly status: "complete" | "partial";
        readonly result: string;
        readonly missingMaterial?: readonly string[];
      }
    | {
        readonly type: "run_failed";
        readonly error: {
          readonly code: RunErrorCode;
          readonly message: string;
        };
      }
    | { readonly type: "run_cancelled" }
  );

export type TerminalAgentEvent = Extract<
  AgentEvent,
  { readonly type: "run_completed" | "run_failed" | "run_cancelled" }
>;

export function isTerminalEvent(event: AgentEvent): event is TerminalAgentEvent {
  return (
    event.type === "run_completed" ||
    event.type === "run_failed" ||
    event.type === "run_cancelled"
  );
}
