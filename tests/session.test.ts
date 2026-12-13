import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/session/manager.js";
import { getSessionFilePath } from "../src/session/storage.js";

describe("Step 3b: JSONL 追加式会话存档与断点续聊测试", () => {
  let tmpDir: string;
  let dataHome: string;
  let projectA: string;
  let projectB: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-sess-"));
    dataHome = path.join(tmpDir, "data");
    projectA = path.join(tmpDir, "project-a");
    projectB = path.join(tmpDir, "project-b");
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. 应该实时追加写入 JSONL，并在首条提问时自动写入标题", () => {
    const mgr = new SessionManager({
      dataHome,
      cwd: projectA,
      model: "mock/tinycode-mock",
    });
    const session = mgr.startNew();

    mgr.recordMessage({
      role: "user",
      content: "帮我修复登录模块报错",
      timestamp: 1000,
    });
    mgr.recordMessage({
      role: "assistant",
      decision: { kind: "respond", content: "好的，我来看看。" },
      timestamp: 1001,
    });

    const resumed = mgr.attachById(session.id);
    expect(resumed).toBeDefined();
    expect(resumed?.header.title).toBe("帮我修复登录模块报错");
    expect(resumed?.messages).toHaveLength(2);
  });

  it("2. 崩溃安全：断电导致最后一行 JSON 残缺时，恢复时跳过坏行而不丢历史", () => {
    const mgr = new SessionManager({ dataHome, cwd: projectA });
    const session = mgr.startNew();
    mgr.recordMessage({
      role: "user",
      content: "第一条完整消息",
      timestamp: 2000,
    });

    // 模拟突然断电，在文件末尾留下写了一半的残缺 JSON
    const filePath = getSessionFilePath(dataHome, session.id);
    fs.appendFileSync(filePath, '{"type":"message","message":{"role":"use', "utf8");

    const resumed = mgr.attachById(session.id);
    expect(resumed?.messages).toHaveLength(1);
    expect(resumed?.skippedCorruptLines).toBe(1);
  });

  it("3. 目录隔离：--continue 只恢复当前目录的最近会话，绝不串到其他项目", () => {
    const mgrA = new SessionManager({ dataHome, cwd: projectA });
    const sessionA = mgrA.startNew();
    mgrA.recordMessage({ role: "user", content: "项目A的问题", timestamp: 1 });

    // 切换到项目 B 调用 continueLatestForCwd，不应该恢复项目 A 的会话
    const mgrB = new SessionManager({ dataHome, cwd: projectB });
    const sessionB = mgrB.continueLatestForCwd();
    expect(sessionB.isResumed).toBe(false);
    expect(sessionB.id).not.toBe(sessionA.id);

    // 回到项目 A 调用 continueLatestForCwd，必须精确恢复 sessionA
    const mgrA2 = new SessionManager({ dataHome, cwd: projectA });
    const resumedA = mgrA2.continueLatestForCwd();
    expect(resumedA.isResumed).toBe(true);
    expect(resumedA.id).toBe(sessionA.id);
  });
});
