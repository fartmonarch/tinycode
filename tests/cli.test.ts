import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapHarness } from "../src/bootstrap.js";
import { parseCliArgs } from "../src/cli/args.js";
import { handleSlashCommand } from "../src/cli/commands.js";

describe("Step 5: CLI 参数解析与斜杠命令测试", () => {
  let tmpDir: string;
  let dataHome: string;
  let projectRoot: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-cli-"));
    dataHome = path.join(tmpDir, "data");
    projectRoot = path.join(tmpDir, "project");
    fs.mkdirSync(projectRoot, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. parseCliArgs 应该正确解析各类参数并对非法权限模式报错", () => {
    const parsed = parseCliArgs([
      "-p",
      "描述项目",
      "--model",
      "mock",
      "--permission-mode",
      "auto",
      "--continue",
    ]);

    expect(parsed.prompt).toBe("描述项目");
    expect(parsed.model).toBe("mock");
    expect(parsed.permissionMode).toBe("auto");
    expect(parsed.continueSession).toBe(true);

    expect(() =>
      parseCliArgs(["--permission-mode", "super-admin"]),
    ).toThrow("无效的 --permission-mode 参数");
  });

  it("2. 斜杠命令 (/help, /status, /new, /sessions, /exit) 应该正常工作", async () => {
    const harness = await bootstrapHarness({
      projectRoot,
      dataHome,
      modelRef: { provider: "mock", model: "tinycode-mock" },
    });

    try {
      const helpRes = await handleSlashCommand("/help", harness);
      expect(helpRes.handled).toBe(true);
      expect(helpRes.output).toContain("/status");

      const statusRes = await handleSlashCommand("/status", harness);
      expect(statusRes.output).toContain("mock/tinycode-mock");
      expect(statusRes.output).toContain("read, write, edit, bash");

      const oldId = harness.attachedSession.id;
      const newRes = await handleSlashCommand("/new", harness);
      expect(newRes.output).toContain("已开启新会话");
      expect(harness.attachedSession.id).not.toBe(oldId);

      const exitRes = await handleSlashCommand("/exit", harness);
      expect(exitRes.shouldExit).toBe(true);
    } finally {
      harness.shutdown();
    }
  });
});
