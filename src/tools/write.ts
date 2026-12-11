import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { computeLineDiff } from "./diff.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { defineBuiltinTool, type RegisteredTool } from "./registry.js";

const WriteParamsSchema = z.object({
  path: z.string().min(1, "文件路径不能为空"),
  content: z.string(),
});

export function createWriteTool(projectRoot: string): RegisteredTool {
  return defineBuiltinTool({
    name: "write",
    label: "写入文件",
    description: "创建或覆盖写入项目内的文件，自动创建缺失的父目录",
    readOnly: false,
    schema: WriteParamsSchema,
    async execute(params, signal) {
      signal.throwIfAborted();
      const targetPath = resolveWorkspacePath(projectRoot, params.path);
      const shown = displayPath(projectRoot, targetPath);

      let existed = false;
      let previousContent = "";
      try {
        const stat = fs.statSync(targetPath);
        if (stat.isDirectory()) {
          throw new Error(`目标路径是一个目录，无法写入文件: ${shown}`);
        }
        existed = true;
        previousContent = fs.readFileSync(targetPath, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw err;
        }
      }

      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, params.content, "utf8");

      const diff = computeLineDiff(shown, previousContent, params.content);
      const action = existed ? "已覆盖写入" : "已新建文件";

      return {
        output: `${action}: ${shown} (+${diff.added} -${diff.removed})`,
        details: {
          path: shown,
          existed,
          added: diff.added,
          removed: diff.removed,
        },
      };
    },
  });
}
