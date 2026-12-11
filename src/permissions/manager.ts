import type {
  ToolExecutionResult,
  ToolIntent,
  ToolPort,
} from "../core/types.js";
import { splitShellSegments } from "./classifier.js";
import { evaluateStaticRule } from "./rules.js";

export type PermissionMode = "ask" | "auto";
export type PromptChoice = "allow_once" | "always_allow" | "deny";

export type PermissionAuditLayer =
  | "hard_deny"
  | "static_allow"
  | "session_memory"
  | "auto_mode"
  | "prompt_allow"
  | "prompt_deny"
  | "headless_deny";

export interface PermissionAuditEntry {
  readonly timestamp: number;
  readonly toolName: string;
  readonly summary: string;
  readonly decision: "allow" | "deny";
  readonly layer: PermissionAuditLayer;
  readonly reason: string;
  readonly mode: PermissionMode;
  readonly matchedPattern?: string;
}

export interface PermissionRequest {
  readonly toolName: string;
  readonly summary: string;
  readonly reason: string;
  readonly suggestedPattern: string;
}

export type PermissionPromptCallback = (
  request: PermissionRequest,
  signal: AbortSignal,
) => Promise<PromptChoice>;

export interface PermissionManagerOptions {
  readonly projectRoot: string;
  readonly mode?: PermissionMode;
  readonly onPrompt?: PermissionPromptCallback;
}

export interface PermissionCheckResult {
  readonly allowed: boolean;
  readonly layer: PermissionAuditLayer;
  readonly reason: string;
}

/**
 * 词边界前缀匹配：记住 "npm test" 后，
 * - 放行 "npm test"、"npm test --watch"
 * - 绝不误放行 "npm test2" 或 "npm test && rm -rf /"
 */
export function matchesWordBoundaryPrefix(
  rememberedPattern: string,
  candidate: string,
): boolean {
  if (candidate === rememberedPattern) {
    return true;
  }
  if (!candidate.startsWith(rememberedPattern)) {
    return false;
  }
  const nextChar = candidate[rememberedPattern.length];
  return nextChar === " " || nextChar === "\t";
}

function summarizeIntent(intent: ToolIntent): string {
  if (intent.name === "bash" && typeof intent.arguments.command === "string") {
    return `bash: ${intent.arguments.command}`;
  }
  if (typeof intent.arguments.path === "string") {
    return `${intent.name}: ${intent.arguments.path}`;
  }
  return intent.name;
}

/**
 * 五层权限闸门管理器（R09）：
 * 1. 硬拒绝正则（HARD_DENY_BASH）— 不可被任何模式覆盖
 * 2. 静态白名单规则（ALLOW）
 * 3. 会话级词边界前缀记忆
 * 4. auto 全自动模式
 * 5. 交互式审批回调（缺失回调则默认安全拒绝）
 */
export class PermissionManager {
  private readonly projectRoot: string;
  private mode: PermissionMode;
  private readonly onPrompt?: PermissionPromptCallback;
  private readonly rememberedPatterns = new Set<string>();
  private readonly auditLog: PermissionAuditEntry[] = [];

  public constructor(options: PermissionManagerOptions) {
    this.projectRoot = options.projectRoot;
    this.mode = options.mode ?? "ask";
    this.onPrompt = options.onPrompt;
  }

  public getMode(): PermissionMode {
    return this.mode;
  }

  public setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  public getAuditLog(): readonly PermissionAuditEntry[] {
    return [...this.auditLog];
  }

  public rememberPattern(pattern: string): void {
    this.rememberedPatterns.add(pattern);
  }

  private recordAudit(entry: PermissionAuditEntry): void {
    this.auditLog.push(entry);
  }

  private matchesRemembered(intent: ToolIntent, patternKey: string): string | undefined {
    if (intent.name === "bash" && typeof intent.arguments.command === "string") {
      const segments = splitShellSegments(intent.arguments.command);
      if (segments.length === 0) {
        return undefined;
      }
      // 复合命令必须所有子段都命中记忆才放行，防止 "npm test && evil" 搭便车绕过
      let firstMatched: string | undefined;
      for (const seg of segments) {
        const segKey = `bash:${seg}`;
        let segHit: string | undefined;
        for (const pattern of this.rememberedPatterns) {
          if (matchesWordBoundaryPrefix(pattern, segKey)) {
            segHit = pattern;
            break;
          }
        }
        if (!segHit) {
          return undefined;
        }
        firstMatched ??= segHit;
      }
      return firstMatched;
    }

    for (const pattern of this.rememberedPatterns) {
      if (matchesWordBoundaryPrefix(pattern, patternKey)) {
        return pattern;
      }
    }
    return undefined;
  }

