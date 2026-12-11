import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { defineBuiltinTool, type RegisteredTool } from "./registry.js";

const LsParamsSchema = z.object({
  path: z.string().optional(),
});

export function createLsTool(projectRoot: string): RegisteredTool {
  return defineBuiltinTool({
    name: "ls",
    label: "列出目录",
    description: "列出项目内指定目录的子目录与文件（目录排在前面，附带文件大小）",
    readOnly: true,
    schema: LsParamsSchema,
    async execute(params, signal) {
      signal.throwIfAborted();
      const targetDir = resolveWorkspacePath(projectRoot, params.path);
      const shown = displayPath(projectRoot, targetDir);

      let stat: fs.Stats;
      try {
        stat = fs.statSync(targetDir);
      } catch {
        throw new Error(`目录不存在: ${shown}`);
      }

      if (!stat.isDirectory()) {
        throw new Error(`目标不是目录: ${shown}`);
      }

      const entries = fs.readdirSync(targetDir, { withFileTypes: true });
      const dirs: string[] = [];
      const files: string[] = [];

      for (const entry of entries) {
        if (entry.isDirectory()) {
          dirs.push(`${entry.name}/`);
        } else {
          let size = 0;
          try {
            size = fs.statSync(path.join(targetDir, entry.name)).size;
          } catch {
            // 忽略读取大小失败的条目
          }
          files.push(`${entry.name} (${size} B)`);
        }
      }

      dirs.sort();
      files.sort();
      const lines = [...dirs, ...files];

      return {
        output: lines.length > 0 ? lines.join("\n") : "(空目录)",
        details: {
          path: shown,
          dirCount: dirs.length,
          fileCount: files.length,
        },
      };
    },
  });
}
