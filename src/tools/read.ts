import fs from "node:fs";
import { z } from "zod";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { defineBuiltinTool, type RegisteredTool } from "./registry.js";

const ReadParamsSchema = z.object({
  path: z.string().min(1, "文件路径不能为空"),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
});

function isProbablyBinary(buffer: Buffer): boolean {
  const sampleLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

export function createReadTool(projectRoot: string): RegisteredTool {
  return defineBuiltinTool({
    name: "read",
    label: "读取文件",
    description: "按行读取项目内的文本文件，支持 offset 起始行与 limit 行数窗口",
    readOnly: true,
    schema: ReadParamsSchema,
    async execute(params, signal) {
      signal.throwIfAborted();
      const targetPath = resolveWorkspacePath(projectRoot, params.path);
      const shown = displayPath(projectRoot, targetPath);

      let stat: fs.Stats;
      try {
        stat = fs.statSync(targetPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          throw new Error(`文件不存在: ${shown}`);
        }
        throw err;
      }

      if (stat.isDirectory()) {
        throw new Error(`目标是一个目录，请改用 ls 工具查看: ${shown}`);
      }

      const rawBuffer = fs.readFileSync(targetPath);
      if (isProbablyBinary(rawBuffer)) {
        throw new Error(`检测到二进制文件，不支持文本读取: ${shown}`);
      }

      const text = rawBuffer.toString("utf8");
      const allLines = text.split(/\r?\n/);
      const totalLines = allLines.length;
      const offset = params.offset ?? 1;
      const limit = params.limit ?? 200;

      if (offset > totalLines) {
        return {
          output: `文件 ${shown} 共有 ${totalLines} 行，请求起始行 ${offset} 超出范围。`,
          details: { path: shown, totalLines, offset, returnedLines: 0 },
        };
      }

      const startIdx = offset - 1;
      const endIdx = Math.min(startIdx + limit, totalLines);
      const slice = allLines.slice(startIdx, endIdx);
      const width = String(endIdx).length;
      const numbered = slice
        .map((line, i) => `${String(offset + i).padStart(width, " ")} | ${line}`)
        .join("\n");

      const footer =
        endIdx < totalLines
          ? `\n... (共 ${totalLines} 行，当前显示 ${offset}-${endIdx} 行，可传 offset=${endIdx + 1} 继续读取)`
          : "";

      return {
        output: `${numbered}${footer}`,
        details: {
          path: shown,
          totalLines,
          offset,
          returnedLines: slice.length,
        },
      };
    },
  });
}
