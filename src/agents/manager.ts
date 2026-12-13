import { randomUUID } from "node:crypto";
import { collectRun, createTask } from "../core/loop.js";
import type { ModelPort, RunBudget } from "../core/types.js";
import { createFindTool } from "../tools/find.js";
import { createGrepTool } from "../tools/grep.js";
import { createLsTool } from "../tools/ls.js";
import { createReadTool } from "../tools/read.js";
import { RegistryToolPort, ToolRegistry } from "../tools/registry.js";
import {
  DEFAULT_SUBAGENT_BUDGET,
  MAX_CONCURRENT_SUBAGENTS,
  toSubAgentId,
  type SubAgentId,
  type SubAgentResult,
  type SubAgentSnapshot,
  type SubAgentStatus,
} from "./types.js";

export type SubAgentModelFactory = (readOnlyTools: ToolRegistry) => ModelPort;

export interface SubAgentManagerOptions {
  readonly projectRoot: string;
  readonly createModel: SubAgentModelFactory;
  readonly defaultBudget?: Partial<RunBudget>;
  readonly parentSignal?: AbortSignal;
}

interface ManagedWorker {
  readonly id: SubAgentId;
  readonly label: string;
  readonly startedAt: number;
  readonly controller: AbortController;
  promise: Promise<SubAgentResult>;
  status: SubAgentStatus;
  finishedAt?: number;
  result?: SubAgentResult;
}

/**
 * 为只读子代理构建严格受限的工具箱：
 * 1. 只包含 read / ls / find / grep 四个只读工具（绝对没有 write / edit / bash）
 * 2. 绝对不包含 spawn_agent 等子代理工具（严禁递归套娃）
 */
export function createReadOnlySubAgentRegistry(
  projectRoot: string,
): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(createReadTool(projectRoot));
  registry.register(createLsTool(projectRoot));
  registry.register(createFindTool(projectRoot));
  registry.register(createGrepTool(projectRoot));
  return registry;
}

/**
 * 只读子代理监督管理器（R18）：
 * - 并发上限硬锁 3 个
 * - 每个子代理独立 AbortController + 独立步数/耗时预算，单点故障不污染主流程
 */
export class SubAgentManager {
  private readonly projectRoot: string;
  private readonly createModel: SubAgentModelFactory;
  private readonly defaultBudget: RunBudget;
  private readonly parentSignal?: AbortSignal;
  private readonly workers = new Map<SubAgentId, ManagedWorker>();

  public constructor(options: SubAgentManagerOptions) {
    this.projectRoot = options.projectRoot;
    this.createModel = options.createModel;
    this.defaultBudget = {
      maxIterations:
        options.defaultBudget?.maxIterations ??
        DEFAULT_SUBAGENT_BUDGET.maxIterations,
      maxToolCalls:
        options.defaultBudget?.maxToolCalls ??
        DEFAULT_SUBAGENT_BUDGET.maxToolCalls,
      timeoutMs:
        options.defaultBudget?.timeoutMs ?? DEFAULT_SUBAGENT_BUDGET.timeoutMs,
    };
    this.parentSignal = options.parentSignal;
  }

  public activeCount(): number {
    let count = 0;
    for (const worker of this.workers.values()) {
      if (worker.status === "running") {
        count += 1;
      }
    }
    return count;
  }

