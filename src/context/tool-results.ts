import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ToolExecutionResult,
  ToolIntent,
  ToolPort,
} from "../core/types.js";

export const DEFAULT_MAX_TOOL_RESULT_CHARS = 16_000;

export interface TruncationOutcome {
  readonly output: string;
  readonly truncated: boolean;
  readonly originalChars: number;
  readonly artifactPath?: string;
}

export function getArtifactsDir(dataHome: string): string {
  return path.join(dataHome, "sessions", "artifacts");
}

/**
 * 超长工具输出前置截断：
 * 当输出字符数超过上限时，保留头部与尾部，完整原文另存为附件文件，防止单次工具调用撑爆上下文。
 */
export function truncateToolOutput(options: {
  readonly output: string;
  readonly toolName: string;
  readonly maxChars?: number;
  readonly dataHome?: string;
}): TruncationOutcome {
  const maxChars = options.maxChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;
  const originalChars = options.output.length;

  if (originalChars <= maxChars) {
    return {
      output: options.output,
      truncated: false,
      originalChars,
    };
  }

  let artifactPath: string | undefined;
  if (options.dataHome) {
    const dir = getArtifactsDir(options.dataHome);
    fs.mkdirSync(dir, { recursive: true });
    const fileName = `${Date.now()}-${options.toolName}-${randomUUID().slice(0, 8)}.txt`;
    artifactPath = path.join(dir, fileName);
    fs.writeFileSync(artifactPath, options.output, "utf8");
  }

  const headLen = Math.floor(maxChars * 0.6);
  const tailLen = Math.max(0, maxChars - headLen);
  const head = options.output.slice(0, headLen);
  const tail = tailLen > 0 ? options.output.slice(originalChars - tailLen) : "";
  const omitted = originalChars - head.length - tail.length;

  const marker = artifactPath
    ? `\n... [已截断 ${omitted} 个字符，完整输出已归档至: ${artifactPath}] ...\n`
    : `\n... [已截断 ${omitted} 个字符] ...\n`;

  return {
    output: `${head}${marker}${tail}`,
    truncated: true,
    originalChars,
    ...(artifactPath !== undefined ? { artifactPath } : {}),
  };
}

/**
 * 装饰器适配器：套在 ToolPort 外层，自动对所有工具返回结果执行防爆截断与归档。
 */
export class TruncatingToolPort implements ToolPort {
  private readonly inner: ToolPort;
  private readonly maxChars: number;
  private readonly dataHome?: string;

  public constructor(
    inner: ToolPort,
    options?: { readonly maxChars?: number; readonly dataHome?: string },
  ) {
    this.inner = inner;
    this.maxChars = options?.maxChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;
    this.dataHome = options?.dataHome;
  }

  public async execute(
    intent: ToolIntent,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const raw = await this.inner.execute(intent, signal);
    const outcome = truncateToolOutput({
      output: raw.output,
      toolName: intent.name,
      maxChars: this.maxChars,
      dataHome: this.dataHome,
    });

    if (!outcome.truncated) {
      return raw;
    }

    return {
      ...raw,
      output: outcome.output,
      details: {
        ...raw.details,
        truncated: true,
        originalChars: outcome.originalChars,
        ...(outcome.artifactPath !== undefined
          ? { artifactPath: outcome.artifactPath }
          : {}),
      },
    };
  }
}
