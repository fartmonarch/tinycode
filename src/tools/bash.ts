import { spawn } from "node:child_process";
import { z } from "zod";
import { defineBuiltinTool, type RegisteredTool } from "./registry.js";

const MAX_BASH_OUTPUT_CHARS = 100_000;
const DEFAULT_BASH_TIMEOUT_MS = 30_000;

const BashParamsSchema = z.object({
  command: z.string().min(1, "Shell 命令不能为空"),
  timeoutMs: z.number().int().min(100).max(300_000).optional(),
});

function capOutput(raw: string, maxChars: number): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (raw.length <= maxChars) {
    return { text: raw, truncated: false };
  }
  const half = Math.floor(maxChars / 2);
  const head = raw.slice(0, half);
  const tail = raw.slice(raw.length - half);
  const omitted = raw.length - head.length - tail.length;
  return {
    text: `${head}\n... [已省略 ${omitted} 个字符] ...\n${tail}`,
    truncated: true,
  };
}

export function createBashTool(projectRoot: string): RegisteredTool {
  return defineBuiltinTool({
    name: "bash",
    label: "执行命令",
    description: "在项目根目录执行终端命令（支持超时中止与输出封顶，非 0 退出码会附带输出返回）",
    readOnly: false,
    schema: BashParamsSchema,
    execute(params, signal) {
      signal.throwIfAborted();
      const timeoutMs = params.timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS;

      return new Promise((resolve, reject) => {
        const startedAt = Date.now();
        const child = spawn(params.command, {
          cwd: projectRoot,
          shell: true,
          stdio: ["ignore", "pipe", "pipe"],
        });

        let combined = "";
        let timedOut = false;
        let settled = false;

        const appendChunk = (chunk: Buffer | string): void => {
          combined += typeof chunk === "string" ? chunk : chunk.toString("utf8");
        };

        child.stdout?.on("data", appendChunk);
        child.stderr?.on("data", appendChunk);

        const cleanup = (): void => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
        };

        const killChild = (): void => {
          try {
            child.kill();
          } catch {
            // 忽略进程已退出的情况
          }
        };

        const onAbort = (): void => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          killChild();
          const abortErr = new Error("命令执行已被取消");
          abortErr.name = "AbortError";
          reject(abortErr);
        };

        signal.addEventListener("abort", onAbort, { once: true });

        const timer = setTimeout(() => {
          timedOut = true;
          killChild();
        }, timeoutMs);

        child.on("error", (err) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(err);
        });

        child.on("close", (code, closeSignal) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();

          const durationMs = Date.now() - startedAt;
          const exitCode = code ?? (timedOut ? 124 : 1);
          const capped = capOutput(combined.trimEnd(), MAX_BASH_OUTPUT_CHARS);

          const header = timedOut
            ? `命令超时 (>${timeoutMs}ms)，退出码 ${exitCode}`
            : `exit ${exitCode} (${durationMs}ms)`;

          const body = capped.text.length > 0 ? `\n${capped.text}` : "\n(无输出)";

          resolve({
            output: `${header}${body}`,
            details: {
              command: params.command,
              exitCode,
              signal: closeSignal ?? undefined,
              timedOut,
              truncated: capped.truncated,
              durationMs,
            },
          });
        });
      });
    },
  });
}
