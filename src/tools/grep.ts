import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { resolveWorkspacePath } from "./paths.js";
import { defineBuiltinTool, type RegisteredTool } from "./registry.js";
import { globToRegExp, walkWorkspaceFiles } from "./walk.js";

const GrepParamsSchema = z.object({
  pattern: z.string().min(1, "搜索正则不能为空"),
  path: z.string().optional(),
  include: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export function createGrepTool(projectRoot: string): RegisteredTool {
  return defineBuiltinTool({
    name: "grep",
    label: "搜索内容",
    description: "在项目文本文件中用正则表达式搜索匹配行，支持 include 过滤文件类型",
    readOnly: true,
    schema: GrepParamsSchema,
    async execute(params, signal) {
      signal.throwIfAborted();
      const startDir = resolveWorkspacePath(projectRoot, params.path);

      let regex: RegExp;
      try {
        regex = new RegExp(params.pattern);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`无效的正则表达式 "${params.pattern}": ${msg}`);
      }

      const includeRegex = params.include ? globToRegExp(params.include) : null;
      const limit = params.limit ?? 100;
      const allFiles = walkWorkspaceFiles({ projectRoot, startDir, signal });

      const hits: string[] = [];
      let totalMatches = 0;

      for (const relFile of allFiles) {
        signal.throwIfAborted();
        if (includeRegex && !includeRegex.test(relFile)) {
          continue;
        }

        const absFile = path.resolve(projectRoot, relFile);
        let raw: Buffer;
        try {
          const stat = fs.statSync(absFile);
          // 跳过大于 1MB 的超大文件
          if (stat.size > 1_048_576) {
            continue;
          }
          raw = fs.readFileSync(absFile);
        } catch {
          continue;
        }

        // 跳过含 NUL 字节的二进制文件
        if (raw.includes(0)) {
          continue;
        }

        const lines = raw.toString("utf8").split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx += 1) {
          const line = lines[idx];
          if (line !== undefined && regex.test(line)) {
            totalMatches += 1;
            if (hits.length < limit) {
              hits.push(`${relFile}:${idx + 1}: ${line.trimEnd()}`);
            }
          }
        }
      }

      const truncated = totalMatches > limit;
      const output =
        hits.length > 0
          ? hits.join("\n") +
            (truncated ? `\n... (共 ${totalMatches} 处匹配，仅显示前 ${limit} 处)` : "")
          : `未找到匹配 "${params.pattern}" 的内容`;

      return {
        output,
        details: {
          pattern: params.pattern,
          totalMatches,
          truncated,
        },
      };
    },
  });
}
