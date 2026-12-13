import fs from "node:fs";
import path from "node:path";
import type { SkillRegistry } from "../skills/registry.js";
import type { ToolRegistry } from "../tools/registry.js";

const MEMORY_FILES = ["TINY.md", "AGENTS.md", "CLAUDE.md"] as const;

export function loadProjectMemory(projectRoot: string): {
  readonly fileName?: string;
  readonly content?: string;
} {
  for (const fileName of MEMORY_FILES) {
    const fullPath = path.join(projectRoot, fileName);
    if (fs.existsSync(fullPath)) {
      try {
        const content = fs.readFileSync(fullPath, "utf8").trim();
        if (content.length > 0) {
          return { fileName, content };
        }
      } catch {
        // 忽略无法读取的记忆文件
      }
    }
  }
  return {};
}

export function buildSystemPrompt(options: {
  readonly projectRoot: string;
  readonly tools: ToolRegistry;
  readonly skills: SkillRegistry;
}): string {
  const toolLines = options.tools
    .list()
    .map((t) => `- ${t.name}: ${t.description}`)
    .join("\n");

  const skillSummary = options.skills.formatPromptSummary();
  const memory = loadProjectMemory(options.projectRoot);

  const sections: string[] = [
    [
      "You are TinyCode, a minimal coding agent running inside the user's project workspace.",
      `Workspace root: ${options.projectRoot}`,
      "Rules:",
      "- Inspect relevant files before editing; prefer exact edits via `edit` over full rewrites.",
      "- Never fabricate command outputs or file contents you did not observe.",
      "- Keep responses concise and grounded in observed tool results.",
    ].join("\n"),
    `Available tools:\n${toolLines}`,
  ];

  if (skillSummary.length > 0) {
    sections.push(skillSummary);
  }

  if (memory.fileName && memory.content) {
    sections.push(
      `Project memory (${memory.fileName}):\n${memory.content}`,
    );
  }

  return sections.join("\n\n");
}
