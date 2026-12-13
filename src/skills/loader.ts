import fs from "node:fs";
import path from "node:path";

export interface SkillDefinition {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly filePath: string;
  readonly source: "user" | "project";
}

function parseSkillMarkdown(
  raw: string,
  fallbackName: string,
  filePath: string,
  source: "user" | "project",
): SkillDefinition {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) {
    return {
      name: fallbackName,
      description: `${fallbackName} skill`,
      body: raw.trim(),
      filePath,
      source,
    };
  }

  const frontmatter = match[1] ?? "";
  const body = (match[2] ?? "").trim();
  let name = fallbackName;
  let description = "";

  for (const line of frontmatter.split(/\r?\n/)) {
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }
    const key = line.slice(0, colonIdx).trim();
    const val = line
      .slice(colonIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key === "name" && val.length > 0) {
      name = val;
    } else if (key === "description" && val.length > 0) {
      description = val;
    }
  }

  return {
    name,
    description: description || `${name} skill`,
    body,
    filePath,
    source,
  };
}

function scanSkillDir(
  skillsDir: string,
  source: "user" | "project",
): SkillDefinition[] {
  if (!fs.existsSync(skillsDir)) {
    return [];
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const found: SkillDefinition[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const skillFile = path.join(skillsDir, entry.name, "SKILL.md");
    if (!fs.existsSync(skillFile)) {
      continue;
    }
    try {
      const content = fs.readFileSync(skillFile, "utf8");
      found.push(parseSkillMarkdown(content, entry.name, skillFile, source));
    } catch {
      // 跳过读取失败的技能文件，不阻断启动
    }
  }
  return found;
}

/**
 * 发现用户级 (~/.tinycode/skills) 与项目级 (.tinycode/skills) 的技能，
 * 项目级同名技能优先覆盖用户级。
 */
export function discoverSkills(options: {
  readonly projectRoot: string;
  readonly dataHome?: string;
}): SkillDefinition[] {
  const byName = new Map<string, SkillDefinition>();

  if (options.dataHome) {
    const userDir = path.join(options.dataHome, "skills");
    for (const skill of scanSkillDir(userDir, "user")) {
      byName.set(skill.name, skill);
    }
  }

  const projectDir = path.join(options.projectRoot, ".tinycode", "skills");
  for (const skill of scanSkillDir(projectDir, "project")) {
    byName.set(skill.name, skill);
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
