import type { Brand, RunBudget, RunErrorCode } from "../core/types.js";

export type SubAgentId = Brand<string, "SubAgentId">;
export const toSubAgentId = (id: string): SubAgentId => id as SubAgentId;

export type SubAgentStatus = "running" | "completed" | "failed" | "cancelled";

export interface SubAgentTraceSummary {
  readonly iterations: number;
  readonly toolCalls: number;
  readonly durationMs: number;
  readonly model?: string;
}

export interface SubAgentResult {
  readonly id: SubAgentId;
  readonly label: string;
  readonly status: SubAgentStatus;
  readonly summary: string;
  readonly errorCode?: RunErrorCode;
  readonly trace: SubAgentTraceSummary;
}

export interface SubAgentSnapshot {
  readonly id: SubAgentId;
  readonly label: string;
  readonly status: SubAgentStatus;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly summary?: string;
  readonly errorCode?: RunErrorCode;
  readonly trace?: SubAgentTraceSummary;
}

export const MAX_CONCURRENT_SUBAGENTS = 3;

export const DEFAULT_SUBAGENT_BUDGET: RunBudget = {
  maxIterations: 6,
  maxToolCalls: 10,
  timeoutMs: 15_000,
} as const;