  public spawn(options: {
    readonly prompt: string;
    readonly label?: string;
    readonly budget?: Partial<RunBudget>;
  }): SubAgentSnapshot {
    if (this.activeCount() >= MAX_CONCURRENT_SUBAGENTS) {
      throw new Error(
        `已达到只读子代理并发上限 (${MAX_CONCURRENT_SUBAGENTS})，请等待现有子代理完成或关闭后再试`,
      );
    }

    const id = toSubAgentId(`agent-${randomUUID().slice(0, 8)}`);
    const label = options.label?.trim() || options.prompt.slice(0, 32);
    const startedAt = Date.now();
    const controller = new AbortController();

    const effectiveSignal = this.parentSignal
      ? AbortSignal.any([this.parentSignal, controller.signal])
      : controller.signal;

    const readOnlyRegistry = createReadOnlySubAgentRegistry(this.projectRoot);
    const toolPort = new RegistryToolPort(readOnlyRegistry);
    const model = this.createModel(readOnlyRegistry);

    const budget: RunBudget = {
      maxIterations:
        options.budget?.maxIterations ?? this.defaultBudget.maxIterations,
      maxToolCalls:
        options.budget?.maxToolCalls ?? this.defaultBudget.maxToolCalls,
      timeoutMs: options.budget?.timeoutMs ?? this.defaultBudget.timeoutMs,
    };

    const worker: ManagedWorker = {
      id,
      label,
      startedAt,
      controller,
      status: "running",
      promise: Promise.resolve({
        id,
        label,
        status: "running",
        summary: "",
        trace: { iterations: 0, toolCalls: 0, durationMs: 0 },
      }),
    };

    const runPromise = (async (): Promise<SubAgentResult> => {
      try {
        const collected = await collectRun({
          task: createTask(options.prompt),
          model,
          tools: toolPort,
          budget,
          signal: effectiveSignal,
        });

        const usageEvent = [...collected.events]
          .reverse()
          .find((e) => e.type === "usage_reported");
        const usage =
          usageEvent?.type === "usage_reported" ? usageEvent.usage : undefined;

        const trace = {
          iterations: collected.finalState.iteration,
          toolCalls: usage?.toolCalls ?? 0,
          durationMs: usage?.durationMs ?? Date.now() - startedAt,
          ...(usage?.model !== undefined ? { model: usage.model } : {}),
        };

        let result: SubAgentResult;
        if (collected.terminalEvent.type === "run_completed") {
          worker.status = "completed";
          result = {
            id,
            label,
            status: "completed",
            summary: collected.terminalEvent.result,
            trace,
          };
        } else if (collected.terminalEvent.type === "run_cancelled") {
          worker.status = "cancelled";
          result = {
            id,
            label,
            status: "cancelled",
            summary: "子代理已被取消",
            trace,
          };
        } else {
          worker.status = "failed";
          result = {
            id,
            label,
            status: "failed",
            summary: collected.terminalEvent.error.message,
            errorCode: collected.terminalEvent.error.code,
            trace,
          };
        }

        worker.finishedAt = Date.now();
        worker.result = result;
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        worker.status = "failed";
        worker.finishedAt = Date.now();
        const result: SubAgentResult = {
          id,
          label,
          status: "failed",
          summary: `子代理异常中止: ${msg}`,
          errorCode: "runtime_error",
          trace: {
            iterations: 0,
            toolCalls: 0,
            durationMs: Date.now() - startedAt,
          },
        };
        worker.result = result;
        return result;
      }
    })();

    worker.promise = runPromise;
    this.workers.set(id, worker);

    return {
      id,
      label,
      status: "running",
      startedAt,
    };
  }

  public async wait(
    id: SubAgentId,
    signal?: AbortSignal,
  ): Promise<SubAgentResult> {
    const worker = this.workers.get(id);
    if (!worker) {
      throw new Error(`未找到子代理: ${id}`);
    }
    if (!signal) {
      return worker.promise;
    }

    signal.throwIfAborted();
    return new Promise<SubAgentResult>((resolve, reject) => {
      const onAbort = (): void => {
        const err = new Error("等待子代理被主流程取消");
        err.name = "AbortError";
        reject(err);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      worker.promise.then(
        (res) => {
          signal.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  public close(id: SubAgentId): boolean {
    const worker = this.workers.get(id);
    if (!worker) {
      return false;
    }
    if (worker.status === "running") {
      worker.controller.abort();
      worker.status = "cancelled";
      worker.finishedAt = Date.now();
    }
    return true;
  }

  public closeAll(): void {
    for (const id of this.workers.keys()) {
      this.close(id);
    }
  }

  public list(): readonly SubAgentSnapshot[] {
    return [...this.workers.values()].map((w) => ({
      id: w.id,
      label: w.label,
      status: w.status,
      startedAt: w.startedAt,
      ...(w.finishedAt !== undefined ? { finishedAt: w.finishedAt } : {}),
      ...(w.result !== undefined
        ? {
            summary: w.result.summary,
            trace: w.result.trace,
            ...(w.result.errorCode !== undefined
              ? { errorCode: w.result.errorCode }
              : {}),
          }
        : {}),
    }));
  }
}
