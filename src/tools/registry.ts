import type { z } from "zod";
import type {
  ToolExecutionResult,
  ToolIntent,
  ToolPort,
} from "../core/types.js";

export interface BuiltinToolOutput {
  readonly output: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface BuiltinTool<TParams = unknown> {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly schema: z.ZodType<TParams>;
  execute(params: TParams, signal: AbortSignal): Promise<BuiltinToolOutput>;
}

/**
 * 类型擦除后的内部存储形态，避免在集合中出现 any。
 */
export interface RegisteredTool {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly schema: z.ZodType<unknown>;
  executeRaw(
    rawArgs: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult>;
}

export function defineBuiltinTool<TParams>(
  tool: BuiltinTool<TParams>,
): RegisteredTool {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    readOnly: tool.readOnly,
    schema: tool.schema,
    async executeRaw(rawArgs, signal) {
      signal.throwIfAborted();
      const parsed = tool.schema.safeParse(rawArgs);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
          .join("; ");
        return {
          status: "error",
          errorCode: "invalid_tool",
          output: `参数校验失败 (${tool.name}): ${issues}`,
        };
      }

      try {
        const res = await tool.execute(parsed.data, signal);
        signal.throwIfAborted();
        return {
          status: "success",
          output: res.output,
          ...(res.details !== undefined ? { details: res.details } : {}),
        };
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
          output: message,
        };
      }
    },
  };
}

/**
 * 统一工具注册表：内置工具、后续的技能/MCP/子代理工具都注册到这里，
 * 让模型看到单一、干净的工具表面。
 */
export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();

  public register(tool: RegisteredTool): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`工具已重复注册: ${tool.name}`);
    }
    this.tools.set(tool.name, tool);
  }

  public get(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  public has(name: string): boolean {
    return this.tools.has(name);
  }

  public list(): readonly RegisteredTool[] {
    return [...this.tools.values()];
  }

  public names(): readonly string[] {
    return [...this.tools.keys()];
  }
}

/**
 * 适配器：把 ToolRegistry 插上第 1 关定义的 ToolPort 标准插座。
 */
export class RegistryToolPort implements ToolPort {
  private readonly registry: ToolRegistry;

  public constructor(registry: ToolRegistry) {
    this.registry = registry;
  }

  public async execute(
    intent: ToolIntent,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult> {
    signal.throwIfAborted();
    const tool = this.registry.get(intent.name);
    if (!tool) {
      return {
        status: "error",
        errorCode: "unknown_tool",
        output: `拒绝执行：未知工具 "${intent.name}"`,
      };
    }
    return tool.executeRaw(intent.arguments, signal);
  }
}
