import fs from "node:fs";
import { z } from "zod";
import { computeLineDiff } from "./diff.js";
import { displayPath, resolveWorkspacePath } from "./paths.js";
import { defineBuiltinTool, type RegisteredTool } from "./registry.js";

const EditParamsSchema = z.object({
  path: z.string().min(1, "文件路径不能为空"),
  oldText: z.string().min(1, "待替换的旧文本不能为空"),
  newText: z.string(),
  replaceAll: z.boolean().optional(),
});

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) {
      return count;
    }
    count += 1;
    pos = idx + needle.length;
  }
}

export function createEditTool(projectRoot: string): RegisteredTool {
  return defineBuiltinTool({
    name: "edit",
    label: "编辑文件",
    description: "精确匹配并替换项目文件内的文本片段，返回统一 Diff 预览",
    readOnly: false,
    schema: EditParamsSchema,
    async execute(params, signal) {
      signal.throwIfAborted();
      const targetPath = resolveWorkspacePath(projectRoot, params.path);
      const shown = displayPath(projectRoot, targetPath);

      let content: string;
      try {
        const stat = fs.statSync(targetPath);
        if (stat.isDirectory()) {
          throw new Error(`目标是目录而非文件: ${shown}`);
        }
        content = fs.readFileSync(targetPath, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error(`文件不存在，无法编辑: ${shown}`);
        }
        throw err;
      }

      const matches = countOccurrences(content, params.oldText);
      if (matches === 0) {
        throw new Error(
          `未在 ${shown} 中找到匹配的 oldText，请先用 read 确认精确文本后再试`,
        );
      }
      if (matches > 1 && !params.replaceAll) {
        throw new Error(
          `在 ${shown} 中找到 ${matches} 处匹配，请提供更长上下文以唯一定位，或设置 replaceAll=true`,
        );
      }

      const updated = params.replaceAll
        ? content.split(params.oldText).join(params.newText)
        : content.replace(params.oldText, () => params.newText);

      fs.writeFileSync(targetPath, updated, "utf8");
      const diff = computeLineDiff(shown, content, updated);

      return {
        output: `已编辑 ${shown} (+${diff.added} -${diff.removed})\n${diff.unifiedDiff}`,
        details: {
          path: shown,
          matches,
          added: diff.added,
          removed: diff.removed,
          unifiedDiff: diff.unifiedDiff,
        },
      };
    },
  });
}
