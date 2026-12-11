import type { ToolIntent } from "../core/types.js";
import { resolveWorkspacePath } from "../tools/paths.js";
import { classifyBashCommand, type BashRiskLevel } from "./classifier.js";

export type StaticVerdict = "allow" | "ask" | "deny";

export interface RuleEvaluation {
  readonly verdict: StaticVerdict;
  readonly hardDeny: boolean;
  readonly riskLevel: BashRiskLevel;
  readonly reason: string;
  readonly patternKey: string;
}

const READ_ONLY_TOOLS = new Set<string>(["read", "ls", "find", "grep"]);
const WRITE_TOOLS = new Set<string>(["write", "edit"]);

export function evaluateStaticRule(
  projectRoot: string,
  intent: ToolIntent,
): RuleEvaluation {
  if (intent.name === "bash") {
    const rawCommand =
      typeof intent.arguments.command === "string"
        ? intent.arguments.command.trim()
        : "";
    const classified = classifyBashCommand(rawCommand);

    if (classified.hardDeny) {
      return {
        verdict: "deny",
        hardDeny: true,
        riskLevel: "destructive",
        reason: classified.reason,
        patternKey: `bash:${rawCommand}`,
      };
    }

    if (classified.risk === "safe") {
      return {
        verdict: "allow",
        hardDeny: false,
        riskLevel: "safe",
        reason: classified.reason,
        patternKey: `bash:${rawCommand}`,
      };
    }

    return {
      verdict: "ask",
      hardDeny: false,
      riskLevel: classified.risk,
      reason: classified.reason,
      patternKey: `bash:${rawCommand}`,
    };
  }

  if (READ_ONLY_TOOLS.has(intent.name)) {
    const rawPath =
      typeof intent.arguments.path === "string"
        ? intent.arguments.path
        : undefined;
    try {
      resolveWorkspacePath(projectRoot, rawPath);
      return {
        verdict: "allow",
        hardDeny: false,
        riskLevel: "safe",
        reason: `项目内只读操作 (${intent.name})`,
        patternKey: `${intent.name}:workspace`,
      };
    } catch {
      return {
        verdict: "ask",
        hardDeny: false,
        riskLevel: "write",
        reason: `读取路径可能越界 (${intent.name})，需人工确认`,
        patternKey: `${intent.name}:outside`,
      };
    }
  }

  if (WRITE_TOOLS.has(intent.name)) {
    const rawPath =
      typeof intent.arguments.path === "string"
        ? intent.arguments.path
        : "(未指定路径)";
    return {
      verdict: "ask",
      hardDeny: false,
      riskLevel: "write",
      reason: `写入/修改文件 (${intent.name}: ${rawPath}) 需要确认`,
      patternKey: `${intent.name}:${rawPath}`,
    };
  }

  return {
    verdict: "ask",
    hardDeny: false,
    riskLevel: "write",
    reason: `未收录工具 (${intent.name}) 默认需要确认`,
    patternKey: `tool:${intent.name}`,
  };
}
