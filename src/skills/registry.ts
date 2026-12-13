import { z } from "zod";
import { defineBuiltinTool, type RegisteredTool } from "../tools/registry.js";
import type { SkillDefinition } from "./loader.js";

export class SkillRegistry {
  private readonly skills = new Map<string, SkillDefinition>();

  public constructor(initial: readonly SkillDefinition[] = []) {
    for (const skill of initial) {
      this.skills.set(skill.name, skill);
    }
  }

  public get(name: string): SkillDefinition | undefined {
    return this.skills.get(name);
  }

  public list(): readonly SkillDefinition[] {
    return [...this.skills.values()];
  }

  /**
   * 渐进式披露摘要：只输出技能名称与一句话简介，正文绝不提前塞入系统提示词。
   */
  public formatPromptSummary(): string {
    const all = this.list();
    if (all.length === 0) {
      return "";
    }
    const lines = all.map((s) => `- ${s.name}: ${s.description}`);
    return [
      "Available skills (call `load_skill` when a task matches):",
      ...lines,
    ].join("\n");
  }
}

const LoadSkillSchema = z.object({
  name: z.string().min(1, "技能名称不能为空"),
});

export function createLoadSkillTool(registry: SkillRegistry): RegisteredTool {
  return defineBuiltinTool({
    name: "load_skill",
    label: "加载技能指南",
    description: "按名称按需读取指定技能的完整操作指南（SKILL.md 正文）",
    readOnly: true,
    schema: LoadSkillSchema,
    async execute(params) {
      const skill = registry.get(params.name);
      if (!skill) {
        const available = registry
          .list()
          .map((s) => s.name)
          .join(", ");
        throw new Error(
          `未找到技能 "${params.name}"。当前可用技能: ${available || "(无)"}`,
        );
      }
      return {
        output: `# Skill: ${skill.name}\n\n${skill.body}`,
        details: {
          name: skill.name,
          source: skill.source,
          filePath: skill.filePath,
        },
      };
    },
  });
}
