import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import {
  bootstrapHarness,
  toSessionId,
  type SessionAttachMode,
} from "../bootstrap.js";
import { parseModelFlag } from "../config/loader.js";
import type { AgentEvent } from "../core/types.js";
import type { PromptChoice } from "../permissions/manager.js";
import { formatCliHelp, parseCliArgs } from "./args.js";
import { handleSlashCommand } from "./commands.js";

function renderEventLine(event: AgentEvent): void {
  switch (event.type) {
    case "tool_started":
      console.log(`  ● ${event.toolName} ...`);
      break;
    case "tool_completed": {
      const icon = event.status === "success" ? "✓" : "✗";
      console.log(
        `    ${icon} ${event.toolName} (${event.durationMs}ms)`,
      );
      break;
    }
    case "usage_reported":
      console.log(
        `\n[用量] 工具调用: ${event.usage.toolCalls} 次 | 耗时: ${event.usage.durationMs}ms` +
          (event.usage.inputTokens !== undefined
            ? ` | Tokens: in=${event.usage.inputTokens}, out=${event.usage.outputTokens ?? 0}`
            : ""),
      );
      break;
    case "run_completed":
      console.log(`\n${event.result}`);
      break;
    case "run_failed":
      console.error(`\n[失败] (${event.error.code}): ${event.error.message}`);
      break;
    case "run_cancelled":
      console.log("\n[已取消]");
      break;
    default:
      break;
  }
}

export async function runCli(
  argv: readonly string[] = process.argv.slice(2),
): Promise<number> {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    console.log(formatCliHelp());
    return 0;
  }

  const projectRoot = process.cwd();
  const modelRef = parsed.model ? parseModelFlag(parsed.model) : undefined;
  const sessionMode: SessionAttachMode = parsed.sessionId
    ? { mode: "resume", sessionId: toSessionId(parsed.sessionId) }
    : parsed.continueSession
      ? { mode: "continue" }
      : { mode: "new" };

  // 单次无头 -p 模式：不创建交互界面，遇 ask 级别权限默认安全拒绝
  if (parsed.prompt !== undefined) {
    const harness = await bootstrapHarness({
      projectRoot,
      modelRef,
      permissionMode: parsed.permissionMode,
      sessionMode,
    });

    for (const warning of harness.configWarnings) {
      console.warn(`⚠ ${warning}`);
    }

    try {
      const result = await harness.runTurn(parsed.prompt, {
        onEvent: renderEventLine,
      });
      return result.terminalEvent.type === "run_completed" ? 0 : 1;
    } finally {
      harness.shutdown();
    }
  }

  // 交互式命令行模式
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const harness = await bootstrapHarness({
    projectRoot,
    modelRef,
    permissionMode: parsed.permissionMode,
    sessionMode,
    onPermissionPrompt: async (request) => {
      console.log(`\n🔐 需要权限确认: ${request.summary}`);
      console.log(`   原因: ${request.reason}`);
      const answer = (
        await rl.question("   选择 [y=允许一次 / a=本次会话总是允许 / n=拒绝]: ")
      )
        .trim()
        .toLowerCase();
      if (answer === "a" || answer === "always") {
        return "always_allow" satisfies PromptChoice;
      }
      if (answer === "y" || answer === "yes") {
        return "allow_once" satisfies PromptChoice;
      }
      return "deny" satisfies PromptChoice;
    },
  });

  console.log("┌──────────────────────────────────────────────────────────┐");
  console.log("│ TinyCode-H-Lab — 基于 Pi Runtime 的 Coding Agent         │");
  console.log("└──────────────────────────────────────────────────────────┘");
  console.log(
    `模型: ${harness.model.provider}/${harness.model.id}${harness.isMockModel ? " (离线 Mock 模式)" : ""}`,
  );
  console.log(`目录: ${harness.projectRoot}`);
  console.log(`会话: ${harness.attachedSession.id}${harness.attachedSession.isResumed ? " (已恢复)" : ""}`);
  if (harness.isMockModel) {
    console.log(
      "提示: 当前未检测到真实 API Key，已自动启用离线 Mock 模式。输入 /help 查看命令。",
    );
  }
  for (const warning of harness.configWarnings) {
    console.warn(`⚠ ${warning}`);
  }
  console.log("");

  try {
    for (;;) {
      let line: string;
      try {
        line = await rl.question("❯ ");
      } catch {
        break;
      }

      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }

      const slashRes = await handleSlashCommand(trimmed, harness);
      if (slashRes.handled) {
        if (slashRes.output) {
          console.log(slashRes.output);
        }
        if (slashRes.shouldExit) {
          break;
        }
        continue;
      }

      await harness.runTurn(trimmed, { onEvent: renderEventLine });
      console.log("");
    }
  } finally {
    harness.shutdown();
    rl.close();
  }

  return 0;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectEntry) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error("启动失败:", err instanceof Error ? err.message : err);
      process.exitCode = 1;
    },
  );
}