  public async check(
    intent: ToolIntent,
    signal: AbortSignal,
  ): Promise<PermissionCheckResult> {
    signal.throwIfAborted();
    const summary = summarizeIntent(intent);
    const rule = evaluateStaticRule(this.projectRoot, intent);

    // 第 1 层：灾难级硬拒绝（永不妥协）
    if (rule.hardDeny || rule.verdict === "deny") {
      this.recordAudit({
        timestamp: Date.now(),
        toolName: intent.name,
        summary,
        decision: "deny",
        layer: "hard_deny",
        reason: rule.reason,
        mode: this.mode,
      });
      return {
        allowed: false,
        layer: "hard_deny",
        reason: `硬拒绝拦截：${rule.reason}`,
      };
    }

    // 第 2 层：静态规则直接放行
    if (rule.verdict === "allow") {
      this.recordAudit({
        timestamp: Date.now(),
        toolName: intent.name,
        summary,
        decision: "allow",
        layer: "static_allow",
        reason: rule.reason,
        mode: this.mode,
      });
      return {
        allowed: true,
        layer: "static_allow",
        reason: rule.reason,
      };
    }

    // 第 3 层：会话词边界前缀记忆（仅对非 destructive 生效）
    if (rule.riskLevel !== "destructive") {
      const hitPattern = this.matchesRemembered(intent, rule.patternKey);
      if (hitPattern !== undefined) {
        this.recordAudit({
          timestamp: Date.now(),
          toolName: intent.name,
          summary,
          decision: "allow",
          layer: "session_memory",
          reason: `命中会话记忆规则 "${hitPattern}"`,
          mode: this.mode,
          matchedPattern: hitPattern,
        });
        return {
          allowed: true,
          layer: "session_memory",
          reason: `命中会话记忆规则 "${hitPattern}"`,
        };
      }
    }

    // 第 4 层：auto 自动模式
    if (this.mode === "auto") {
      this.recordAudit({
        timestamp: Date.now(),
        toolName: intent.name,
        summary,
        decision: "allow",
        layer: "auto_mode",
        reason: "当前处于 auto 自动批准模式",
        mode: this.mode,
      });
      return {
        allowed: true,
        layer: "auto_mode",
        reason: "auto 模式自动批准",
      };
    }

    // 第 5 层：交互式审批回调（无头模式缺回调即安全拒绝）
    if (!this.onPrompt) {
      const reason = `非交互模式无审批弹窗，默认拒绝需要确认的操作 (${summary})`;
      this.recordAudit({
        timestamp: Date.now(),
        toolName: intent.name,
        summary,
        decision: "deny",
        layer: "headless_deny",
        reason,
        mode: this.mode,
      });
      return {
        allowed: false,
        layer: "headless_deny",
        reason,
      };
    }

    const choice = await this.onPrompt(
      {
        toolName: intent.name,
        summary,
        reason: rule.reason,
        suggestedPattern: rule.patternKey,
      },
      signal,
    );

    if (choice === "always_allow") {
      if (rule.riskLevel !== "destructive") {
        this.rememberedPatterns.add(rule.patternKey);
      }
      this.recordAudit({
        timestamp: Date.now(),
        toolName: intent.name,
        summary,
        decision: "allow",
        layer: "prompt_allow",
        reason: "用户选择“本次会话总是允许”",
        mode: this.mode,
        matchedPattern: rule.patternKey,
      });
      return {
        allowed: true,
        layer: "prompt_allow",
        reason: "用户批准并记住同类模式",
      };
    }

    if (choice === "allow_once") {
      this.recordAudit({
        timestamp: Date.now(),
        toolName: intent.name,
        summary,
        decision: "allow",
        layer: "prompt_allow",
        reason: "用户选择“仅允许这一次”",
        mode: this.mode,
      });
      return {
        allowed: true,
        layer: "prompt_allow",
        reason: "用户单次批准",
      };
    }

    this.recordAudit({
      timestamp: Date.now(),
      toolName: intent.name,
      summary,
      decision: "deny",
      layer: "prompt_deny",
      reason: "用户在审批弹窗中拒绝了该操作",
      mode: this.mode,
    });
    return {
      allowed: false,
      layer: "prompt_deny",
      reason: "用户拒绝了该操作",
    };
  }
}

/**
 * 装饰器适配器：把五层权限闸门套在任何 ToolPort 外面，
 * 无需修改主循环或具体工具源码，即可拦截高危操作。
 */
export class PermissionGuardedToolPort implements ToolPort {
  private readonly inner: ToolPort;
  private readonly permissions: PermissionManager;

  public constructor(inner: ToolPort, permissions: PermissionManager) {
    this.inner = inner;
    this.permissions = permissions;
  }

  public async execute(
    intent: ToolIntent,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const verdict = await this.permissions.check(intent, signal);
    if (!verdict.allowed) {
      return {
        status: "error",
        errorCode: "permission_denied",
        output: `权限拦截 [${verdict.layer}]: ${verdict.reason}`,
      };
    }
    return this.inner.execute(intent, signal);
  }
}
