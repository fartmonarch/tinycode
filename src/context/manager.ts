import type { CoreMessage } from "../core/types.js";
import {
  compactMessages,
  DEFAULT_KEEP_RECENT_MESSAGES,
  estimateTokens,
  resolveCompactThreshold,
  type CompactionResult,
  type SummarizerFn,
} from "./compact.js";
import {
  DEFAULT_MAX_TOOL_RESULT_CHARS,
  truncateToolOutput,
  type TruncationOutcome,
} from "./tool-results.js";

export interface ContextManagerOptions {
  readonly contextWindow?: number;
  readonly compactAboveTokens?: number;
  readonly keepRecentMessages?: number;
  readonly maxToolResultChars?: number;
  readonly dataHome?: string;
}

/**
 * 上下文工程管理器：统一负责“单条工具输出防爆截断”与“历史对话超预算自动压缩”。
 */
export class ContextManager {
  public readonly compactThreshold: number;
  public readonly keepRecentMessages: number;
  public readonly maxToolResultChars: number;
  private readonly dataHome?: string;

  public constructor(options: ContextManagerOptions = {}) {
    this.compactThreshold = resolveCompactThreshold(
      options.contextWindow,
      options.compactAboveTokens,
    );
    this.keepRecentMessages =
      options.keepRecentMessages ?? DEFAULT_KEEP_RECENT_MESSAGES;
    this.maxToolResultChars =
      options.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;
    this.dataHome = options.dataHome;
  }

  public truncateToolResult(
    toolName: string,
    output: string,
  ): TruncationOutcome {
    return truncateToolOutput({
      output,
      toolName,
      maxChars: this.maxToolResultChars,
      dataHome: this.dataHome,
    });
  }

  public shouldCompact(messages: readonly CoreMessage[]): boolean {
    return estimateTokens(messages) > this.compactThreshold;
  }

  public async maybeCompact(
    messages: readonly CoreMessage[],
    summarize: SummarizerFn,
    signal: AbortSignal,
  ): Promise<CompactionResult> {
    if (!this.shouldCompact(messages)) {
      const tokens = estimateTokens(messages);
      return {
        compacted: false,
        beforeTokens: tokens,
        afterTokens: tokens,
        savedTokens: 0,
        usedFallback: false,
        messages,
      };
    }

    return compactMessages({
      messages,
      keepRecentMessages: this.keepRecentMessages,
      summarize,
      signal,
    });
  }
}
