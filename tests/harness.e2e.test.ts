import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapHarness } from "../src/bootstrap.js";

describe("Step 5: 王牌全离线 E2E 验收与 Golden Transcript 黄金转录测试", () => {
  let tmpDir: string;
  let dataHome: string;
  let projectRoot: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-e2e-"));
    dataHome = path.join(tmpDir, "data");
    projectRoot = path.join(tmpDir, "fixture-app");
    fs.mkdirSync(projectRoot, { recursive: true });

    // 写入项目记忆 TINY.md
    fs.writeFileSync(
      path.join(projectRoot, "TINY.md"),
      "Always run `node --test` after fixing math.js.",
    );

    // 写入一个故意有 Bug 的工程：add(2, 3) 错写成了 a - b
    fs.writeFileSync(
      path.join(projectRoot, "math.js"),
      "export function add(a, b) {\n  return a - b;\n}\n",
    );
    fs.writeFileSync(
      path.join(projectRoot, "math.test.js"),
      [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { add } from "./math.js";',
        'test("add adds two numbers", () => {',
        "  assert.equal(add(2, 3), 5);",
        "});",
      ].join("\n"),
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. 端到端自动修 Bug 闭环：bash(失败) → read → edit → bash(通过) + Golden Transcript + 会话续接", async () => {
    const harness = await bootstrapHarness({
      projectRoot,
      dataHome,
      modelRef: { provider: "mock", model: "tinycode-mock" },
      permissionMode: "auto",
    });

    try {
      // 验证项目记忆确实注入到了系统提示词
      expect(harness.systemPrompt).toContain(
        "Always run `node --test` after fixing math.js.",
      );

      // 用 Pi fauxProvider 编排完整的 5 步修 Bug 剧本
      harness.modelRegistry.mockHandle?.setResponses([
        // 第 1 步：跑测试发现失败
        fauxAssistantMessage(
          [fauxToolCall("bash", { command: "node --test math.test.js" })],
          { stopReason: "toolUse" },
        ),
        // 第 2 步：读取 math.js 定位错误
        fauxAssistantMessage([fauxToolCall("read", { path: "math.js" })], {
          stopReason: "toolUse",
        }),
        // 第 3 步：精确编辑把减号修成加号
        fauxAssistantMessage(
          [
            fauxToolCall("edit", {
              path: "math.js",
              oldText: "return a - b;",
              newText: "return a + b;",
            }),
          ],
          { stopReason: "toolUse" },
        ),
        // 第 4 步：再次跑测试验证通过
        fauxAssistantMessage(
          [fauxToolCall("bash", { command: "node --test math.test.js" })],
          { stopReason: "toolUse" },
        ),
        // 第 5 步：汇报修复完成
        fauxAssistantMessage("已修复 math.js 中的减号 Bug，node --test 已全部通过。"),
      ]);

      const turnResult = await harness.runTurn("为什么测试失败？请帮我修好它。");

      // 断言 1：Golden Transcript 黄金转录事件序列严格一致（R21）
      const eventTypes = turnResult.events.map((e) => e.type);
      const expectedStepPerTool = [
        "model_requested",
        "decision_made",
        "tool_started",
        "tool_completed",
        "observation_added",
      ];
      expect(eventTypes).toEqual([
        "run_started",
        ...expectedStepPerTool, // bash (失败)
        ...expectedStepPerTool, // read
        ...expectedStepPerTool, // edit
        ...expectedStepPerTool, // bash (通过)
        "model_requested",
        "decision_made",
        "usage_reported",
        "run_completed",
      ]);

      // 断言 2：事件序号严格从 1 单调递增
      expect(turnResult.events.map((e) => e.sequence)).toEqual(
        Array.from({ length: turnResult.events.length }, (_, i) => i + 1),
      );

      expect(turnResult.terminalEvent.type).toBe("run_completed");

      // 断言 3：硬盘上的代码真的修好了，且独立运行 node --test 退出码为 0
      const fixedCode = fs.readFileSync(
        path.join(projectRoot, "math.js"),
        "utf8",
      );
      expect(fixedCode).toContain("return a + b;");
      execFileSync("node", ["--test", "math.test.js"], { cwd: projectRoot });

      // 断言 4：重启一个新 Harness 并用 --continue 恢复，历史记录完整无损
      const resumedHarness = await bootstrapHarness({
        projectRoot,
        dataHome,
        modelRef: { provider: "mock", model: "tinycode-mock" },
        sessionMode: { mode: "continue" },
      });
      try {
        expect(resumedHarness.attachedSession.isResumed).toBe(true);
        expect(resumedHarness.attachedSession.id).toBe(
          harness.attachedSession.id,
        );
        expect(resumedHarness.attachedSession.messages.length).toBeGreaterThan(
          4,
        );
      } finally {
        resumedHarness.shutdown();
      }
    } finally {
      harness.shutdown();
    }
  });

  it("2. 无头安全门禁：ask 模式下未传审批回调时，尝试 edit 必须被拦截且原文件完好", async () => {
    const harness = await bootstrapHarness({
      projectRoot,
      dataHome,
      modelRef: { provider: "mock", model: "tinycode-mock" },
      permissionMode: "ask",
    });

    try {
      harness.modelRegistry.mockHandle?.setResponses([
        fauxAssistantMessage(
          [
            fauxToolCall("edit", {
              path: "math.js",
              oldText: "return a - b;",
              newText: "return a + b;",
            }),
          ],
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("由于没有写入权限，未能修改文件。"),
      ]);

      await harness.runTurn("直接修改 math.js");

      // 确认审计日志记录了 headless_deny，且原文件未被修改
      const audit = harness.permissions.getAuditLog();
      expect(audit[0]?.decision).toBe("deny");
      expect(audit[0]?.layer).toBe("headless_deny");
      expect(fs.readFileSync(path.join(projectRoot, "math.js"), "utf8")).toContain(
        "return a - b;",
      );
    } finally {
      harness.shutdown();
    }
  });
});
