import {
  Type,
  type Api,
  type AssistantMessage,
  type Context,
  type Message,
  type Model,
  type TextContent,
  type Tool,
  type ToolCall,
  type Usage,
} from "@earendil-works/pi-ai";
import { z } from "zod";
import {
  toToolCallId,
  type AgentState,
  type CoreMessage,
  type Decision,
  type ModelPort,
  type ModelStepResult,
} from "../../core/types.js";
import type { ModelRegistry } from "../../model/registry.js";
import type { RegisteredTool, ToolRegistry } from "../../tools/registry.js";

export interface PiModelPortOptions {
  readonly registry: ModelRegistry;
  readonly model: Model<Api>;
  readonly systemPrompt?: string;
  readonly tools?: ToolRegistry;
  readonly onTextDelta?: (delta: string) => void;
}

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function zodToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const def = schema._def as {
    typeName?: string;
    innerType?: z.ZodTypeAny;
    shape?: () => Record<string, z.ZodTypeAny>;
    type?: z.ZodTypeAny;
    values?: readonly string[];
    description?: string;
  };

  switch (def.typeName) {
    case "ZodOptional":
    case "ZodDefault":
      return def.innerType
        ? zodToJsonSchema(def.innerType)
        : { type: "object" };
    case "ZodString":
      return { type: "string" };
    case "ZodNumber":
      return { type: "number" };
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodEnum":
      return { type: "string", enum: def.values ? [...def.values] : [] };
    case "ZodArray":
      return {
        type: "array",
        items: def.type ? zodToJsonSchema(def.type) : {},
      };
    case "ZodObject": {
      const shape = def.shape ? def.shape() : {};
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, fieldSchema] of Object.entries(shape)) {
        properties[key] = zodToJsonSchema(fieldSchema);
        if (!fieldSchema.isOptional()) {
          required.push(key);
        }
      }
      return {
        type: "object",
        properties,
        ...(required.length > 0 ? { required } : {}),
      };
    }
    default:
      return { type: "object", properties: {} };
  }
}

function toPiTool(tool: RegisteredTool): Tool {
  let jsonSchema: Record<string, unknown>;
  try {
    jsonSchema = zodToJsonSchema(tool.schema as z.ZodTypeAny);
  } catch {
    jsonSchema = { type: "object", properties: {} };
  }

  return {
    name: tool.name,
    description: tool.description,
    parameters: Type.Unsafe(jsonSchema),
  };
}

function toPiMessages(
  messages: readonly CoreMessage[],
  model: Model<Api>,
): Message[] {
  const result: Message[] = [];

  for (const msg of messages) {
    switch (msg.role) {
      case "user":
        result.push({
          role: "user",
          content: msg.content,
          timestamp: msg.timestamp,
        });
        break;

      case "assistant": {
        if (msg.decision.kind === "call_tool") {
          result.push({
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: msg.decision.toolCallId,
                name: msg.decision.intent.name,
                arguments: { ...msg.decision.intent.arguments },
              },
            ],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: ZERO_USAGE,
            stopReason: "toolUse",
            timestamp: msg.timestamp,
          });
        } else if (msg.decision.kind === "respond") {
          result.push({
            role: "assistant",
            content: [{ type: "text", text: msg.decision.content }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: ZERO_USAGE,
            stopReason: "stop",
            timestamp: msg.timestamp,
          });
        } else {
          result.push({
            role: "assistant",
            content: [{ type: "text", text: msg.decision.question }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: ZERO_USAGE,
            stopReason: "stop",
            timestamp: msg.timestamp,
          });
        }
        break;
      }

      case "tool_result":
        result.push({
          role: "toolResult",
          toolCallId: msg.toolCallId,
          toolName: msg.toolName,
          content: [{ type: "text", text: msg.output }],
          isError: msg.status === "error",
          timestamp: msg.timestamp,
        });
        break;
    }
  }

  return result;
}

function extractText(blocks: AssistantMessage["content"]): string {
  return blocks
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("");
}

function extractFirstToolCall(
  blocks: AssistantMessage["content"],
): ToolCall | undefined {
  return blocks.find((b): b is ToolCall => b.type === "toolCall");
}

function toRecordArgs(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    return raw as Readonly<Record<string, unknown>>;
  }
  return {};
}

/**
 * Pi SDK 模型适配器：实现第 1 关定义的 ModelPort 标准插座。
 * 将 Core 的 AgentState 转成 pi-ai Context，再把流式 AssistantMessage 归一化回 Core Decision。
 */
export class PiModelPort implements ModelPort {
  private readonly registry: ModelRegistry;
  private readonly model: Model<Api>;
  private readonly systemPrompt?: string;
  private readonly tools?: ToolRegistry;
  private readonly onTextDelta?: (delta: string) => void;

  public constructor(options: PiModelPortOptions) {
    this.registry = options.registry;
    this.model = options.model;
    this.systemPrompt = options.systemPrompt;
    this.tools = options.tools;
    this.onTextDelta = options.onTextDelta;
  }

  public async decide(
    state: AgentState,
    signal: AbortSignal,
  ): Promise<ModelStepResult> {
    signal.throwIfAborted();

    const piTools = this.tools
      ? this.tools.list().map((tool) => toPiTool(tool))
      : undefined;

    const context: Context = {
      ...(this.systemPrompt !== undefined
        ? { systemPrompt: this.systemPrompt }
        : {}),
      messages: toPiMessages(state.messages, this.model),
      ...(piTools && piTools.length > 0 ? { tools: piTools } : {}),
    };

    const stream = this.registry.streamSimple(this.model, context, { signal });

    if (this.onTextDelta) {
      for await (const event of stream) {
        if (event.type === "text_delta") {
          this.onTextDelta(event.delta);
        }
      }
    }

    const message = await stream.result();

    if (signal.aborted || message.stopReason === "aborted") {
      const abortErr = new Error("Pi 模型请求已中止");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    if (message.stopReason === "error") {
      throw new Error(message.errorMessage ?? "Pi 模型返回错误");
    }

    const toolCall = extractFirstToolCall(message.content);
    let decision: Decision;

    if (toolCall && message.stopReason !== "length") {
      decision = {
        kind: "call_tool",
        toolCallId: toToolCallId(toolCall.id),
        intent: {
          name: toolCall.name,
          arguments: toRecordArgs(toolCall.arguments),
        },
      };
    } else {
      const text = extractText(message.content);
      decision =
        message.stopReason === "length"
          ? {
              kind: "respond",
              status: "partial",
              content: text,
              missingMaterial: ["输出达到 maxTokens 上限被截断"],
            }
          : {
              kind: "respond",
              status: "complete",
              content: text,
            };
    }

    return {
      decision,
      usage: {
        model: `${this.model.provider}/${this.model.id}`,
        inputTokens: message.usage?.input,
        outputTokens: message.usage?.output,
      },
    };
  }
}
