import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverSkills } from "../src/skills/loader.js";
import { createLoadSkillTool, SkillRegistry } from "../src/skills/registry.js";
import { RegistryToolPort, ToolRegistry } from "../src/tools/registry.js";

describe("Step 4: 渐进式披露技能系统 (Skills) 测试", () => {
  let tmpDir: string;
  let dataHome: string;
  let projectRoot: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-skills-"));
    dataHome = path.join(tmpDir, "home");
    projectRoot = path.join(tmpDir, "project");
    fs.mkdirSync(path.join(dataHome, "skills", "code-review"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(projectRoot, ".tinycode", "skills", "code-review"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(projectRoot, ".tinycode", "skills", "deploy-check"), {
      recursive: true,
    });

    // 用户级旧版本
    fs.writeFileSync(
      path.join(dataHome, "skills", "code-review", "SKILL.md"),
      "---\nname: code-review\ndescription: 全局版代码审查\n---\n全局正文",
    );
    // 项目级覆盖同名技能
    fs.writeFileSync(
      path.join(projectRoot, ".tinycode", "skills", "code-review", "SKILL.md"),
      "---\nname: code-review\ndescription: 项目定制版代码审查\n---\n# 详细步骤\n1. 检查边界条件",
    );
    fs.writeFileSync(
      path.join(projectRoot, ".tinycode", "skills", "deploy-check", "SKILL.md"),
      "---\nname: deploy-check\ndescription: 发布前检查清单\n---\n运行 npm test",
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. 渐进式披露：系统提示词只放名称与简介，不包含长篇正文", () => {
    const skills = discoverSkills({ projectRoot, dataHome });
    const registry = new SkillRegistry(skills);

    const summary = registry.formatPromptSummary();
    expect(summary).toContain("code-review: 项目定制版代码审查");
    expect(summary).toContain("deploy-check: 发布前检查清单");
    // 绝不能提前把正文塞进提示词
    expect(summary).not.toContain("检查边界条件");
    expect(summary).not.toContain("全局版代码审查");
  });

  it("2. 按需加载：通过 load_skill 工具读取完整指南正文", async () => {
    const skills = discoverSkills({ projectRoot, dataHome });
    const skillRegistry = new SkillRegistry(skills);

    const tools = new ToolRegistry();
    tools.register(createLoadSkillTool(skillRegistry));
    const port = new RegistryToolPort(tools);
    const signal = new AbortController().signal;

    const okRes = await port.execute(
      { name: "load_skill", arguments: { name: "code-review" } },
      signal,
    );
    expect(okRes.status).toBe("success");
    expect(okRes.output).toContain("# 详细步骤");
    expect(okRes.output).toContain("1. 检查边界条件");

    const missRes = await port.execute(
      { name: "load_skill", arguments: { name: "unknown-skill" } },
      signal,
    );
    expect(missRes.status).toBe("error");
    expect(missRes.output).toContain("未找到技能");
  });
});
