import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AllowlistFakeToolPort } from "../src/adapters/fake/fake-ports.js";
import { toToolCallId, type CoreMessage } from "../src/core/types.js";
import { resolveCompactThreshold } from "../src/context/compact.js";
import { ContextManager } from "../src/context/manager.js";
import { TruncatingToolPort } from "../src/context/tool-results.js";

describe("Step 3b: 上下文工程（工具输出截断与自动摘要压缩）测试", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-ctx-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. 工具超长输出应该掐头留尾截断，并把完整内容存为附件文件", async () => {
    const rawPort = new AllowlistFakeToolPort({
      big_log: () => ({
        status: "success",
        output: `HEAD-${"A".repeat(500)}-TAIL`,
      }),
    });

    const truncPort = new TruncatingToolPort(rawPort, {
      maxChars: 100,
      dataHome: tmpDir,
    });

    const res = await truncPort.execute(
      { name: "big_log", arguments: {} },
      new AbortController().signal,
    );

    expect(res.output).toContain("HEAD-");
    expect(res.output).toContain("-TAIL");
    expect(res.output).toContain("已截断");
    expect(res.details?.truncated).toBe(true);

    const artifactPath = res.details?.artifactPath as string;
    expect(fs.existsSync(artifactPath)).toBe(true);
    expect(fs.readFileSync(artifactPath, "utf8")).toHaveLength(510);
  });

  it("2. 默认压缩阈值应该遵循 窗口*0.8，无窗口时回退 100k", () => {
    expect(resolveCompactThreshold(200_000)).toBe(160_000);
    expect(resolveCompactThreshold(undefined)).toBe(100_000);
    expect(resolveCompactThreshold(200_000, 80_000)).toBe(80_000);
  });

  it("3. 超阈值自动压缩：对齐 user 边界不劈断工具调用对，并统计节省 Token", async () => {
    const mgr = new ContextManager({
      compactAboveTokens: 50,
      keepRecentMessages: 3,
    });

    const messages: CoreMessage[] = [
      { role: "user", content: "第一轮很长的需求描述 ".repeat(15), timestamp: 1 },
      {
        role: "assistant",
        decision: { kind: "respond", content: "第一轮很长的回答 ".repeat(15) },
        timestamp: 2,
      },
      // 最近 3 条里面包含一次工具调用和结果，切分点必须对齐到这条 user 消息
      { role: "user", content: "第二轮问题", timestamp: 3 },
      {
        role: "assistant",
        decision: {
          kind: "call_tool",
          toolCallId: toToolCallId("tc-1"),
          intent: { name: "read", arguments: { path: "a.ts" } },
        },
        timestamp: 4,
      },
      {
        role: "tool_result",
        toolCallId: toToolCallId("tc-1"),
        toolName: "read",
        status: "success",
        output: "file content",
        timestamp: 5,
      },
    ];

    const res = await mgr.maybeCompact(
      messages,
      async () => "用户第一轮探讨了需求，已达成共识。",
      new AbortController().signal,
    );

    expect(res.compacted).toBe(true);
    expect(res.usedFallback).toBe(false);
    expect(res.savedTokens).toBeGreaterThan(0);
    expect(res.afterTokens).toBeLessThan(res.beforeTokens);

    // 第一条变成了 <conversation-summary>
    const first = res.messages[0];
    expect(first?.role).toBe("user");
    if (first?.role === "user") {
      expect(first.content).toContain("<conversation-summary>");
      expect(first.content).toContain("已达成共识");
    }

    // 最近 3 条原样保留（assistant call_tool 和 tool_result 成对完好）
    expect(res.messages).toHaveLength(4);
    expect(res.messages[2]?.role).toBe("assistant");
    expect(res.messages[3]?.role).toBe("tool_result");
  });

  it("4. 压缩失败安全降级：摘要模型报错时不应中断会话，改为安全裁剪", async () => {
    const mgr = new ContextManager({
      compactAboveTokens: 20,
      keepRecentMessages: 2,
    });

    const messages: CoreMessage[] = [
      { role: "user", content: "很早以前的对话 ".repeat(20), timestamp: 1 },
      {
        role: "assistant",
        decision: { kind: "respond", content: "很早以前的回复 ".repeat(20) },
        timestamp: 2,
      },
      { role: "user", content: "当前最新问题", timestamp: 3 },
      {
        role: "assistant",
        decision: { kind: "respond", content: "当前最新回复" },
        timestamp: 4,
      },
    ];

    const res = await mgr.maybeCompact(
      messages,
      async () => {
        throw new Error("摘要服务 503 不可用");
      },
      new AbortController().signal,
    );

    expect(res.compacted).toBe(true);
    expect(res.usedFallback).toBe(true);
    const first = res.messages[0];
    if (first?.role === "user") {
      expect(first.content).toContain("安全降级裁剪");
    }
    expect(res.messages).toHaveLength(3);
  });
});
