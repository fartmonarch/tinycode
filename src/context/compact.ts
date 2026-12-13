import type { CoreMessage } from "../core/types.js";

export const FALLBACK_COMPACT_TOKENS = 100_000;
export const DEFAULT_KEEP_RECENT_MESSAGES = 12;

export function estimateMessageChars(message: CoreMessage): number {
  switch (message.role) {
    case "user":
      return message.content.length;
    case "assistant":
      return JSON.stringify(message.decision).length;
    case "tool_result":
      return message.output.length + message.toolName.length;
  }
}

/**
 * 确定性离线 Token 估算（约 4 字符折算 1 Token），无需联网调用 Tokenizer。
 */
export function estimateTokens(messages: readonly CoreMessage[]): number {
  let totalChars = 0;
  for (const msg of messages) {
    totalChars += estimateMessageChars(msg);
  }
  return Math.ceil(totalChars / 4);
}

/**
 * 默认压缩阈值口径：优先使用显式配置，否则按模型窗口 * 0.8，无窗口时回退 100,000。
 */
export function resolveCompactThreshold(
  contextWindow?: number,
  configuredCompactAbove?: number,
): number {
  if (configuredCompactAbove !== undefined && configuredCompactAbove > 0) {
    return configuredCompactAbove;
  }
  if (contextWindow !== undefined && contextWindow > 0) {
    return Math.floor(contextWindow * 0.8);
  }
  return FALLBACK_COMPACT_TOKENS;
}

/**
 * 寻找安全切分点：从末尾保留至少 keepRecentMessages 条，
 * 并将切分点对齐到 "user" 消息边界，保证工具调用与工具结果永远成对不被劈断。
 */
export function findSafeCutIndex(
  messages: readonly CoreMessage[],
  keepRecentMessages: number,
): number {
  if (messages.length <= keepRecentMessages) {
    return 0;
  }

  let cutIndex = messages.length - keepRecentMessages;
  while (cutIndex > 0) {
    const candidate = messages[cutIndex];
    if (candidate?.role === "user") {
      return cutIndex;
    }
    cutIndex -= 1;
  }

  return 0;
}

export type SummarizerFn = (
  olderMessages: readonly CoreMessage[],
  signal: AbortSignal,
) => Promise<string>;

export interface CompactionResult {
  readonly compacted: boolean;
  readonly beforeTokens: number;
  readonly afterTokens: number;
  readonly savedTokens: number;
  readonly usedFallback: boolean;
  readonly messages: readonly CoreMessage[];
}

export async function compactMessages(options: {
  readonly messages: readonly CoreMessage[];
  readonly keepRecentMessages?: number;
  readonly summarize: SummarizerFn;
  readonly signal: AbortSignal;
}): Promise<CompactionResult> {
  const keepRecent = options.keepRecentMessages ?? DEFAULT_KEEP_RECENT_MESSAGES;
  const beforeTokens = estimateTokens(options.messages);
  const cutIndex = findSafeCutIndex(options.messages, keepRecent);

  if (cutIndex <= 0) {
    return {
      compacted: false,
      beforeTokens,
      afterTokens: beforeTokens,
      savedTokens: 0,
      usedFallback: false,
      messages: options.messages,
    };
  }

  const olderMessages = options.messages.slice(0, cutIndex);
  const recentMessages = options.messages.slice(cutIndex);
  const now = Date.now();

  let summaryText: string;
  let usedFallback = false;

  try {
    options.signal.throwIfAborted();
    const generated = await options.summarize(olderMessages, options.signal);
    summaryText = `<conversation-summary>\n${generated.trim()}\n</conversation-summary>`;
  } catch (error) {
    if (
      options.signal.aborted ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      throw error;
    }
    // 安全降级裁剪：摘要请求失败时不中断会话，改为保留精简占位并丢弃老轮次
    usedFallback = true;
    summaryText = `<conversation-summary>\n[安全降级裁剪：由于摘要服务暂不可用，已自动裁剪早期 ${olderMessages.length} 条历史消息，完整记录保存在会话日志中。]\n</conversation-summary>`;
  }

  const nextMessages: CoreMessage[] = [
    {
      role: "user",
      content: summaryText,
      timestamp: now,
    },
    ...recentMessages,
  ];

  const afterTokens = estimateTokens(nextMessages);
  const savedTokens = Math.max(0, beforeTokens - afterTokens);

  return {
    compacted: true,
    beforeTokens,
    afterTokens,
    savedTokens,
    usedFallback,
    messages: nextMessages,
  };
}
