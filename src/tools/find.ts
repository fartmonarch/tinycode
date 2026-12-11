import { z } from "zod";
import { resolveWorkspacePath } from "./paths.js";
import { defineBuiltinTool, type RegisteredTool } from "./registry.js";
import { globToRegExp, walkWorkspaceFiles } from "./walk.js";

const FindParamsSchema = z.object({
  pattern: z.string().min(1, "通配符模式不能为空"),
  path: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export function createFindTool(projectRoot: string): RegisteredTool {
  return defineBuiltinTool({
    name: "find",
    label: "查找文件",
    description: "按 glob 通配符（如 **/*.ts）在项目内查找文件路径",
    readOnly: true,
    schema: FindParamsSchema,
    async execute(params, signal) {
      signal.throwIfAborted();
      const startDir = resolveWorkspacePath(projectRoot, params.path);
      const matcher = globToRegExp(params.pattern);
      const limit = params.limit ?? 200;

      const allFiles = walkWorkspaceFiles({
        projectRoot,
        startDir,
        signal,
      });

      const matched = allFiles.filter((file) => matcher.test(file));
      const truncated = matched.length > limit;
      const shown = matched.slice(0, limit);

      const output =
        shown.length > 0
          ? shown.join("\n") +
            (truncated ? `\n... (共匹配 ${matched.length} 个，已截断至前 ${limit} 个)` : "")
          : `未找到匹配 "${params.pattern}" 的文件`;

      return {
        output,
        details: {
          pattern: params.pattern,
          totalMatched: matched.length,
          truncated,
        },
      };
    },
  });
}
