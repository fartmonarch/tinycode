import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/loader.js";

describe("Step 3a: 配置加载与密钥防泄告警测试", () => {
  let tmpDir: string;
  let homeDir: string;
  let projectRoot: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-cfg-"));
    homeDir = path.join(tmpDir, "home");
    projectRoot = path.join(tmpDir, "project");
    fs.mkdirSync(path.join(homeDir, ".tinycode"), { recursive: true });
    fs.mkdirSync(path.join(projectRoot, ".tinycode"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. 无配置文件时应该返回安全的默认配置", () => {
    const res = loadConfig({ projectRoot, homeDir, env: {} });
    expect(res.config.maxOutputTokens).toBe(16384);
    expect(res.config.permissionMode).toBe("ask");
    expect(res.config.context.keepRecentMessages).toBe(12);
    expect(res.warnings).toHaveLength(0);
  });

  it("2. 应该按 默认 < 全局 < 项目 < 环境变量 的优先级合并配置", () => {
    fs.writeFileSync(
      path.join(homeDir, ".tinycode", "config.json"),
      JSON.stringify({ provider: "openai", model: "gpt-4o", maxOutputTokens: 8192 }),
    );
    fs.writeFileSync(
      path.join(projectRoot, ".tinycode", "config.json"),
      JSON.stringify({ model: "gpt-4.1", context: { keepRecentMessages: 6 } }),
    );

    const res = loadConfig({
      projectRoot,
      homeDir,
      env: {
        TINYCODE_MODEL: "mock",
        TINYCODE_PERMISSION_MODE: "auto",
      },
    });

    expect(res.config.provider).toBe("mock");
    expect(res.config.model).toBe("tinycode-mock");
    expect(res.config.permissionMode).toBe("auto");
    expect(res.config.maxOutputTokens).toBe(8192);
    expect(res.config.context.keepRecentMessages).toBe(6);
  });

  it("3. 配置文件里误写 apiKey 时必须发出安全告警，合法 Token 预算字段不误报", () => {
    fs.writeFileSync(
      path.join(projectRoot, ".tinycode", "config.json"),
      JSON.stringify({
        maxOutputTokens: 16384,
        apiKey: "sk-secret-do-not-commit",
      }),
    );

    const res = loadConfig({ projectRoot, homeDir, env: {} });
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toContain("apiKey");
    expect(res.warnings[0]).not.toContain("maxOutputTokens");
  });
});
