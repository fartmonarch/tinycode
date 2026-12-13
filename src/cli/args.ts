import type { PermissionMode } from "../permissions/manager.js";

export interface ParsedCliArgs {
  readonly prompt?: string;
  readonly model?: string;
  readonly permissionMode?: PermissionMode;
  readonly continueSession: boolean;
  readonly sessionId?: string;
  readonly help: boolean;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let prompt: string | undefined;
  let model: string | undefined;
  let permissionMode: PermissionMode | undefined;
  let continueSession = false;
  let sessionId: string | undefined;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) {
      continue;
    }

    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }

    if (arg === "-c" || arg === "--continue") {
      continueSession = true;
      continue;
    }

    if (arg === "-p" || arg === "--prompt") {
      const next = argv[i + 1];
      if (next !== undefined) {
        prompt = next;
        i += 1;
      }
      continue;
    }

    if (arg === "--model") {
      const next = argv[i + 1];
      if (next !== undefined) {
        model = next;
        i += 1;
      }
      continue;
    }

    if (arg === "--permission-mode") {
      const next = argv[i + 1];
      if (next === "ask" || next === "auto") {
        permissionMode = next;
        i += 1;
      } else {
        throw new Error(
          `无效的 --permission-mode 参数: "${next ?? ""}"，仅支持 ask 或 auto`,
        );
      }
      continue;
    }

    if (arg === "--session") {
      const next = argv[i + 1];
      if (next !== undefined) {
        sessionId = next;
        i += 1;
      }
      continue;
    }
  }

  return {
    ...(prompt !== undefined ? { prompt } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    continueSession,
    ...(sessionId !== undefined ? { sessionId } : {}),
    help,
  };
}

export function formatCliHelp(): string {
  return [
    "TinyCode-H-Lab — 基于 Pi Runtime 的教学型 Coding Agent",
    "",
    "用法:",
    "  npm run dev -- [选项]",
    "",
    "选项:",
    "  -p, --prompt <text>           单次无头模式执行指令并退出",
    "  --model <provider/id | mock>  指定模型或使用离线 mock 模型",
    "  --permission-mode <ask|auto>  权限模式（默认 ask；-p 无头模式默认拒绝写操作）",
    "  -c, --continue                恢复当前目录最近一次历史会话",
    "  --session <id>                按指定会话 ID 恢复",
    "  -h, --help                    显示此帮助信息",
  ].join("\n");
}
