export type BashRiskLevel = "safe" | "write" | "destructive";

export interface BashClassification {
  readonly risk: BashRiskLevel;
  readonly hardDeny: boolean;
  readonly reason: string;
  readonly segments: readonly string[];
}

interface HardDenyPattern {
  readonly pattern: RegExp;
  readonly reason: string;
}

/**
 * 灾难级硬拒绝正则表（第一层不可逾越防线）：
 * 即使在 auto 自动模式或用户已记住模式的情况下也绝不放行。
 */
export const HARD_DENY_BASH: readonly HardDenyPattern[] = [
  {
    pattern: /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)*(?:\/|~|\$HOME|\*)\s*(?:$|[;&|])/i,
    reason: "禁止对根目录、家目录或通配符执行破坏性删除 (rm -rf / | ~ | *)",
  },
  {
    pattern: /\b(?:mkfs(?:\.[a-z0-9]+)?|fdisk|parted)\b/i,
    reason: "禁止执行磁盘格式化或分区命令",
  },
  {
    pattern: /\bdd\b.*\bof=\/dev\/(?:sd|nvme|hd|vd)/i,
    reason: "禁止向原始块设备写入数据",
  },
  {
    pattern: /\b(?:format|diskpart)\b/i,
    reason: "禁止执行高危磁盘擦除命令",
  },
  {
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: "禁止执行 Fork 炸弹",
  },
  {
    pattern: /\b(?:curl|wget)\b[^|;\n]*\|\s*(?:sh|bash|zsh|pwsh|powershell)\b/i,
    reason: "禁止通过管道直接下载并执行远程脚本 (curl/wget | sh)",
  },
];

const SAFE_EXACT_OR_PREFIXES: readonly RegExp[] = [
  /^(?:ls|dir|pwd|whoami|date|echo|cat|head|tail|wc|sort|uniq|which|where)\b/i,
  /^git\s+(?:status|log|diff|branch|show|rev-parse)\b/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|typecheck|lint|build))\b/i,
  /^(?:npx\s+)?(?:vitest|tsc|eslint)\b/i,
  /^node\s+(?:-v|--version|-e\s)/i,
];

const DESTRUCTIVE_PATTERNS: readonly RegExp[] = [
  /\brm\s+-[a-zA-Z]*[rf]/i,
  /\bdel\s+\/[sq]/i,
  /\brmdir\s+\/s/i,
  /\bgit\s+(?:reset\s+--hard|clean\s+-[a-zA-Z]*f|push\s+(?:-f|--force))\b/i,
  /\bsudo\b/i,
  /\bchmod\s+-R\s+777\b/i,
  /\b(?:killall|taskkill\s+\/f)\b/i,
];

const WRITE_PATTERNS: readonly RegExp[] = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|remove|uninstall|update)\b/i,
  /\b(?:mkdir|touch|cp|mv|ren|move|copy)\b/i,
  /\bgit\s+(?:add|commit|checkout|switch|merge|rebase|pull|push)\b/i,
  /(?:^|[^>])>{1,2}[^>]/,
];

/**
 * 按 && / || / ; / | / 换行切分复合命令，保留引号内的内容不被误切。
 */
export function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (!ch) {
      continue;
    }

    if (quote !== null) {
      if (ch === quote && command[i - 1] !== "\\") {
        quote = null;
      }
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    const next = command[i + 1];
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (current.trim().length > 0) {
        segments.push(current.trim());
      }
      current = "";
      i += 1;
      continue;
    }

    if (ch === ";" || ch === "|" || ch === "\n") {
      if (current.trim().length > 0) {
        segments.push(current.trim());
      }
      current = "";
      continue;
    }

    current += ch;
  }

  if (current.trim().length > 0) {
    segments.push(current.trim());
  }

  return segments;
}

function classifySingleSegment(segment: string): {
  readonly risk: BashRiskLevel;
  readonly reason: string;
} {
  for (const pat of DESTRUCTIVE_PATTERNS) {
    if (pat.test(segment)) {
      return { risk: "destructive", reason: `命中破坏性命令规则: ${segment}` };
    }
  }

  for (const pat of WRITE_PATTERNS) {
    if (pat.test(segment)) {
      return { risk: "write", reason: `命中写入/变更命令规则: ${segment}` };
    }
  }

  for (const pat of SAFE_EXACT_OR_PREFIXES) {
    if (pat.test(segment)) {
      return { risk: "safe", reason: `只读/安全命令: ${segment}` };
    }
  }

  // 未知命令按 write 保守处理，需要人工确认
  return { risk: "write", reason: `未收录命令，保守归类为写入操作: ${segment}` };
}

const RISK_RANK: Record<BashRiskLevel, number> = {
  safe: 0,
  write: 1,
  destructive: 2,
};

export function classifyBashCommand(command: string): BashClassification {
  for (const rule of HARD_DENY_BASH) {
    if (rule.pattern.test(command)) {
      return {
        risk: "destructive",
        hardDeny: true,
        reason: rule.reason,
        segments: [command.trim()],
      };
    }
  }

  const segments = splitShellSegments(command);
  if (segments.length === 0) {
    return {
      risk: "write",
      hardDeny: false,
      reason: "空命令",
      segments: [],
    };
  }

  let highestRisk: BashRiskLevel = "safe";
  let highestReason = "只读安全命令";

  for (const seg of segments) {
    const res = classifySingleSegment(seg);
    if (RISK_RANK[res.risk] > RISK_RANK[highestRisk]) {
      highestRisk = res.risk;
      highestReason = res.reason;
    }
  }

  return {
    risk: highestRisk,
    hardDeny: false,
    reason: highestReason,
    segments,
  };
}
