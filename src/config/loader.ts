import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  findSuspiciousSecretFields,
  TinyCodeConfigSchema,
  type TinyCodeConfig,
} from "./schema.js";

export interface LoadConfigOptions {
  readonly projectRoot: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
}

export interface LoadedConfigResult {
  readonly config: TinyCodeConfig;
  readonly warnings: readonly string[];
  readonly loadedFiles: readonly string[];
}

export function resolveDataHome(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string {
  const override = env.TINYCODE_HOME?.trim();
  if (override && override.length > 0) {
    return path.resolve(override);
  }
  return path.join(homeDir, ".tinycode");
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  const rawText = fs.readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(rawText);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`配置文件必须是 JSON 对象: ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

function mergeConfigObjects(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, val] of Object.entries(override)) {
    if (
      typeof val === "object" &&
      val !== null &&
      !Array.isArray(val) &&
      typeof merged[key] === "object" &&
      merged[key] !== null &&
      !Array.isArray(merged[key])
    ) {
      merged[key] = mergeConfigObjects(
        merged[key] as Record<string, unknown>,
        val as Record<string, unknown>,
      );
    } else if (val !== undefined) {
      merged[key] = val;
    }
  }
  return merged;
}

export function parseModelFlag(raw: string): {
  readonly provider?: string;
  readonly model?: string;
} {
  const trimmed = raw.trim();
  if (trimmed === "mock") {
    return { provider: "mock", model: "tinycode-mock" };
  }
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx > 0) {
    return {
      provider: trimmed.slice(0, slashIdx),
      model: trimmed.slice(slashIdx + 1),
    };
  }
  return { model: trimmed };
}

/**
 * 三级配置加载与安全校验：
 * 默认值 < 全局 (~/.tinycode/config.json) < 项目 (.tinycode/config.json) < 环境变量
 */
export function loadConfig(options: LoadConfigOptions): LoadedConfigResult {
  const env = options.env ?? process.env;
  const dataHome = resolveDataHome(env, options.homeDir);

  const globalConfigPath = path.join(dataHome, "config.json");
  const projectConfigPath = path.join(
    options.projectRoot,
    ".tinycode",
    "config.json",
  );

  const warnings: string[] = [];
  const loadedFiles: string[] = [];
  let rawMerged: Record<string, unknown> = {};

  for (const filePath of [globalConfigPath, projectConfigPath]) {
    const obj = readJsonObject(filePath);
    if (!obj) {
      continue;
    }
    loadedFiles.push(filePath);
    const secretFields = findSuspiciousSecretFields(obj);
    if (secretFields.length > 0) {
      warnings.push(
        `安全警告：在 ${filePath} 中发现疑似密钥字段 (${secretFields.join(", ")})。API Key 应仅通过环境变量提供，切勿提交到配置文件！`,
      );
    }
    rawMerged = mergeConfigObjects(rawMerged, obj);
  }

  const envModel = env.TINYCODE_MODEL?.trim();
  if (envModel) {
    const parsedModel = parseModelFlag(envModel);
    if (parsedModel.provider !== undefined) {
      rawMerged.provider = parsedModel.provider;
    }
    if (parsedModel.model !== undefined) {
      rawMerged.model = parsedModel.model;
    }
  }

  const envPerm = env.TINYCODE_PERMISSION_MODE?.trim();
  if (envPerm === "ask" || envPerm === "auto") {
    rawMerged.permissionMode = envPerm;
  }

  const config = TinyCodeConfigSchema.parse(rawMerged);
  return {
    config,
    warnings,
    loadedFiles,
  };
}
