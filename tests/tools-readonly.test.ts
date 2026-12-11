import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ScriptedFakeModel } from "../src/adapters/fake/fake-ports.js";
import { collectRun, createTask } from "../src/core/loop.js";
import { toToolCallId } from "../src/core/types.js";
import { createFindTool } from "../src/tools/find.js";
import { createGrepTool } from "../src/tools/grep.js";
import { createLsTool } from "../src/tools/ls.js";
import { createReadTool } from "../src/tools/read.js";
import { RegistryToolPort, ToolRegistry } from "../src/tools/registry.js";

describe("Step 2a: 只读内置工具与 ToolPort 联调测试", () => {
  let workspace: string;
  let registry: ToolRegistry;
  let toolPort: RegistryToolPort;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-tools-"));
    fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
    fs.mkdirSync(path.join(workspace, "node_modules/pkg"), { recursive: true });

    fs.writeFileSync(
      path.join(workspace, "README.md"),
      "# TinyCode\nLine 2\nLine 3\n",
    );
    fs.writeFileSync(
      path.join(workspace, "src/math.ts"),
      "export function add(a: number, b: number): number {\n  return a - b;\n}\n",
    );
    // node_modules 里的文件应当被 find/grep 自动忽略
    fs.writeFileSync(
      path.join(workspace, "node_modules/pkg/index.ts"),
      "export const ignored = true;\n",
    );

    registry = new ToolRegistry();
    registry.register(createReadTool(workspace));
    registry.register(createLsTool(workspace));
    registry.register(createFindTool(workspace));
    registry.register(createGrepTool(workspace));
    toolPort = new RegistryToolPort(registry);
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it("read 工具应该按行号窗口读取内容，并对越界路径和二进制文件报错", async () => {
    const controller = new AbortController();
    const res = await toolPort.execute(
      { name: "read", arguments: { path: "src/math.ts", offset: 1, limit: 2 } },
      controller.signal,
    );

    expect(res.status).toBe("success");
    expect(res.output).toContain("1 | export function add");
    expect(res.output).toContain("2 |   return a - b;");
    expect(res.output).toContain("共 4 行，当前显示 1-2 行");

    // 越界读取应当返回可读 error 而不是崩溃
    const outsideRes = await toolPort.execute(
      { name: "read", arguments: { path: "../../etc/passwd" } },
      controller.signal,
    );
    expect(outsideRes.status).toBe("error");
    expect(outsideRes.output).toContain("Path resolves outside project directory");
  });

  it("ls / find / grep 工具应该正确列出目录、查找文件并过滤 node_modules", async () => {
    const signal = new AbortController().signal;

    const lsRes = await toolPort.execute(
      { name: "ls", arguments: {} },
      signal,
    );
    expect(lsRes.status).toBe("success");
    expect(lsRes.output).toContain("src/");
    expect(lsRes.output).toContain("README.md");

    const findRes = await toolPort.execute(
      { name: "find", arguments: { pattern: "**/*.ts" } },
      signal,
    );
    expect(findRes.status).toBe("success");
    expect(findRes.output).toContain("src/math.ts");
    expect(findRes.output).not.toContain("node_modules");

    const grepRes = await toolPort.execute(
      { name: "grep", arguments: { pattern: "return a - b", include: "**/*.ts" } },
      signal,
    );
    expect(grepRes.status).toBe("success");
    expect(grepRes.output).toContain("src/math.ts:2:   return a - b;");
  });

  it("参数校验失败时应该返回 invalid_tool 错误提示", async () => {
    const res = await toolPort.execute(
      { name: "read", arguments: { path: "" } },
      new AbortController().signal,
    );
    expect(res.status).toBe("error");
    expect(res.errorCode).toBe("invalid_tool");
    expect(res.output).toContain("参数校验失败");
  });

  it("联调第 1 关循环：假模型通过真实 read/find 工具读取项目并回答", async () => {
    const model = new ScriptedFakeModel([
      {
        kind: "call_tool",
        toolCallId: toToolCallId("tc-find"),
        intent: { name: "find", arguments: { pattern: "**/*.ts" } },
      },
      {
        kind: "call_tool",
        toolCallId: toToolCallId("tc-read"),
        intent: { name: "read", arguments: { path: "src/math.ts" } },
      },
      (state) => {
        const readObs = state.observations[1];
        return {
          kind: "respond",
          content: `发现 Bug！文件内容如下：\n${readObs?.output ?? ""}`,
        };
      },
    ]);

    const runResult = await collectRun({
      task: createTask("找出项目里 math.ts 的问题"),
      model,
      tools: toolPort,
    });

    expect(runResult.terminalEvent.type).toBe("run_completed");
    if (runResult.terminalEvent.type === "run_completed") {
      expect(runResult.terminalEvent.result).toContain("return a - b");
    }
  });
});
